/**
 * @fileoverview Graphe de connaissances : liens de mention entre notions.
 *
 * Source de vérité : le HTML des notions. Une mention y est écrite par l'éditeur
 * (nœud NotionMention du front) sous la forme :
 *   <a data-type="notion-mention" data-reference-id="<notion_id>" …>Libellé</a>
 *
 * La collection NotionLink en est un index, resynchronisé à chaque enregistrement
 * du contenu d'une notion. La cible n'étant pas une relation, un lien vers une
 * notion supprimée subsiste : c'est une mention rompue.
 *
 * Sécurité : les noms des notions ne sont résolus qu'à l'intérieur du projet
 * demandé, pour qu'une mention forgée vers un autre projet ne révèle rien.
 */
import prisma from "@/lib/prisma";

export type GranuleType = "part" | "chapter" | "paragraph" | "notion";

/** Notion mentionnée par une autre. `broken` : elle n'existe plus dans le projet. */
export interface MentionedNotion {
    notion_id: string;
    notion_name: string | null;
    broken: boolean;
}

/** Notion qui en mentionne une autre. */
export interface MentioningNotion {
    notion_id: string;
    notion_name: string;
}

/** Notion dont des mentions deviennent rompues après une suppression. */
export interface BrokenMentionSource extends MentioningNotion {
    broken_target_ids: string[];
}

/** Arête du graphe de connaissances d'un projet. */
export interface ProjectLink {
    source_id: string;
    target_id: string;
    broken: boolean;
}

const ANCHOR_OPENING_TAG = /<a\b[^>]*>/gi;
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const MENTION_TYPE = "notion-mention";
const PRISMA_UNIQUE_VIOLATION = "P2002";

function readAttribute(tag: string, name: string): string | null {
    const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
    return match ? (match[1] ?? match[2]) : null;
}

/**
 * Identifiants des notions mentionnées dans un HTML, sans doublon, dans l'ordre
 * d'apparition. Les identifiants qui ne sont pas des ObjectId valides sont ignorés.
 */
export function extractMentionedNotionIds(html: string | null | undefined): string[] {
    if (!html) return [];
    const ids = new Set<string>();
    for (const [tag] of html.matchAll(ANCHOR_OPENING_TAG)) {
        if (readAttribute(tag, "data-type") !== MENTION_TYPE) continue;
        const id = readAttribute(tag, "data-reference-id");
        if (id && OBJECT_ID.test(id)) ids.add(id.toLowerCase());
    }
    return [...ids];
}

/**
 * Aligne les liens sortants d'une notion sur les mentions de son HTML.
 * Une notion qui se mentionne elle-même est ignorée.
 */
export async function syncNotionLinks(sourceId: string, projectId: string, html: string | null | undefined): Promise<void> {
    const wanted = new Set(extractMentionedNotionIds(html).filter((id) => id !== sourceId));
    const existing = await prisma.notionLink.findMany({
        where: { source_id: sourceId },
        select: { link_id: true, target_id: true },
    });

    const existingTargets = new Set(existing.map((link) => link.target_id));
    const obsoleteLinkIds = existing.filter((link) => !wanted.has(link.target_id)).map((link) => link.link_id);
    const newTargets = [...wanted].filter((id) => !existingTargets.has(id));

    if (obsoleteLinkIds.length > 0) {
        await prisma.notionLink.deleteMany({ where: { link_id: { in: obsoleteLinkIds } } });
    }
    if (newTargets.length > 0) {
        try {
            await prisma.notionLink.createMany({
                data: newTargets.map((target_id) => ({ source_id: sourceId, target_id, project_id: projectId })),
            });
        } catch (error) {
            // Deux enregistrements simultanés peuvent créer le même lien : il existe déjà, c'est le résultat voulu.
            if ((error as { code?: string })?.code !== PRISMA_UNIQUE_VIOLATION) throw error;
        }
    }
}

/** Nom des notions demandées qui existent dans le projet. */
async function notionNamesInProject(ids: string[], projectId: string): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const notions = await prisma.notion.findMany({
        where: {
            notion_id: { in: [...new Set(ids)] },
            paragraph: { chapter: { part: { parent_pr: projectId } } },
        },
        select: { notion_id: true, notion_name: true },
    });
    return new Map(notions.map((notion) => [notion.notion_id, notion.notion_name]));
}

/** Mentions faites par une notion, et notions qui la mentionnent. */
export async function getNotionMentions(
    notionId: string,
    projectId: string,
): Promise<{ mentions: MentionedNotion[]; mentioned_by: MentioningNotion[] }> {
    const [outgoing, incoming] = await Promise.all([
        prisma.notionLink.findMany({ where: { source_id: notionId }, select: { target_id: true } }),
        prisma.notionLink.findMany({ where: { target_id: notionId, project_id: projectId }, select: { source_id: true } }),
    ]);
    const targetIds = outgoing.map((link) => link.target_id);
    const sourceIds = incoming.map((link) => link.source_id);
    const names = await notionNamesInProject([...targetIds, ...sourceIds], projectId);

    return {
        mentions: targetIds.map((id) => ({
            notion_id: id,
            notion_name: names.get(id) ?? null,
            broken: !names.has(id),
        })),
        mentioned_by: sourceIds
            .filter((id) => names.has(id))
            .map((id) => ({ notion_id: id, notion_name: names.get(id)! })),
    };
}

/** Identifiants des notions contenues dans un granule (lui-même s'il s'agit d'une notion). */
export async function notionIdsUnderGranule(type: GranuleType, granuleId: string): Promise<string[]> {
    const where = {
        notion: { notion_id: granuleId },
        paragraph: { parent_para: granuleId },
        chapter: { paragraph: { parent_chapter: granuleId } },
        part: { paragraph: { chapter: { parent_part: granuleId } } },
    }[type];
    const notions = await prisma.notion.findMany({ where, select: { notion_id: true } });
    return notions.map((notion) => notion.notion_id);
}

/**
 * Notions du projet, hors du lot supprimé, dont des mentions pointent vers une
 * notion de ce lot. À appeler avant la suppression.
 */
export async function findMentionsBrokenByDeletion(
    deletedNotionIds: string[],
    projectId: string,
): Promise<BrokenMentionSource[]> {
    if (deletedNotionIds.length === 0) return [];
    const deleted = new Set(deletedNotionIds);
    const links = await prisma.notionLink.findMany({
        where: { target_id: { in: deletedNotionIds }, project_id: projectId },
        select: { source_id: true, target_id: true },
    });

    const targetsBySource = new Map<string, string[]>();
    for (const link of links) {
        if (deleted.has(link.source_id)) continue;
        targetsBySource.set(link.source_id, [...(targetsBySource.get(link.source_id) ?? []), link.target_id]);
    }
    const names = await notionNamesInProject([...targetsBySource.keys()], projectId);

    return [...targetsBySource]
        .filter(([sourceId]) => names.has(sourceId))
        .map(([sourceId, targetIds]) => ({
            notion_id: sourceId,
            notion_name: names.get(sourceId)!,
            broken_target_ids: targetIds,
        }));
}

/** Arêtes du graphe d'un projet ; `existingNotionIds` : notions actuelles du projet. */
export async function getProjectLinks(projectId: string, existingNotionIds: Iterable<string>): Promise<ProjectLink[]> {
    const existing = new Set(existingNotionIds);
    const links = await prisma.notionLink.findMany({
        where: { project_id: projectId },
        select: { source_id: true, target_id: true },
    });
    return links
        .filter((link) => existing.has(link.source_id))
        .map((link) => ({ ...link, broken: !existing.has(link.target_id) }));
}
