/**
 * Répare les contenus abîmés par l'ancien champ Yjs du serveur (voir repairLegacyYdoc dans
 * src/lib/ydoc-seed.ts) : le HTML lu par les étudiants a pu perdre des mentions ou revenir
 * à une ancienne version. À lancer une fois, Synapse ARRÊTÉ, après une sauvegarde de la base.
 *
 *   npm run repair:ydoc              affiche ce qui serait réparé, sans rien écrire
 *   npm run repair:ydoc -- --apply   répare
 */
import 'dotenv/config';
import * as Y from 'yjs';
import prisma from '../src/lib/prisma';
import { sanitizeRichContent } from '../src/lib/sanitize-rich-content';
import { hasLegacyContent, loadYdocFromGranule, toUint8Array, ydocToHtml } from '../src/lib/ydoc-seed';

const apply = process.argv.includes('--apply');

interface Granule { id: string; name: string; ydoc: Uint8Array | null; html: string | null }
type Save = (id: string, ydoc: Uint8Array<ArrayBuffer>, html: string) => Promise<unknown>;

const preview = (html: string | null) => {
  const text = (html ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const mentions = (html?.match(/data-type="notion-mention"/g) ?? []).length;
  return `${text.length} caractères, ${mentions} mention(s)`;
};

async function repair(type: string, granules: Granule[], save: Save) {
  let count = 0;
  for (const { id, name, ydoc, html } of granules) {
    const bytes = toUint8Array(ydoc);
    if (!bytes) continue;
    const stored = new Y.Doc();
    Y.applyUpdate(stored, bytes);
    if (!hasLegacyContent(stored)) continue;

    const repaired = loadYdocFromGranule(bytes, html);
    const repairedHtml = ydocToHtml(repaired);
    if (repairedHtml === null) {
      console.warn(`[repair] ${type} « ${name} » (${id}) : contenu illisible, laissé tel quel`);
      continue;
    }
    const clean = sanitizeRichContent(repairedHtml);
    count++;
    console.log(`[repair] ${type} « ${name} » (${id}) : ${preview(html)} → ${preview(clean)}`);
    if (apply) await save(id, new Uint8Array(Y.encodeStateAsUpdate(repaired)), clean);
  }
  console.log(`[repair] ${type} : ${count} sur ${granules.length} ${apply ? 'réparé(s)' : 'à réparer'}`);
}

async function main() {
  const notions = await prisma.notion.findMany({ select: { notion_id: true, notion_name: true, notion_ydoc: true, notion_content: true } });
  await repair('notion', notions.map((n) => ({ id: n.notion_id, name: n.notion_name, ydoc: n.notion_ydoc, html: n.notion_content })),
    (id, notion_ydoc, notion_content) => prisma.notion.update({ where: { notion_id: id }, data: { notion_ydoc, notion_content } }));

  const paragraphs = await prisma.paragraph.findMany({ select: { para_id: true, para_name: true, para_ydoc: true, para_intro: true } });
  await repair('paragraphe', paragraphs.map((p) => ({ id: p.para_id, name: p.para_name, ydoc: p.para_ydoc, html: p.para_intro })),
    (id, para_ydoc, para_intro) => prisma.paragraph.update({ where: { para_id: id }, data: { para_ydoc, para_intro } }));

  const chapters = await prisma.chapter.findMany({ select: { chapter_id: true, chapter_title: true, chapter_ydoc: true, chapter_intro: true } });
  await repair('chapitre', chapters.map((c) => ({ id: c.chapter_id, name: c.chapter_title, ydoc: c.chapter_ydoc, html: c.chapter_intro })),
    (id, chapter_ydoc, chapter_intro) => prisma.chapter.update({ where: { chapter_id: id }, data: { chapter_ydoc, chapter_intro } }));

  const parts = await prisma.part.findMany({ select: { part_id: true, part_title: true, part_ydoc: true, part_intro: true } });
  await repair('partie', parts.map((p) => ({ id: p.part_id, name: p.part_title, ydoc: p.part_ydoc, html: p.part_intro })),
    (id, part_ydoc, part_intro) => prisma.part.update({ where: { part_id: id }, data: { part_ydoc, part_intro } }));

  if (!apply) console.log('[repair] rien n’a été écrit. Ajouter « -- --apply » pour réparer.');
}

main()
  .catch((e) => {
    console.error('[repair] échec', e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
