/**
 * @fileoverview Route de restauration d'une révision
 * POST /api/projects/:pr_name/revisions/:rev_id/restore
 * 
 * Stratégie de restauration (non destructive sur les IDs) :
 *   1. Supprime l'arbre complet actuel (Parts → Chapters → Paras → Notions) via Cascade
 *   2. Recrée l'arbre depuis le snapshot en forçant les MÊMES ObjectIds MongoDB
 *      → Les ClassroomProject.doc_id et autres références existantes restent valides
 *   Les étapes 1 et 2 sont faites dans une transaction : en cas d'erreur, rien n'est perdu.
 *   3. Annonce la restauration à Synapse, qui remplace le contenu des documents ouverts
 *      (sinon les éditeurs connectés réenregistreraient l'ancien contenu par-dessus).
 */

import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { indexProjectSafe } from "@/lib/ai/retrieval";
import { cacheService } from "@/services/cache-service";
import { createProjectRevision } from "@/lib/project-snapshot";
import { sanitizeRichContent } from "@/lib/sanitize-rich-content";
import { notifySynapseRestore, type RestoredDocument } from "@/lib/synapse-notify";
import {
    successResponse,
    errorResponse,
    notFoundResponse,
    serverErrorResponse,
} from "@/utils/api-response";

type RouteParams = {
    params: Promise<{ pr_name: string; rev_id: string }>;
};

type NotionSnapshot = {
    notion_id: string;
    notion_name: string;
    notion_number: number;
    notion_content: string;
    parent_para: string;
    owner_id: string;
};

type ParagraphSnapshot = {
    para_id: string;
    para_name: string;
    para_number: number;
    para_intro?: string | null;
    parent_chapter: string;
    owner_id: string;
    notions: NotionSnapshot[];
};

type ChapterSnapshot = {
    chapter_id: string;
    chapter_title: string;
    chapter_number: number;
    chapter_intro?: string | null;
    parent_part: string;
    owner_id: string;
    paragraphs: ParagraphSnapshot[];
};

type PartSnapshot = {
    part_id: string;
    part_title: string;
    part_number: number;
    part_intro?: string | null;
    parent_pr: string;
    owner_id: string;
    chapters: ChapterSnapshot[];
};

type Snapshot = {
    project: {
        pr_id: string;
        pr_name: string;
        description?: string | null;
        category?: string | null;
        level?: string | null;
        tags?: string | null;
        author?: string | null;
        language?: string | null;
    };
    structure: PartSnapshot[];
};

/**
 * @openapi
 * /api/projects/{pr_name}/revisions/{rev_id}/restore:
 *   post:
 *     tags:
 *       - Projects
 *     summary: Restaurer une révision
 *     description: Remplace la structure actuelle du projet par celle contenue dans le snapshot d'une révision. Opération non-destructive sur les IDs.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: rev_id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Projet restauré avec succès
 *       404:
 *         description: Projet ou révision non trouvé
 */
export async function POST(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { pr_name: encodedName, rev_id } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        // Vérifier que l'utilisateur est bien le propriétaire du projet
        const project = await prisma.project.findFirst({
            where: { pr_name, owner_id: userId },
        });
        if (!project) return notFoundResponse("Projet non trouvé ou accès refusé");

        // Récupérer la révision
        const revision = await prisma.projectRevision.findFirst({
            where: { id: rev_id, project_id: project.pr_id },
        });
        if (!revision) return notFoundResponse("Révision non trouvée");

        const snapshot = revision.snapshot as unknown as Snapshot;

        // ── Étape 0 (module 8) : sauvegarde de sécurité de l'état actuel ──
        // Permet d'annuler une restauration faite par erreur.
        const dateLabel = new Date().toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
        const backup = await createProjectRevision(
            project,
            userId,
            `Sauvegarde auto avant restauration (${dateLabel})`.slice(0, 100),
            // La version restaurée ne doit pas être purgée par cette sauvegarde
            { protectedIds: [revision.id] }
        );

        // ── Étapes 1 à 3 dans une transaction : tout ou rien ──
        const parts = snapshot.structure.map((part) => ({
            data: {
                part_id: part.part_id,
                part_title: part.part_title,
                part_number: part.part_number,
                part_intro: part.part_intro ? sanitizeRichContent(part.part_intro) : null,
                parent_pr: project.pr_id,
                owner_id: part.owner_id || userId, // créateur d'origine conservé (« qui a fait quoi »)
            },
        }));
        const chapters = snapshot.structure.flatMap((part) =>
            part.chapters.map((chapter) => ({
                chapter_id: chapter.chapter_id,
                chapter_title: chapter.chapter_title,
                chapter_number: chapter.chapter_number,
                chapter_intro: chapter.chapter_intro ? sanitizeRichContent(chapter.chapter_intro) : null,
                parent_part: part.part_id,
                owner_id: chapter.owner_id || userId, // créateur d'origine conservé (« qui a fait quoi »)
            }))
        );
        const paragraphs = snapshot.structure.flatMap((part) =>
            part.chapters.flatMap((chapter) =>
                chapter.paragraphs.map((para) => ({
                    para_id: para.para_id,
                    para_name: para.para_name,
                    para_number: para.para_number,
                    para_intro: para.para_intro ? sanitizeRichContent(para.para_intro) : null,
                    parent_chapter: chapter.chapter_id,
                    owner_id: para.owner_id || userId, // créateur d'origine conservé (« qui a fait quoi »)
                }))
            )
        );
        const notions = snapshot.structure.flatMap((part) =>
            part.chapters.flatMap((chapter) =>
                chapter.paragraphs.flatMap((para) =>
                    para.notions.map((notion) => ({
                        notion_id: notion.notion_id,
                        notion_name: notion.notion_name,
                        notion_number: notion.notion_number,
                        notion_content: sanitizeRichContent(notion.notion_content),
                        parent_para: para.para_id,
                        owner_id: notion.owner_id || userId, // créateur d'origine conservé (« qui a fait quoi »)
                    }))
                )
            )
        );

        await prisma.$transaction(
            async (tx) => {
                // L'historique des notions (« qui a fait quoi ») serait effacé par la cascade :
                // on le relit pour le remettre en place sur les notions restaurées.
                const history = await tx.granuleRevision.findMany({ where: { project_id: project.pr_id } });

                // Étape 1 : supprimer l'arbre actuel (les Parts en cascade effacent tout)
                await tx.part.deleteMany({ where: { parent_pr: project.pr_id } });

                // Étape 2 : recréer l'arbre en forçant les mêmes ObjectIds
                // (pour ne pas invalider de références extérieures)
                if (parts.length) await tx.part.createMany({ data: parts.map((p) => p.data) });
                if (chapters.length) await tx.chapter.createMany({ data: chapters });
                if (paragraphs.length) await tx.paragraph.createMany({ data: paragraphs });
                if (notions.length) await tx.notion.createMany({ data: notions });

                const restoredNotionIds = new Set(notions.map((n) => n.notion_id));
                const keptHistory = history.filter((h) => restoredNotionIds.has(h.notion_id));
                if (keptHistory.length) await tx.granuleRevision.createMany({ data: keptHistory });

                // Étape 3 : métadonnées du projet
                await tx.project.update({
                    where: { pr_id: project.pr_id },
                    data: {
                        description: snapshot.project.description ?? undefined,
                        category: snapshot.project.category ?? undefined,
                        level: snapshot.project.level ?? undefined,
                        tags: snapshot.project.tags ?? undefined,
                        author: snapshot.project.author ?? undefined,
                        language: snapshot.project.language ?? undefined,
                    },
                });
            },
            { maxWait: 10_000, timeout: 60_000 }
        );
        console.log(`🗑️ Arbre du projet ${pr_name} remplacé par la révision ${rev_id}`);

        // ── Étape 4 : annoncer la restauration à Synapse (documents ouverts) ──
        const restoredDocuments: RestoredDocument[] = [
            ...parts.map((p) => ({ name: `part-${p.data.part_id}`, html: p.data.part_intro ?? "" })),
            ...chapters.map((c) => ({ name: `chapter-${c.chapter_id}`, html: c.chapter_intro ?? "" })),
            ...paragraphs.map((p) => ({ name: `paragraph-${p.para_id}`, html: p.para_intro ?? "" })),
            ...notions.map((n) => ({ name: `notion-${n.notion_id}`, html: n.notion_content })),
        ];
        const synapseNotified = await notifySynapseRestore(restoredDocuments);

        // 🔎 Réindexer le contenu restauré pour l'assistant IA
        await indexProjectSafe(project.pr_id);

        // ── Étape 5 : Les métadonnées restaurées figurent dans la liste des projets ──
        await cacheService.invalidateProjectLists();

        console.log(`✅ Projet ${pr_name} restauré depuis la révision ${rev_id}`);

        return successResponse("Projet restauré avec succès depuis la révision", {
            restored_revision_id: rev_id,
            backup_revision_id: backup.id,
            synapse_notified: synapseNotified,
            label: revision.label,
            restored_at: new Date().toISOString(),
        });

    } catch (error) {
        console.error("Erreur lors de la restauration:", error);
        return serverErrorResponse(
            "Erreur lors de la restauration de la révision",
            error instanceof Error ? error.message : undefined
        );
    }
}
