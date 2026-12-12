import 'dotenv/config';
import prisma from '../src/lib/prisma';
import { indexNotionSafe } from '../src/lib/ai/retrieval';

async function main() {
  const notions = await prisma.notion.findMany({ select: { notion_id: true } });
  console.log(`[reindex] ${notions.length} notions à traiter`);

  let done = 0;
  for (const n of notions) {
    await indexNotionSafe(n.notion_id);
    done++;
    if (done % 50 === 0) console.log(`[reindex] ${done}/${notions.length}`);
  }

  const existing = new Set(notions.map((n) => n.notion_id));
  const indexed = await prisma.coursePassage.findMany({
    select: { notion_id: true },
    distinct: ['notion_id'],
  });
  const orphans = indexed.map((p) => p.notion_id).filter((id) => !existing.has(id));
  if (orphans.length) {
    await prisma.coursePassage.deleteMany({ where: { notion_id: { in: orphans } } });
  }
  console.log(`[reindex] terminé, ${orphans.length} notions orphelines nettoyées`);
}

main()
  .catch((e) => {
    console.error('[reindex] échec', e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());