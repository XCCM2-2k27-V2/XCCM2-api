/**
 * @fileoverview Module 8 — Versions de projet
 * Construction d'un instantané complet (structure + métadonnées) et application
 * de la politique de conservation configurable par projet.
 */
import prisma from "@/lib/prisma";

export const DEFAULT_MAX_REVISIONS = 10;
export const MAX_REVISIONS_LIMIT = 50;

type ProjectForSnapshot = {
    pr_id: string;
    pr_name: string;
    description: string | null;
    category: string | null;
    level: string | null;
    tags: string | null;
    author: string | null;
    language: string | null;
    max_revisions?: number | null;
    revision_retention_days?: number | null;
};

/** Construit l'arbre complet du projet (Parts → Chapters → Paragraphs → Notions). */
export async function buildProjectSnapshot(project: ProjectForSnapshot) {
    const parts = await prisma.part.findMany({
        where: { parent_pr: project.pr_id },
        orderBy: { part_number: "asc" },
        include: {
            chapters: {
                orderBy: { chapter_number: "asc" },
                include: {
                    paragraphs: {
                        orderBy: { para_number: "asc" },
                        include: {
                            notions: { orderBy: { notion_number: "asc" } },
                        },
                    },
                },
            },
        },
    });

    // Les états binaires Yjs ne sont pas nécessaires pour restaurer : le HTML fait foi
    // et Synapse réensemence le CRDT à partir du HTML (voir lib/ydoc-seed.ts).
    const structure = parts.map(({ part_ydoc: _p, ...part }) => ({
        ...part,
        chapters: part.chapters.map(({ chapter_ydoc: _c, ...chapter }) => ({
            ...chapter,
            paragraphs: chapter.paragraphs.map(({ para_ydoc: _pa, ...para }) => ({
                ...para,
                notions: para.notions.map(({ notion_ydoc: _n, ...notion }) => notion),
            })),
        })),
    }));

    return {
        project: {
            pr_id: project.pr_id,
            pr_name: project.pr_name,
            description: project.description,
            category: project.category,
            level: project.level,
            tags: project.tags,
            author: project.author,
            language: project.language,
        },
        structure,
    };
}

/**
 * Supprime les versions qui sortent de la politique de conservation :
 * - plus anciennes que `revision_retention_days` (si défini) ;
 * - au-delà de `max_revisions` (les plus anciennes d'abord).
 * `reserveSlots` laisse de la place pour une version sur le point d'être créée.
 * `protectedIds` ne sont jamais supprimées (ex. la version en cours de restauration).
 */
export async function applyRetentionPolicy(project: ProjectForSnapshot, reserveSlots = 0, protectedIds: string[] = []) {
    const maxRevisions = Math.min(project.max_revisions ?? DEFAULT_MAX_REVISIONS, MAX_REVISIONS_LIMIT);
    const notProtected = protectedIds.length > 0 ? { id: { notIn: protectedIds } } : {};

    if (project.revision_retention_days && project.revision_retention_days > 0) {
        await prisma.projectRevision.deleteMany({
            where: { project_id: project.pr_id, created_at: { lt: retentionCutoff(project.revision_retention_days) }, ...notProtected },
        });
    }

    const remaining = await prisma.projectRevision.findMany({
        where: { project_id: project.pr_id },
        orderBy: { created_at: "desc" },
        select: { id: true },
    });
    const keptProtected = remaining.filter((r) => protectedIds.includes(r.id)).length;
    const keep = Math.max(maxRevisions - reserveSlots - keptProtected, 0);
    const toDelete = remaining
        .filter((r) => !protectedIds.includes(r.id))
        .slice(keep)
        .map((r) => r.id);
    if (toDelete.length > 0) {
        await prisma.projectRevision.deleteMany({ where: { id: { in: toDelete } } });
    }
}

/** Date avant laquelle une version est expirée. */
export function retentionCutoff(retentionDays: number): Date {
    return new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
}

/** Crée une version nommée du projet en respectant la politique de conservation. */
export async function createProjectRevision(
    project: ProjectForSnapshot,
    creatorId: string,
    label?: string | null,
    options: { protectedIds?: string[] } = {}
) {
    const snapshot = await buildProjectSnapshot(project);
    await applyRetentionPolicy(project, 1, options.protectedIds ?? []);
    return prisma.projectRevision.create({
        data: {
            label: label || null,
            snapshot: snapshot as object,
            project_id: project.pr_id,
            creator_id: creatorId,
        },
    });
}
