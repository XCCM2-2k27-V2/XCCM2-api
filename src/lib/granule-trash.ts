/**
 * @fileoverview Corbeille des granules supprimés (modèles DeletedGranule et DeletedRevision).
 *
 * Avant de supprimer un granule, DELETE /granules/{id} en garde ici une copie : un
 * document par élément (le granule et sa descendance) et un par révision de ses
 * notions, reliés par root_id, l'identifiant de l'élément dont la suppression a été
 * demandée. Un seul document pour le tout dépasserait vite la limite de 16 Mo de
 * MongoDB : les images sont en base64 dans le texte, et chaque révision en garde deux
 * versions. Découpée, chaque copie a la taille du document d'origine, qui tenait déjà.
 *
 * L'annulation (POST /granules/{id}) restaure uniquement depuis ces copies :
 * - l'élément revient à l'identique, document collaboratif et historique compris ;
 * - les identifiants d'un élément supprimé ne peuvent être repris que par sa propre
 *   restauration, dans son projet (personne ne peut les « réserver »).
 *
 * Cohérence :
 * - l'élément supprimé est écrit en dernier, donc une copie n'est visible qu'une fois
 *   complète ; un échec efface ce que cet appel a déjà écrit, et rien d'autre ;
 * - les opérations sur un même élément passent l'une après l'autre (withGranuleLock) :
 *   deux suppressions simultanées (double clic) mélangeraient leurs copies ;
 * - une copie de plus de 30 jours n'est plus restaurable, même avant d'être effacée.
 */
import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { GranuleType } from "@/lib/notion-links";

/** Durée pendant laquelle une suppression peut être annulée. */
export const TRASH_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Date avant laquelle une suppression ne peut plus être annulée. */
const expiryCutoff = (now: Date) => new Date(now.getTime() - TRASH_RETENTION_DAYS * DAY_MS);

const queues = new Map<string, Promise<void>>();

/**
 * Exécute les opérations sur un même élément l'une après l'autre, dans ce processus.
 * Suppression et restauration s'y déroulent en plusieurs écritures : deux à la fois
 * sur le même élément mélangeraient leurs copies, et l'historique serait perdu.
 */
export async function withGranuleLock<T>(granuleId: string, task: () => Promise<T>): Promise<T> {
    const key = granuleId.toLowerCase();
    const previous = queues.get(key) ?? Promise.resolve();
    const result = previous.then(task);
    const done = result.then(() => undefined, () => undefined);
    queues.set(key, done);
    try {
        return await result;
    } finally {
        if (queues.get(key) === done) queues.delete(key);
    }
}

/** Noms des champs de chaque type de granule. */
const SHAPE = {
    part: { id: "part_id", parent: "parent_pr", ydoc: "part_ydoc", children: "chapters", childType: "chapter" },
    chapter: { id: "chapter_id", parent: "parent_part", ydoc: "chapter_ydoc", children: "paragraphs", childType: "paragraph" },
    paragraph: { id: "para_id", parent: "parent_chapter", ydoc: "para_ydoc", children: "notions", childType: "notion" },
    notion: { id: "notion_id", parent: "parent_para", ydoc: "notion_ydoc", children: null, childType: null },
} as const;

type Row = Record<string, unknown>;

/** Un élément de la copie, prêt à être rangé. */
interface TrashedItem {
    granule_type: GranuleType;
    granule_id: string;
    parent_id: string;
    data: Prisma.InputJsonObject; // valeurs simples : textes, nombres, identifiants
    ydoc: Uint8Array<ArrayBuffer> | null;
}

const PARAGRAPH_SUBTREE = { include: { notions: true } } as const;
const CHAPTER_SUBTREE = { include: { paragraphs: PARAGRAPH_SUBTREE } } as const;

/** Le granule et sa descendance, sans les révisions (copiées une à une, à part). */
function loadSubtree(type: GranuleType, id: string): Promise<Row | null> {
    switch (type) {
        case "part":
            return prisma.part.findUnique({ where: { part_id: id }, include: { chapters: CHAPTER_SUBTREE } });
        case "chapter":
            return prisma.chapter.findUnique({ where: { chapter_id: id }, include: { paragraphs: PARAGRAPH_SUBTREE } });
        case "paragraph":
            return prisma.paragraph.findUnique({ where: { para_id: id }, include: { notions: true } });
        case "notion":
            return prisma.notion.findUnique({ where: { notion_id: id } });
    }
}

/** Les éléments d'un sous-arbre, parents avant enfants, chacun sans ses enfants. */
function flatten(type: GranuleType, row: Row): TrashedItem[] {
    const shape = SHAPE[type];
    const { [shape.ydoc]: ydoc, ...fields } = row;
    const children = shape.children ? (fields[shape.children] as Row[] | undefined) ?? [] : [];
    if (shape.children) delete fields[shape.children];

    const item: TrashedItem = {
        granule_type: type,
        granule_id: fields[shape.id] as string,
        parent_id: fields[shape.parent] as string,
        data: fields as Prisma.InputJsonObject,
        ydoc: (ydoc as Uint8Array<ArrayBuffer> | null | undefined) ?? null,
    };
    return [item, ...(shape.childType ? children.flatMap((child) => flatten(shape.childType, child)) : [])];
}

/** Retire toutes les copies rangées sous ces éléments supprimés. */
async function removeGroups(rootIds: string[]): Promise<void> {
    if (rootIds.length === 0) return;
    await prisma.deletedGranule.deleteMany({ where: { root_id: { in: rootIds } } });
    await prisma.deletedRevision.deleteMany({ where: { root_id: { in: rootIds } } });
}

/**
 * Des éléments qui existent n'ont rien à faire dans la corbeille : une copie qui les
 * contient encore date d'une suppression déjà annulée (retrait de la copie échoué), ou
 * d'une copie interrompue dont les révisions n'ont pas pu être effacées. Sans ce
 * ménage, leurs identifiants, uniques dans la corbeille, bloqueraient la suppression.
 */
async function discardStaleCopies(granuleIds: string[], notionIds: string[]): Promise<void> {
    const [granules, revisions] = await Promise.all([
        prisma.deletedGranule.findMany({ where: { granule_id: { in: granuleIds } }, select: { root_id: true } }),
        prisma.deletedRevision.findMany({ where: { notion_id: { in: notionIds } }, select: { root_id: true } }),
    ]);
    await removeGroups([...new Set([...granules, ...revisions].map((copy) => copy.root_id))]);
}

/**
 * Range une copie du granule dans la corbeille. À appeler avant de le supprimer :
 * un échec doit empêcher la suppression, sinon elle ne pourrait plus être annulée.
 */
export async function moveToTrash({ type, id, projectId, userId }: {
    type: GranuleType;
    id: string;
    projectId: string;
    userId: string;
}): Promise<void> {
    const subtree = await loadSubtree(type, id);
    if (!subtree) throw new Error(`Granule ${type} ${id} introuvable : copie impossible`);

    const [root, ...descendants] = flatten(type, subtree);
    const notionIds = [root, ...descendants].filter((item) => item.granule_type === "notion").map((item) => item.granule_id);
    await discardStaleCopies([root, ...descendants].map((item) => item.granule_id), notionIds);

    const common = { root_id: id, project_id: projectId, deleted_by: userId, deleted_at: new Date() };
    // Documents écrits par cet appel : les seuls à effacer en cas d'échec
    const written = { granules: [] as string[], revisions: [] as string[] };
    try {
        for (const item of descendants) {
            written.granules.push((await prisma.deletedGranule.create({ data: { ...common, ...item } })).id);
        }

        // Révisions une à une : ensemble, elles pèsent souvent plus que la limite de MongoDB
        const revisionIds = await prisma.granuleRevision.findMany({
            where: { notion_id: { in: notionIds } },
            select: { id: true },
        });
        for (const { id: revisionId } of revisionIds) {
            const revision = await prisma.granuleRevision.findUnique({ where: { id: revisionId } });
            if (!revision) continue; // élaguée entre-temps (30 révisions au plus par notion)
            const copy = await prisma.deletedRevision.create({
                data: {
                    root_id: id,
                    revision_id: revision.id,
                    notion_id: revision.notion_id,
                    project_id: revision.project_id,
                    author_id: revision.author_id,
                    content_before: revision.content_before,
                    content_after: revision.content_after,
                    created_at: revision.created_at,
                    deleted_at: common.deleted_at,
                },
            });
            written.revisions.push(copy.id);
        }

        // En dernier : la copie n'est trouvée par la restauration qu'une fois complète
        await prisma.deletedGranule.create({ data: { ...common, ...root } });
    } catch (error) {
        await Promise.all([
            prisma.deletedGranule.deleteMany({ where: { id: { in: written.granules } } }),
            prisma.deletedRevision.deleteMany({ where: { id: { in: written.revisions } } }),
        ]).catch((err) => console.error("[corbeille] Copie partielle non effacée :", err));
        throw error;
    }
}

/** Granule supprimé reconstruit depuis la corbeille, sans ses révisions. */
export interface TrashedGranule {
    type: GranuleType;
    project_id: string;
    granule: Row;
}

/**
 * Copie du granule supprimé `rootId`, reconstruite avec sa descendance, ou null s'il n'y
 * en a pas ou si elle a expiré (elle n'est effacée qu'au prochain passage de la purge).
 */
export async function findInTrash(rootId: string, now: Date = new Date()): Promise<TrashedGranule | null> {
    const items = await prisma.deletedGranule.findMany({
        where: { root_id: rootId, deleted_at: { gte: expiryCutoff(now) } },
    });
    const root = items.find((item) => item.granule_id === rootId);
    if (!root) return null;

    const build = (item: (typeof items)[number]): Row => {
        const shape = SHAPE[item.granule_type as GranuleType];
        const node: Row = { ...(item.data as Row), ...(item.ydoc ? { [shape.ydoc]: item.ydoc } : {}) };
        if (shape.children) {
            node[shape.children] = items.filter((child) => child.parent_id === item.granule_id).map(build);
        }
        return node;
    };
    return { type: root.granule_type as GranuleType, project_id: root.project_id, granule: build(root) };
}

/** Remet les révisions des notions de `rootId`, une à une, avec leurs identifiants d'origine. */
export async function restoreRevisionsFromTrash(rootId: string): Promise<void> {
    const copies = await prisma.deletedRevision.findMany({ where: { root_id: rootId }, select: { id: true } });
    for (const { id } of copies) {
        const copy = await prisma.deletedRevision.findUnique({ where: { id } });
        if (!copy) continue;
        await prisma.granuleRevision.create({
            data: {
                id: copy.revision_id,
                notion_id: copy.notion_id,
                project_id: copy.project_id,
                author_id: copy.author_id,
                content_before: copy.content_before,
                content_after: copy.content_after,
                created_at: copy.created_at,
            },
        });
    }
}

/** Retire la copie une fois l'élément restauré (sans échouer si elle a déjà disparu). */
export async function removeFromTrash(rootId: string): Promise<void> {
    await removeGroups([rootId]);
}

/**
 * Efface les copies trop anciennes pour être encore restaurées. Les éléments d'abord :
 * sans l'élément supprimé, une copie n'est plus trouvée, même si ses révisions restent
 * un instant.
 */
export async function purgeExpiredTrash(now: Date = new Date()): Promise<void> {
    const where = { deleted_at: { lt: expiryCutoff(now) } };
    await prisma.deletedGranule.deleteMany({ where });
    await prisma.deletedRevision.deleteMany({ where });
}
