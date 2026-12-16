/**
 * @fileoverview Route API unifiée pour les opérations GET/PATCH/DELETE par UUID
 * Détecte automatiquement le type de granule et effectue l'opération demandée.
 * 
 * Avantage: Immunisé aux renommages car l'UUID est stable.
 *
 * Graphe de connaissances : GET renvoie les mentions d'une notion, PATCH
 * resynchronise ses liens à l'enregistrement du contenu, DELETE signale les
 * mentions que la suppression rend rompues et garde une copie de l'élément dans la
 * corbeille, POST le restaure depuis cette copie (annulation) : identifiants,
 * auteurs, document collaboratif et révisions reviennent, et les mentions vers
 * lui redeviennent valides.
 */

import { NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { indexNotionSafe, indexParagraphSafe } from "@/lib/ai/retrieval";
import { learningObjectivesSchema } from "@/utils/validation";
import { realtimeService } from "@/services/realtime-service";
import { cacheService } from "@/services/cache-service";
import {
    successResponse,
    errorResponse,
    notFoundResponse,
    forbiddenResponse,
    serverErrorResponse,
} from "@/utils/api-response";
import { sanitizeRichHtml } from "@/utils/sanitize-html";
import {
    renumberPartsAfterDelete,
    renumberChaptersAfterDelete,
    renumberParagraphsAfterDelete,
    renumberNotionsAfterDelete,
    renumberPartsAfterUpdate,
    renumberChaptersAfterUpdate,
    renumberParagraphsAfterUpdate,
    renumberNotionsAfterUpdate,
} from "@/utils/granule-helpers";
import {
    htmlToYdocBuffer,
    isEmptyEditorHtml,
    isYdocBufferEmpty,
    hasSubstantialHtml,
} from "@/lib/ydoc-seed";
import { sanitizeRichContent } from "@/lib/sanitize-rich-content";
import {
    syncNotionLinks,
    getNotionMentions,
    notionIdsUnderGranule,
    findMentionsBrokenByDeletion,
    type BrokenMentionSource,
} from "@/lib/notion-links";
import {
    moveToTrash,
    findInTrash,
    restoreRevisionsFromTrash,
    removeFromTrash,
    purgeExpiredTrash,
    withGranuleLock,
} from "@/lib/granule-trash";

type RouteParams = {
    params: Promise<{ pr_name: string; id: string }>;
};

const OBJECT_ID = /^[a-f0-9]{24}$/i;

// ✅ Détecte le type de granule à partir de son UUID
async function findGranuleById(id: string) {
    // Cherche dans chaque table en parallèle
    const [part, chapter, paragraph, notion] = await Promise.all([
        prisma.part.findUnique({ where: { part_id: id } }),
        prisma.chapter.findUnique({ where: { chapter_id: id } }),
        prisma.paragraph.findUnique({ where: { para_id: id } }),
        prisma.notion.findUnique({ where: { notion_id: id } }),
    ]);

    if (part) return { type: 'part' as const, data: part };
    if (chapter) return { type: 'chapter' as const, data: chapter };
    if (paragraph) return { type: 'paragraph' as const, data: paragraph };
    if (notion) return { type: 'notion' as const, data: notion };
    return null;
}

type Granule = NonNullable<Awaited<ReturnType<typeof findGranuleById>>>;

/** Projet auquel appartient réellement un granule, en remontant la hiérarchie. */
async function getGranuleProjectId(granule: Granule): Promise<string | null> {
    switch (granule.type) {
        case 'part':
            return granule.data.parent_pr;
        case 'chapter': {
            const part = await prisma.part.findUnique({
                where: { part_id: granule.data.parent_part },
                select: { parent_pr: true },
            });
            return part?.parent_pr ?? null;
        }
        case 'paragraph': {
            const chapter = await prisma.chapter.findUnique({
                where: { chapter_id: granule.data.parent_chapter },
                select: { part: { select: { parent_pr: true } } },
            });
            return chapter?.part?.parent_pr ?? null;
        }
        case 'notion': {
            const paragraph = await prisma.paragraph.findUnique({
                where: { para_id: granule.data.parent_para },
                select: { chapter: { select: { part: { select: { parent_pr: true } } } } },
            });
            return paragraph?.chapter?.part?.parent_pr ?? null;
        }
    }
}

type GranuleAccess =
    | { status: "no-project" }
    | { status: "no-granule" }
    | { status: "read-only" }
    | { status: "ok"; project: { pr_id: string }; granule: Granule };

/** Message renvoyé à un invité en lecture seule (rôle VIEWER) qui tente une modification. */
const READ_ONLY_MESSAGE = "Vous avez un accès en lecture seule à ce projet : vous ne pouvez pas le modifier.";

/** Champs HTML d'un granule, assainis avant enregistrement (faille XSS stockée sinon). */
const HTML_FIELDS = ["part_intro", "chapter_intro", "para_intro", "notion_content"] as const;

/**
 * Contrôle d'accès commun à GET, PATCH et DELETE : le granule doit exister et
 * appartenir à un projet nommé `pr_name` dont l'utilisateur est propriétaire ou
 * invité accepté (plusieurs projets homonymes peuvent être accessibles).
 * Un granule d'un autre projet est traité comme inexistant, pour ne rien révéler.
 */
async function resolveGranuleAccess(
    pr_name: string,
    id: string,
    userId: string,
    { write = false }: { write?: boolean } = {}
): Promise<GranuleAccess> {
    const projects = await prisma.project.findMany({
        where: {
            pr_name,
            OR: [
                { owner_id: userId },
                { invitations: { some: { guest_id: userId, invitation_state: "Accepted" } } }
            ]
        },
        select: {
            pr_id: true,
            owner_id: true,
            invitations: { where: { guest_id: userId, invitation_state: "Accepted" }, select: { role: true } },
        },
    });
    if (projects.length === 0) return { status: "no-project" };
    if (!OBJECT_ID.test(id)) return { status: "no-granule" };

    const granule = await findGranuleById(id);
    if (!granule) return { status: "no-granule" };

    const granuleProjectId = await getGranuleProjectId(granule);
    const project = projects.find((p) => p.pr_id === granuleProjectId);
    if (!project) return { status: "no-granule" };
    // Modification : refusée à un invité en lecture seule (le front le bloque aussi,
    // mais seul le serveur peut le garantir).
    if (write && project.owner_id !== userId && project.invitations.every((i) => i.role === "VIEWER")) {
        return { status: "read-only" };
    }
    return { status: "ok", project: { pr_id: project.pr_id }, granule };
}

/**
 * @openapi
 * /api/projects/{pr_name}/granules/{id}:
 *   get:
 *     tags:
 *       - Projects
 *     summary: Mentions d'une notion (graphe de connaissances)
 *     description: Renvoie les notions mentionnées par la notion (avec les mentions rompues) et les notions qui la mentionnent.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *       - in: path
 *         name: id
 *         required: true
 *         description: Identifiant de la notion (MongoDB ObjectId)
 *     responses:
 *       200:
 *         description: "data = { notion_id, notion_name, mentions: [{ notion_id, notion_name, broken }], mentioned_by: [{ notion_id, notion_name }] }"
 *       404:
 *         description: Projet ou notion introuvable
 */
export async function GET(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { pr_name: encodedPrName, id } = await context.params;
        const pr_name = decodeURIComponent(encodedPrName).trim();

        const access = await resolveGranuleAccess(pr_name, id, userId);
        if (access.status === "no-project") return notFoundResponse("Projet non trouvé");
        if (access.status !== "ok" || access.granule.type !== "notion") {
            return notFoundResponse("Notion non trouvée");
        }
        const { project, granule } = access;

        const { mentions, mentioned_by } = await getNotionMentions(id, project.pr_id);
        return successResponse("Mentions récupérées avec succès", {
            notion_id: granule.data.notion_id,
            notion_name: granule.data.notion_name,
            mentions,
            mentioned_by,
        });

    } catch (error) {
        console.error("[granules/GET] Error:", error);
        return serverErrorResponse("Erreur lors de la récupération des mentions", error instanceof Error ? error.message : undefined);
    }
}

/**
 * @openapi
 * /api/projects/{pr_name}/granules/{id}:
 *   patch:
 *     tags:
 *       - Projects
 *     summary: Modifier un granule par UUID
 *     description: Met à jour n'importe quel type de granule (Part, Chapter, Paragraph, Notion) via son identifiant unique global.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *       - in: path
 *         name: id
 *         required: true
 *         description: UUID du granule (MongoDB ObjectId)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/GranuleUpdate'
 *     responses:
 *       200:
 *         description: Modification réussie
 */
export async function PATCH(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { pr_name: encodedPrName, id } = await context.params;
        const pr_name = decodeURIComponent(encodedPrName).trim();

        // Accès : le granule doit appartenir à un projet accessible de ce nom
        const access = await resolveGranuleAccess(pr_name, id, userId, { write: true });
        if (access.status === "no-project") return notFoundResponse("Projet non trouvé");
        if (access.status === "no-granule") return notFoundResponse("Granule non trouvé");
        if (access.status === "read-only") return forbiddenResponse(READ_ONLY_MESSAGE);
        const { project, granule } = access;

        const body = await request.json();
        // Assainissement du HTML avant enregistrement : c'est le chemin d'enregistrement
        // de l'éditeur, il doit être protégé comme les routes par nom (validation.ts).
        for (const field of HTML_FIELDS) {
            if (typeof body[field] === "string") body[field] = sanitizeRichHtml(body[field]);
        }

        // Objectifs d'apprentissage (P6) : liste complète, uniquement sur une partie ou un chapitre
        let objectives: { id: string; label: string }[] | undefined;
        if (body.objectives !== undefined) {
            if (granule.type !== 'part' && granule.type !== 'chapter') {
                return errorResponse("Les objectifs se définissent sur une partie ou un chapitre", undefined, 400);
            }
            const parsedObjectives = learningObjectivesSchema.safeParse(body.objectives);
            if (!parsedObjectives.success) {
                return errorResponse(parsedObjectives.error.issues[0]?.message ?? "Objectifs invalides", undefined, 400);
            }
            objectives = parsedObjectives.data;
        }

        // force_ydoc: true → réécrit le CRDT depuis le HTML (restauration de version).
        // Sans ce flag on ne touche au ydoc que s'il est vide (évite d'écraser la collab live).
        const forceYdoc = body.force_ydoc === true;

        let updated;
        switch (granule.type) {
            case 'part': {
                const introBefore = granule.data.part_intro;
                const newIntro = body.part_intro == null
                    ? body.part_intro
                    : sanitizeRichContent(body.part_intro);
                const partData: Record<string, unknown> = {
                    ...(body.part_title && { part_title: body.part_title }),
                    ...(newIntro !== undefined && { part_intro: newIntro }),
                    ...(body.part_number && { part_number: body.part_number }),
                    ...(objectives !== undefined && { objectives: { set: objectives } }),
                };
                if (newIntro !== undefined) {
                    const ydoc = granule.data.part_ydoc as Buffer | null;
                    if (forceYdoc || isYdocBufferEmpty(ydoc) || !hasSubstantialHtml(introBefore)) {
                        const buf = htmlToYdocBuffer(newIntro);
                        if (buf) partData.part_ydoc = buf;
                    }
                }
                updated = await prisma.part.update({
                    where: { part_id: id },
                    data: partData,
                });
                break;
            }

            case 'chapter': {
                const introBefore = granule.data.chapter_intro;
                const newIntro = body.chapter_intro == null
                    ? body.chapter_intro
                    : sanitizeRichContent(body.chapter_intro);
                const chapterData: Record<string, unknown> = {
                    ...(body.chapter_title && { chapter_title: body.chapter_title }),
                    ...(newIntro !== undefined && { chapter_intro: newIntro }),
                    ...(body.chapter_number && { chapter_number: body.chapter_number }),
                    ...(objectives !== undefined && { objectives: { set: objectives } }),
                };
                if (newIntro !== undefined) {
                    const ydoc = (granule.data as { chapter_ydoc?: Buffer | null }).chapter_ydoc;
                    if (forceYdoc || isYdocBufferEmpty(ydoc) || !hasSubstantialHtml(introBefore)) {
                        const buf = htmlToYdocBuffer(newIntro);
                        if (buf) chapterData.chapter_ydoc = buf;
                    }
                }
                updated = await prisma.chapter.update({
                    where: { chapter_id: id },
                    data: chapterData,
                });
                break;
            }

            case 'paragraph': {
                const introBefore = granule.data.para_intro;
                const newIntro = body.para_intro == null
                    ? body.para_intro
                    : sanitizeRichContent(body.para_intro);
                const paraData: Record<string, unknown> = {
                    ...(body.para_name && { para_name: body.para_name }),
                    ...(newIntro !== undefined && { para_intro: newIntro }),
                    ...(body.para_number && { para_number: body.para_number }),
                };
                if (newIntro !== undefined) {
                    const ydoc = (granule.data as { para_ydoc?: Buffer | null }).para_ydoc;
                    if (forceYdoc || isYdocBufferEmpty(ydoc) || !hasSubstantialHtml(introBefore)) {
                        const buf = htmlToYdocBuffer(newIntro);
                        if (buf) paraData.para_ydoc = buf;
                    }
                }
                updated = await prisma.paragraph.update({
                    where: { para_id: id },
                    data: paraData,
                });
                // 🔎 Le nom du paragraphe est stocké dans l'index (cité comme source)
                if (body.para_name) await indexParagraphSafe(id);
                break;
            }

            case 'notion': {
                // Capturer le contenu AVANT pour l'historique collaboratif
                const contentBefore = granule.data.notion_content;
                const newContent    = body.notion_content !== undefined
                    ? sanitizeRichContent(body.notion_content)
                    : undefined;

                const notionUpdate: Record<string, unknown> = {
                    ...(body.notion_name && { notion_name: body.notion_name }),
                    ...(newContent !== undefined && { notion_content: newContent }),
                    ...(body.notion_number && { notion_number: body.notion_number }),
                };

                // force_ydoc (restore) ou seed initial uniquement — sinon Synapse possède le CRDT
                if (newContent !== undefined) {
                    const ydoc = granule.data.notion_ydoc as Buffer | null;
                    if (forceYdoc || isYdocBufferEmpty(ydoc) || isEmptyEditorHtml(contentBefore)) {
                        const buf = htmlToYdocBuffer(newContent);
                        if (buf) notionUpdate.notion_ydoc = buf;
                    }
                }

                updated = await prisma.notion.update({
                    where: { notion_id: id },
                    data: notionUpdate,
                });
                // 🔎 Réindexer (ne fait rien si le contenu et le nom n'ont pas changé)
                await indexNotionSafe(id);

                if (newContent !== undefined) {
                    // Le contenu est enregistré : un échec ici ne doit pas faire échouer la sauvegarde
                    try {
                        await syncNotionLinks(id, project.pr_id, newContent);
                    } catch (err) {
                        console.error("[granule/PATCH] Liens de mention non synchronisés :", err);
                    }

                    const lastRevision = await prisma.granuleRevision.findFirst({
                        where: { notion_id: id },
                        orderBy: { created_at: "desc" },
                        select: { author_id: true, content_after: true },
                    });

                    const contentChanged = newContent !== contentBefore;
                    const authorChanged  = !lastRevision || lastRevision.author_id !== userId;
                    // Enregistrer tout changement de contenu, quel que soit l'auteur
                    const shouldRecord = contentChanged
                        || (authorChanged && newContent !== (lastRevision?.content_after ?? null));

                    if (shouldRecord) {
                        prisma.granuleRevision.create({
                            data: {
                                notion_id:      id,
                                project_id:     project.pr_id,
                                author_id:      userId,
                                content_before: contentBefore ?? '',
                                content_after:  newContent,
                            },
                        }).then(async () => {
                            const count = await prisma.granuleRevision.count({ where: { notion_id: id } });
                            if (count > 30) {
                                const oldest = await prisma.granuleRevision.findMany({
                                    where: { notion_id: id },
                                    orderBy: { created_at: "asc" },
                                    take: count - 30,
                                    select: { id: true },
                                });
                                await prisma.granuleRevision.deleteMany({
                                    where: { id: { in: oldest.map((r) => r.id) } },
                                });
                            }
                        }).catch((err: unknown) => {
                            console.error("[granule/PATCH] Révision non enregistrée :", err);
                        });
                    }
                }
                break;
            }
        }

        // Broadcast & Cache
        await realtimeService.broadcastStructureChange(pr_name, 'STRUCTURE_CHANGED', {
            type: granule.type, action: 'updated', id
        });
        await cacheService.invalidateProjectStructure(pr_name);

        return successResponse(`${granule.type} modifié(e) avec succès`, { [granule.type]: updated });

    } catch (error) {
        console.error("[granules/PATCH] Error:", error);
        return serverErrorResponse("Erreur lors de la modification", error instanceof Error ? error.message : undefined);
    }
}

/**
 * @openapi
 * /api/projects/{pr_name}/granules/{id}:
 *   delete:
 *     tags:
 *       - Projects
 *     summary: Supprimer un granule par UUID
 *     description: >
 *       Supprime n'importe quel type de granule et renumérote automatiquement ses frères.
 *       Une copie complète est d'abord gardée dans la corbeille pour l'annulation (POST) ;
 *       si elle ne peut pas être enregistrée, rien n'est supprimé (500).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *       - in: path
 *         name: id
 *         required: true
 *     responses:
 *       200:
 *         description: "Suppression réussie. data.broken_mentions = notions restantes dont des mentions sont désormais rompues : [{ notion_id, notion_name, broken_target_ids }]"
 */
export async function DELETE(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { pr_name: encodedPrName, id } = await context.params;
        const pr_name = decodeURIComponent(encodedPrName).trim();

        // Une opération à la fois par élément : deux suppressions simultanées (double
        // clic) mélangeraient leurs copies dans la corbeille, et l'historique serait perdu.
        return await withGranuleLock(id, () => deleteGranule(pr_name, id, userId));
    } catch (error) {
        console.error("[granules/DELETE] Error:", error);
        return serverErrorResponse("Erreur lors de la suppression", error instanceof Error ? error.message : undefined);
    }
}

/** Suppression proprement dite, seule opération en cours sur cet élément. */
async function deleteGranule(pr_name: string, id: string, userId: string) {
    // Accès : le granule doit appartenir à un projet accessible de ce nom
    const access = await resolveGranuleAccess(pr_name, id, userId, { write: true });
    if (access.status === "no-project") return notFoundResponse("Projet non trouvé");
    if (access.status === "no-granule") return notFoundResponse("Granule non trouvé");
    if (access.status === "read-only") return forbiddenResponse(READ_ONLY_MESSAGE);
    const { project, granule } = access;

    // Avant la suppression : notions qui mentionnent ce qui va disparaître.
    // Simple signalement : un échec ne doit pas empêcher la suppression.
    let brokenMentions: BrokenMentionSource[] = [];
    try {
        const deletedNotionIds = await notionIdsUnderGranule(granule.type, id);
        brokenMentions = await findMentionsBrokenByDeletion(deletedNotionIds, project.pr_id);
    } catch (err) {
        console.error("[granules/DELETE] Mentions rompues non calculées :", err);
    }

    // Copie pour l'annulation. Sans elle, la suppression serait définitive : un
    // échec l'empêche donc (erreur 500, rien n'est supprimé).
    await purgeExpiredTrash().catch((err) =>
        console.error("[granules/DELETE] Copies expirées non effacées :", err));
    await moveToTrash({ type: granule.type, id, projectId: project.pr_id, userId });

    switch (granule.type) {
        case 'part':
            await prisma.part.delete({ where: { part_id: id } });
            if (granule.data.part_number !== null) {
                await renumberPartsAfterDelete(granule.data.parent_pr, granule.data.part_number);
            }
            break;

        case 'chapter':
            await prisma.chapter.delete({ where: { chapter_id: id } });
            if (granule.data.chapter_number !== null) {
                await renumberChaptersAfterDelete(granule.data.parent_part, granule.data.chapter_number);
            }
            break;

        case 'paragraph':
            await prisma.paragraph.delete({ where: { para_id: id } });
            if (granule.data.para_number !== null) {
                await renumberParagraphsAfterDelete(granule.data.parent_chapter, granule.data.para_number);
            }
            break;

        case 'notion':
            await prisma.notion.delete({ where: { notion_id: id } });
            if (granule.data.notion_number !== null) {
                await renumberNotionsAfterDelete(granule.data.parent_para, granule.data.notion_number);
            }
            break;
    }

    // Broadcast & Cache
    await realtimeService.broadcastStructureChange(pr_name, 'STRUCTURE_CHANGED', {
        type: granule.type, action: 'deleted', id
    });
    await cacheService.invalidateProjectStructure(pr_name);

    return successResponse(`${granule.type} supprimé(e) avec succès`, { broken_mentions: brokenMentions });
}

// ─── Restauration (annulation d'une suppression) ─────────────────────────────

const objectId = z.string().regex(OBJECT_ID, "Identifiant invalide");
const position = z.number().int().min(1);

/** Document collaboratif, gardé en binaire dans la corbeille. */
const ydoc = z.instanceof(Uint8Array).nullish();

const notionTree = z.object({
    notion_id: objectId,
    owner_id: objectId.optional(),
    notion_name: z.string().min(1),
    notion_number: position,
    notion_content: z.string().default(""),
    notion_ydoc: ydoc,
});
const paragraphTree = z.object({
    para_id: objectId,
    owner_id: objectId.optional(),
    para_name: z.string().min(1),
    para_number: position,
    para_intro: z.string().nullish(),
    para_ydoc: ydoc,
    notions: z.array(notionTree).default([]),
});
const chapterTree = z.object({
    chapter_id: objectId,
    owner_id: objectId.optional(),
    chapter_title: z.string().min(1),
    chapter_number: position,
    chapter_intro: z.string().nullish(),
    chapter_ydoc: ydoc,
    paragraphs: z.array(paragraphTree).default([]),
});
const partTree = z.object({
    part_id: objectId,
    owner_id: objectId.optional(),
    part_title: z.string().min(1),
    part_number: position,
    part_intro: z.string().nullish(),
    part_ydoc: ydoc,
    chapters: z.array(chapterTree).default([]),
});

/** Le granule tel que la corbeille l'a reconstruit, sans ses révisions (remises à part). */
const restoreSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("part"), granule: partTree.extend({ parent_pr: objectId }) }),
    z.object({ type: z.literal("chapter"), granule: chapterTree.extend({ parent_part: objectId }) }),
    z.object({ type: z.literal("paragraph"), granule: paragraphTree.extend({ parent_chapter: objectId }) }),
    z.object({ type: z.literal("notion"), granule: notionTree.extend({ parent_para: objectId }) }),
]);

type NotionTree = z.infer<typeof notionTree>;
type ParagraphTree = z.infer<typeof paragraphTree>;
type ChapterTree = z.infer<typeof chapterTree>;
type PartTree = z.infer<typeof partTree>;
type RestoreRequest = z.infer<typeof restoreSchema>;

/** Propriétaire à donner à un élément restauré, d'après l'auteur qu'indiquait la sauvegarde. */
type OwnerFor = (originalOwnerId: string | undefined) => string;

// Données de création imbriquées, identifiants d'origine conservés
const ownedBy = (userId: string) => ({ connect: { user_id: userId } });
/** Champ document collaboratif à recréer, absent s'il n'y en avait pas. */
const ydocField = <K extends string>(field: K, bytes: Uint8Array | null | undefined) =>
    (bytes ? { [field]: new Uint8Array(bytes) } : {}) as Partial<Record<K, Uint8Array<ArrayBuffer>>>;
const notionData = (n: NotionTree, ownerFor: OwnerFor) => ({
    notion_id: n.notion_id, notion_name: n.notion_name, notion_number: n.notion_number,
    notion_content: n.notion_content, ...ydocField("notion_ydoc", n.notion_ydoc),
    owner: ownedBy(ownerFor(n.owner_id)),
});
const paragraphData = (p: ParagraphTree, ownerFor: OwnerFor) => ({
    para_id: p.para_id, para_name: p.para_name, para_number: p.para_number, para_intro: p.para_intro ?? null,
    ...ydocField("para_ydoc", p.para_ydoc),
    owner: ownedBy(ownerFor(p.owner_id)), notions: { create: p.notions.map((n) => notionData(n, ownerFor)) },
});
const chapterData = (c: ChapterTree, ownerFor: OwnerFor) => ({
    chapter_id: c.chapter_id, chapter_title: c.chapter_title, chapter_number: c.chapter_number,
    chapter_intro: c.chapter_intro ?? null, ...ydocField("chapter_ydoc", c.chapter_ydoc),
    owner: ownedBy(ownerFor(c.owner_id)),
    paragraphs: { create: c.paragraphs.map((p) => paragraphData(p, ownerFor)) },
});
const partData = (p: PartTree, ownerFor: OwnerFor) => ({
    part_id: p.part_id, part_title: p.part_title, part_number: p.part_number, part_intro: p.part_intro ?? null,
    ...ydocField("part_ydoc", p.part_ydoc),
    owner: ownedBy(ownerFor(p.owner_id)), chapters: { create: p.chapters.map((c) => chapterData(c, ownerFor)) },
});

/** Notions contenues dans le granule restauré (pour reconstruire l'index des mentions). */
function notionsInTree(req: RestoreRequest): NotionTree[] {
    const ofParagraph = (p: ParagraphTree) => p.notions;
    const ofChapter = (c: ChapterTree) => c.paragraphs.flatMap(ofParagraph);
    switch (req.type) {
        case "part": return req.granule.chapters.flatMap(ofChapter);
        case "chapter": return ofChapter(req.granule);
        case "paragraph": return ofParagraph(req.granule);
        case "notion": return [req.granule];
    }
}

/**
 * Identifiants de tout ce que la restauration recrée (le granule et sa descendance),
 * en minuscules : MongoDB ne distingue pas la casse d'un ObjectId.
 */
function idsInTree(req: RestoreRequest): string[] {
    const ofNotion = (n: NotionTree) => [n.notion_id];
    const ofParagraph = (p: ParagraphTree) => [p.para_id, ...p.notions.flatMap(ofNotion)];
    const ofChapter = (c: ChapterTree) => [c.chapter_id, ...c.paragraphs.flatMap(ofParagraph)];
    const ofPart = (p: PartTree) => [p.part_id, ...p.chapters.flatMap(ofChapter)];
    const ids = (() => {
        switch (req.type) {
            case "part": return ofPart(req.granule);
            case "chapter": return ofChapter(req.granule);
            case "paragraph": return ofParagraph(req.granule);
            case "notion": return ofNotion(req.granule);
        }
    })();
    return ids.map((id) => id.toLowerCase());
}

/**
 * Vrai si l'un des identifiants est déjà pris, dans n'importe quelle collection
 * de granules : findGranuleById les cherche toutes avec le même identifiant.
 */
async function anyIdInUse(ids: string[]): Promise<boolean> {
    const counts = await Promise.all([
        prisma.part.count({ where: { part_id: { in: ids } } }),
        prisma.chapter.count({ where: { chapter_id: { in: ids } } }),
        prisma.paragraph.count({ where: { para_id: { in: ids } } }),
        prisma.notion.count({ where: { notion_id: { in: ids } } }),
    ]);
    return counts.some((count) => count > 0);
}

/** Identifiant du granule racine de la restauration. */
function rootIdOf(req: RestoreRequest): string {
    switch (req.type) {
        case "part": return req.granule.part_id;
        case "chapter": return req.granule.chapter_id;
        case "paragraph": return req.granule.para_id;
        case "notion": return req.granule.notion_id;
    }
}

// Plus grand entier MongoDB : insérer à la position n revient à déplacer
// un élément « depuis après le dernier » vers n (décale les suivants de +1).
const AFTER_LAST = 2_147_483_647;

/** Opérations de restauration propres à chaque type de granule. */
function restorePlan(req: RestoreRequest) {
    switch (req.type) {
        case "part": {
            const g = req.granule;
            return {
                parentId: g.parent_pr, number: g.part_number,
                sameName: () => prisma.part.findFirst({ where: { parent_pr: g.parent_pr, part_title: g.part_title } }),
                shift: () => renumberPartsAfterUpdate(g.parent_pr, AFTER_LAST, g.part_number, g.part_id),
                unshift: () => renumberPartsAfterDelete(g.parent_pr, g.part_number),
                remove: () => prisma.part.delete({ where: { part_id: g.part_id } }),
                create: (ownerFor: OwnerFor) => prisma.part.create({
                    data: { ...partData(g, ownerFor), project: { connect: { pr_id: g.parent_pr } } },
                }),
            };
        }
        case "chapter": {
            const g = req.granule;
            return {
                parentId: g.parent_part, number: g.chapter_number,
                sameName: () => prisma.chapter.findFirst({ where: { parent_part: g.parent_part, chapter_title: g.chapter_title } }),
                shift: () => renumberChaptersAfterUpdate(g.parent_part, AFTER_LAST, g.chapter_number, g.chapter_id),
                unshift: () => renumberChaptersAfterDelete(g.parent_part, g.chapter_number),
                remove: () => prisma.chapter.delete({ where: { chapter_id: g.chapter_id } }),
                create: (ownerFor: OwnerFor) => prisma.chapter.create({
                    data: { ...chapterData(g, ownerFor), part: { connect: { part_id: g.parent_part } } },
                }),
            };
        }
        case "paragraph": {
            const g = req.granule;
            return {
                parentId: g.parent_chapter, number: g.para_number,
                sameName: () => prisma.paragraph.findFirst({ where: { parent_chapter: g.parent_chapter, para_name: g.para_name } }),
                shift: () => renumberParagraphsAfterUpdate(g.parent_chapter, AFTER_LAST, g.para_number, g.para_id),
                unshift: () => renumberParagraphsAfterDelete(g.parent_chapter, g.para_number),
                remove: () => prisma.paragraph.delete({ where: { para_id: g.para_id } }),
                create: (ownerFor: OwnerFor) => prisma.paragraph.create({
                    data: { ...paragraphData(g, ownerFor), chapter: { connect: { chapter_id: g.parent_chapter } } },
                }),
            };
        }
        case "notion": {
            const g = req.granule;
            return {
                parentId: g.parent_para, number: g.notion_number,
                sameName: () => prisma.notion.findFirst({ where: { parent_para: g.parent_para, notion_name: g.notion_name } }),
                shift: () => renumberNotionsAfterUpdate(g.parent_para, AFTER_LAST, g.notion_number, g.notion_id),
                unshift: () => renumberNotionsAfterDelete(g.parent_para, g.notion_number),
                remove: () => prisma.notion.delete({ where: { notion_id: g.notion_id } }),
                create: (ownerFor: OwnerFor) => prisma.notion.create({
                    data: { ...notionData(g, ownerFor), paragraph: { connect: { para_id: g.parent_para } } },
                }),
            };
        }
    }
}

const PARENT_TYPE = { chapter: "part", paragraph: "chapter", notion: "paragraph" } as const;

/** Projet du parent s'il fait partie des projets accessibles, sinon null. */
async function accessibleParentProject(
    type: RestoreRequest["type"], parentId: string, projectIds: string[],
): Promise<string | null> {
    if (type === "part") return projectIds.includes(parentId) ? parentId : null;
    const parent = await findGranuleById(parentId);
    if (!parent || parent.type !== PARENT_TYPE[type]) return null;
    const projectId = await getGranuleProjectId(parent);
    return projectId && projectIds.includes(projectId) ? projectId : null;
}

/**
 * @openapi
 * /api/projects/{pr_name}/granules/{id}:
 *   post:
 *     tags:
 *       - Projects
 *     summary: Restaurer un granule supprimé (annulation)
 *     description: >
 *       Recrée le granule {id} et toute sa descendance depuis la copie gardée par DELETE
 *       (corbeille, 30 jours ; un document par élément et par révision) : identifiants
 *       d'origine, position (les éléments suivants sont décalés), documents collaboratifs
 *       et révisions des notions. Les mentions qui
 *       le visaient redeviennent valides. Chaque élément garde son auteur s'il est encore
 *       membre du projet ; sinon il revient à l'utilisateur qui restaure. Le corps de la
 *       requête est ignoré : seule la copie du serveur fait foi.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       201:
 *         description: Granule restauré
 *       404:
 *         description: Projet ou parent introuvable ou inaccessible, ou aucune suppression à annuler pour {id} dans ce projet
 *       409:
 *         description: Un identifiant (du granule ou de son contenu) est déjà utilisé ou en double, ou un élément du même nom existe dans le parent
 *       500:
 *         description: Copie illisible, ou échec de la création
 */
export async function POST(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { pr_name: encodedPrName, id } = await context.params;
        const pr_name = decodeURIComponent(encodedPrName).trim();

        if (!OBJECT_ID.test(id)) return errorResponse("Identifiant invalide", undefined, 400);

        // Une opération à la fois par élément (voir DELETE)
        return await withGranuleLock(id, () => restoreGranule(pr_name, id, userId));
    } catch (error) {
        console.error("[granules/POST] Error:", error);
        return serverErrorResponse("Erreur lors de la restauration", error instanceof Error ? error.message : undefined);
    }
}

/** Restauration proprement dite, seule opération en cours sur cet élément. */
async function restoreGranule(pr_name: string, id: string, userId: string) {
    await purgeExpiredTrash().catch((err) =>
        console.error("[granules/POST] Copies expirées non effacées :", err));

    const projects = await prisma.project.findMany({
        where: {
            pr_name,
            OR: [
                { owner_id: userId },
                { invitations: { some: { guest_id: userId, invitation_state: "Accepted" } } }
            ]
        },
        select: {
            pr_id: true,
            owner_id: true,
            invitations: { where: { invitation_state: "Accepted" }, select: { guest_id: true, role: true } },
        },
    });
    if (projects.length === 0) return notFoundResponse("Projet non trouvé");

    // Seule la copie gardée à la suppression fait foi (le corps de la requête est
    // ignoré), et seulement dans son projet : les identifiants d'un élément supprimé
    // ne peuvent être repris que par sa propre restauration.
    const trashed = await findInTrash(id);
    const project = projects.find((p) => p.pr_id === trashed?.project_id);
    if (!trashed || !project) return notFoundResponse("Aucune suppression à annuler pour cet élément");
    // Restaurer modifie le projet : refusé à un invité en lecture seule.
    if (project.owner_id !== userId
        && project.invitations.filter((i) => i.guest_id === userId).every((i) => i.role === "VIEWER")) {
        return forbiddenResponse(READ_ONLY_MESSAGE);
    }

    const parsed = restoreSchema.safeParse({ type: trashed.type, granule: trashed.granule });
    if (!parsed.success || rootIdOf(parsed.data) !== id) {
        console.error("[granules/POST] Copie illisible :", parsed.error?.issues);
        return serverErrorResponse("La copie de l'élément supprimé est illisible");
    }
    const restore = parsed.data;
    const plan = restorePlan(restore);

    const projectId = await accessibleParentProject(restore.type, plan.parentId, [project.pr_id]);
    if (!projectId) return notFoundResponse("Élément parent non trouvé");

    // Une copie lue en base n'a pas de doublon ; vérifié quand même avant d'écrire
    const ids = idsInTree(restore);
    if (new Set(ids).size !== ids.length) {
        return errorResponse("Identifiant en double dans l'élément à restaurer", undefined, 409);
    }

    // Tout le contenu, pas seulement la racine : sinon un identifiant déjà pris
    // ferait échouer la création (500) au lieu d'un refus explicite.
    if (await anyIdInUse(ids)) return errorResponse("Cet élément existe déjà", undefined, 409);
    if (await plan.sameName()) {
        return errorResponse("Un élément portant ce nom existe déjà à cet endroit", undefined, 409);
    }

    // L'auteur d'origine est gardé s'il est toujours membre du projet ; sinon, qui restaure
    const members = new Set([project.owner_id, ...project.invitations.map((i) => i.guest_id)]);
    const ownerFor: OwnerFor = (originalOwnerId) =>
        originalOwnerId && members.has(originalOwnerId) ? originalOwnerId : userId;

    // Libérer la position d'origine, puis recréer (en cas d'échec, refermer le trou)
    await plan.shift();
    try {
        await plan.create(ownerFor);
    } catch (error) {
        await plan.unshift().catch((err) => console.error("[granules/POST] Renumérotation non annulée :", err));
        throw error;
    }
    // Révisions une à une (ensemble, elles dépassent souvent la limite de MongoDB). En cas
    // d'échec, on revient en arrière : la copie reste dans la corbeille pour réessayer.
    try {
        await restoreRevisionsFromTrash(id);
    } catch (error) {
        await plan.remove().catch((err) => console.error("[granules/POST] Élément restauré non retiré :", err));
        await plan.unshift().catch((err) => console.error("[granules/POST] Renumérotation non annulée :", err));
        throw error;
    }
    await removeFromTrash(id).catch((err) =>
        console.error("[granules/POST] Copie non retirée de la corbeille :", err));

    // Les mentions vers le granule redeviennent valides d'elles-mêmes (la cible n'est
    // pas une relation) ; celles qu'il contient sont réindexées.
    for (const notion of notionsInTree(restore)) {
        try {
            await syncNotionLinks(notion.notion_id, projectId, notion.notion_content);
        } catch (err) {
            console.error("[granules/POST] Liens de mention non synchronisés :", err);
        }
    }

    await realtimeService.broadcastStructureChange(pr_name, 'STRUCTURE_CHANGED', {
        type: restore.type, action: 'restored', id
    });
    await cacheService.invalidateProjectStructure(pr_name);

    return successResponse(`${restore.type} restauré(e)`, { type: restore.type, id }, 201);
}
