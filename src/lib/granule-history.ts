// src/lib/granule-history.ts — Module 8 : historique des modifications d'une notion
//
// Utilisé par Synapse (édition temps réel) : chaque enregistrement du document crée une
// révision « avant → après » attribuée à l'auteur. Les sauvegardes rapprochées d'un même
// auteur sont regroupées en une seule révision pour garder un historique lisible.

import type { PrismaClient } from '@prisma/client';

/** Nombre maximal de révisions conservées par notion. */
export const MAX_REVISIONS_PER_NOTION = 30;
/** Les modifications d'un même auteur à moins de 5 minutes d'intervalle sont regroupées. */
export const COALESCE_WINDOW_MS = 5 * 60 * 1000;

type Db = Pick<PrismaClient, 'granuleRevision' | 'notion'>;

export interface NotionEdit {
  notionId: string;
  authorId: string;
  before: string;
  after: string;
  now?: Date;
}

export type RecordResult = 'unchanged' | 'created' | 'merged' | 'reverted';

export async function recordNotionEdit(db: Db, edit: NotionEdit): Promise<RecordResult> {
  const { notionId, authorId, before, after } = edit;
  const now = edit.now ?? new Date();
  if ((before ?? '') === (after ?? '')) return 'unchanged';

  const last = await db.granuleRevision.findFirst({
    where: { notion_id: notionId },
    orderBy: { created_at: 'desc' },
    select: { id: true, author_id: true, content_before: true, content_after: true, created_at: true },
  });

  // Même auteur, peu de temps après, et la révision précédente se termine là où on reprend :
  // on prolonge cette révision au lieu d'en créer une nouvelle.
  if (
    last &&
    last.author_id === authorId &&
    last.content_after === before &&
    now.getTime() - new Date(last.created_at).getTime() < COALESCE_WINDOW_MS
  ) {
    if (last.content_before === after) {
      // L'auteur est revenu exactement à l'état de départ : la révision n'a plus d'objet.
      await db.granuleRevision.delete({ where: { id: last.id } });
      return 'reverted';
    }
    await db.granuleRevision.update({
      where: { id: last.id },
      data: { content_after: after, created_at: now },
    });
    return 'merged';
  }

  const notion = await db.notion.findUnique({
    where: { notion_id: notionId },
    select: { paragraph: { select: { chapter: { select: { part: { select: { parent_pr: true } } } } } } },
  });
  const projectId = notion?.paragraph?.chapter?.part?.parent_pr;
  if (!projectId) return 'unchanged';

  await db.granuleRevision.create({
    data: { notion_id: notionId, project_id: projectId, author_id: authorId, content_before: before ?? '', content_after: after, created_at: now },
  });

  const count = await db.granuleRevision.count({ where: { notion_id: notionId } });
  if (count > MAX_REVISIONS_PER_NOTION) {
    const oldest = await db.granuleRevision.findMany({
      where: { notion_id: notionId },
      orderBy: { created_at: 'asc' },
      take: count - MAX_REVISIONS_PER_NOTION,
      select: { id: true },
    });
    await db.granuleRevision.deleteMany({ where: { id: { in: oldest.map((r) => r.id) } } });
  }
  return 'created';
}
