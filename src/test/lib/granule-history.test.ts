import { describe, it, expect, beforeEach } from 'vitest';
import { recordNotionEdit, MAX_REVISIONS_PER_NOTION } from '@/lib/granule-history';

type Rev = { id: string; notion_id: string; project_id: string; author_id: string; content_before: string; content_after: string; created_at: Date };

function fakeDb(projectId: string | null = 'proj') {
  const revs: Rev[] = [];
  let n = 0;
  const byNotion = (id: string) => revs.filter((r) => r.notion_id === id);
  const db = {
    granuleRevision: {
      findFirst: async ({ where }: any) => byNotion(where.notion_id).sort((a, b) => +b.created_at - +a.created_at)[0] ?? null,
      findMany: async ({ where, take }: any) => byNotion(where.notion_id).sort((a, b) => +a.created_at - +b.created_at).slice(0, take),
      create: async ({ data }: any) => { const r = { id: `r${++n}`, ...data }; revs.push(r); return r; },
      update: async ({ where, data }: any) => Object.assign(revs.find((r) => r.id === where.id)!, data),
      delete: async ({ where }: any) => { revs.splice(revs.findIndex((r) => r.id === where.id), 1); },
      deleteMany: async ({ where }: any) => { for (const id of where.id.in) revs.splice(revs.findIndex((r) => r.id === id), 1); },
      count: async ({ where }: any) => byNotion(where.notion_id).length,
    },
    notion: {
      findUnique: async () => (projectId ? { paragraph: { chapter: { part: { parent_pr: projectId } } } } : null),
    },
  };
  return { db: db as any, revs };
}

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 10, min));

describe('recordNotionEdit', () => {
  let ctx: ReturnType<typeof fakeDb>;
  beforeEach(() => { ctx = fakeDb(); });

  it("n'enregistre rien si le contenu est identique", async () => {
    expect(await recordNotionEdit(ctx.db, { notionId: 'n', authorId: 'a', before: '<p>x</p>', after: '<p>x</p>' })).toBe('unchanged');
    expect(ctx.revs).toHaveLength(0);
  });

  it('regroupe les sauvegardes rapprochées du même auteur', async () => {
    await recordNotionEdit(ctx.db, { notionId: 'n', authorId: 'a', before: 'v0', after: 'v1', now: at(0) });
    expect(await recordNotionEdit(ctx.db, { notionId: 'n', authorId: 'a', before: 'v1', after: 'v2', now: at(2) })).toBe('merged');
    expect(ctx.revs).toHaveLength(1);
    expect(ctx.revs[0]).toMatchObject({ content_before: 'v0', content_after: 'v2', project_id: 'proj' });
  });

  it('crée une nouvelle révision pour un autre auteur ou après la fenêtre de regroupement', async () => {
    await recordNotionEdit(ctx.db, { notionId: 'n', authorId: 'a', before: 'v0', after: 'v1', now: at(0) });
    expect(await recordNotionEdit(ctx.db, { notionId: 'n', authorId: 'b', before: 'v1', after: 'v2', now: at(1) })).toBe('created');
    expect(await recordNotionEdit(ctx.db, { notionId: 'n', authorId: 'b', before: 'v2', after: 'v3', now: at(30) })).toBe('created');
    expect(ctx.revs.map((r) => r.author_id)).toEqual(['a', 'b', 'b']);
  });

  it("supprime la révision si l'auteur revient à l'état de départ", async () => {
    await recordNotionEdit(ctx.db, { notionId: 'n', authorId: 'a', before: 'v0', after: 'v1', now: at(0) });
    expect(await recordNotionEdit(ctx.db, { notionId: 'n', authorId: 'a', before: 'v1', after: 'v0', now: at(1) })).toBe('reverted');
    expect(ctx.revs).toHaveLength(0);
  });

  it(`garde au plus ${MAX_REVISIONS_PER_NOTION} révisions par notion`, async () => {
    for (let i = 0; i < MAX_REVISIONS_PER_NOTION + 3; i++) {
      await recordNotionEdit(ctx.db, { notionId: 'n', authorId: i % 2 ? 'a' : 'b', before: `v${i}`, after: `v${i + 1}`, now: at(i) });
    }
    expect(ctx.revs).toHaveLength(MAX_REVISIONS_PER_NOTION);
    expect(ctx.revs[0].content_before).toBe('v3');
  });

  it('ignore une notion orpheline (sans projet)', async () => {
    const orphan = fakeDb(null);
    expect(await recordNotionEdit(orphan.db, { notionId: 'n', authorId: 'a', before: 'x', after: 'y' })).toBe('unchanged');
  });
});
