/**
 * @fileoverview Corbeille des granules supprimés (modèle DeletedGranule).
 *
 * Avant de supprimer un granule, DELETE /granules/{id} en garde ici une copie
 * complète : le granule et sa descendance, avec contenus, documents collaboratifs
 * (en base64), auteurs et révisions des notions (supprimées en cascade sinon).
 *
 * L'annulation (POST /granules/{id}) restaure uniquement depuis cette copie :
 * - l'élément revient à l'identique, historique compris ;
 * - les identifiants d'un élément supprimé ne peuvent être repris que par sa
 *   propre restauration, dans son projet (personne ne peut les « réserver »).
 */
import prisma from "@/lib/prisma";
import type { GranuleType } from "@/lib/notion-links";

/** Durée pendant laquelle une suppression peut être annulée. */
export const TRASH_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const NOTION_WITH_REVISIONS = { include: { revisions: true } } as const;
const PARAGRAPH_SUBTREE = { include: { notions: NOTION_WITH_REVISIONS } } as const;
const CHAPTER_SUBTREE = { include: { paragraphs: PARAGRAPH_SUBTREE } } as const;

/** Le granule et toute sa descendance, tels que la restauration les recrée. */
function loadSubtree(type: GranuleType, id: string) {
    switch (type) {
        case "part":
            return prisma.part.findUnique({ where: { part_id: id }, include: { chapters: CHAPTER_SUBTREE } });
        case "chapter":
            return prisma.chapter.findUnique({ where: { chapter_id: id }, include: { paragraphs: PARAGRAPH_SUBTREE } });
        case "paragraph":
            return prisma.paragraph.findUnique({ where: { para_id: id }, include: { notions: NOTION_WITH_REVISIONS } });
        case "notion":
            return prisma.notion.findUnique({ where: { notion_id: id }, include: { revisions: true } });
    }
}

/**
 * Valeur enregistrable en JSON : octets (documents collaboratifs) en base64,
 * dates en ISO, à toute profondeur.
 */
export function toJsonValue(value: unknown): unknown {
    if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map(toJsonValue);
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toJsonValue(item)]));
    }
    return value;
}

/**
 * Copie le granule dans la corbeille. À appeler avant de le supprimer : un échec
 * doit empêcher la suppression, sinon elle ne pourrait plus être annulée.
 */
export async function moveToTrash({ type, id, projectId, userId }: {
    type: GranuleType;
    id: string;
    projectId: string;
    userId: string;
}): Promise<void> {
    const granule = await loadSubtree(type, id);
    if (!granule) throw new Error(`Granule ${type} ${id} introuvable : copie impossible`);

    const data = {
        granule_type: type,
        project_id: projectId,
        snapshot: toJsonValue(granule) as object,
        deleted_by: userId,
        deleted_at: new Date(),
    };
    // Une nouvelle suppression du même élément (refaire après annuler) remplace la copie
    await prisma.deletedGranule.upsert({
        where: { granule_id: id },
        create: { granule_id: id, ...data },
        update: data,
    });
}

/** Copie gardée pour un granule supprimé, ou null. */
export function findInTrash(id: string) {
    return prisma.deletedGranule.findUnique({ where: { granule_id: id } });
}

/** Retire la copie une fois l'élément restauré (sans échouer si elle a déjà disparu). */
export async function removeFromTrash(id: string): Promise<void> {
    await prisma.deletedGranule.deleteMany({ where: { granule_id: id } });
}

/** Efface les copies trop anciennes pour être encore restaurées. */
export async function purgeExpiredTrash(now: Date = new Date()): Promise<void> {
    await prisma.deletedGranule.deleteMany({
        where: { deleted_at: { lt: new Date(now.getTime() - TRASH_RETENTION_DAYS * DAY_MS) } },
    });
}
