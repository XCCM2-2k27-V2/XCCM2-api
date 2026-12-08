import { createHash } from 'crypto';
import prisma from '../prisma';

const PASSAGE_SIZE = 800;
const MIN_SCORE = 0.3;

export interface FoundPassage {
  notionName: string;
  paraName: string;
  text: string;
  score: number;
}

/** Minuscules + suppression des accents, pour comparer sans tenir compte de la forme. */
export function normalizeText(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function htmlToText(html: string): string {
  return html
    .replace(/<\/(p|h[1-6]|li|div|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

export function splitIntoPassages(text: string): string[] {
  const passages: string[] = [];
  let current = '';
  const flush = () => {
    if (current.trim()) passages.push(current.trim());
    current = '';
  };

  for (const line of text.split('\n')) {
    const clean = line.trim();
    if (!clean) continue;
    // une ligne plus longue qu'un passage est découpée
    for (let i = 0; i < clean.length; i += PASSAGE_SIZE) {
      const piece = clean.slice(i, i + PASSAGE_SIZE);
      if (current && current.length + piece.length + 1 > PASSAGE_SIZE) flush();
      current += (current ? '\n' : '') + piece;
    }
  }
  flush();
  return passages;
}

export async function indexNotion(notionId: string): Promise<void> {
  const notion = await prisma.notion.findUnique({
    where: { notion_id: notionId },
    include: { paragraph: { include: { chapter: { include: { part: true } } } } },
  });
  if (!notion) return;

  const projectId = notion.paragraph.chapter.part.parent_pr;
  const paraName = notion.paragraph.para_name;
  const text = htmlToText(notion.notion_content ?? '');

  // le hash couvre aussi les noms : renommer une notion réindexe ses passages
  const hash = createHash('sha256')
    .update(`${projectId}|${notion.notion_name}|${paraName}|${text}`)
    .digest('hex');

  const existing = await prisma.coursePassage.findFirst({
    where: { notion_id: notionId },
    select: { content_hash: true },
  });
  if (existing?.content_hash === hash) return; // rien n'a changé

  const passages = splitIntoPassages(text);

  await prisma.$transaction([
    prisma.coursePassage.deleteMany({ where: { notion_id: notionId } }),
    prisma.coursePassage.createMany({
      data: passages.map((p, i) => ({
        project_id: projectId,
        notion_id: notionId,
        notion_name: notion.notion_name,
        para_name: paraName,
        position: i,
        text: p,
        text_norm: normalizeText(p),
        content_hash: hash,
      })),
    }),
  ]);
}

export async function removeNotionIndex(notionId: string): Promise<void> {
  await prisma.coursePassage.deleteMany({ where: { notion_id: notionId } });
}

const STOP_WORDS = new Set([
  'le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'et', 'ou', 'que', 'qui', 'est', 'en',
  'dans', 'pour', 'sur', 'par', 'au', 'aux', 'ce', 'ces', 'cette', 'quoi', 'comment',
  'quel', 'quelle', 'quels', 'quelles', 'pas', 'son', 'sa', 'ses', 'avec', 'sans', 'sont',
  'merci', 'bonjour', 'salut', 'bonsoir', 'oui', 'non', 'ok', 'daccord', 'svp', 'stp',
  'peux', 'veux', 'pouvez', 'voudrais', 'explique', 'expliquer', 'dis', 'dites',
  // Mots des questions de relance (« je ne comprends pas », « donne un exemple »…) :
  // sans eux, ces messages ne contiennent aucun mot-clé et ne sont jamais refusés.
  'peut', 'faut', 'veut', 'dire', 'faire', 'fait', 'mais', 'donc', 'alors', 'aussi', 'encore',
  'plus', 'moins', 'tres', 'bien', 'mieux', 'comme', 'tout', 'tous', 'toute', 'toutes',
  'cela', 'ceci', 'rien', 'elle', 'elles', 'ils', 'nous', 'vous', 'moi', 'toi', 'lui', 'leur',
  'pourquoi', 'comprends', 'comprend', 'comprendre', 'compris', 'pige',
  'exemple', 'exemples', 'donne', 'donner', 'donnez', 'autre', 'autres',
  'reformule', 'reformuler', 'reformulez', 'simplement', 'simple', 'clairement', 'clair',
  'resume', 'resumer', 'resumez', 'detail', 'details', 'detaille', 'detailler', 'developpe',
  'explication', 'explications', 'expliques', 'expliquez', 'signifie',
  'aide', 'aider', 'aidez', 'besoin', 'question', 'questions', 'reponse', 'repondre',
]);

export function extractKeywords(question: string): string[] {
  const words = normalizeText(question)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(s|x)$/, '') : w)); // pluriels simples
  return [...new Set(words)].slice(0, 8);
}

export async function searchPassages(
  projectId: string,
  question: string,
  k = 4
): Promise<FoundPassage[]> {
  const words = extractKeywords(question);
  if (words.length === 0) return [];

  const rows = await prisma.coursePassage.findMany({
    where: {
      project_id: projectId,
      OR: words.map((w) => ({ text_norm: { contains: w } })),
    },
    take: 60,
  });

  return rows
    .map((r) => ({
      notionName: r.notion_name,
      paraName: r.para_name,
      text: r.text,
      score: words.filter((w) => r.text_norm.includes(w)).length / words.length,
    }))
    .filter((p) => p.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

export async function indexNotionSafe(notionId: string): Promise<void> {
  try {
    await indexNotion(notionId);
  } catch (e) {
    console.error('[index] indexNotion a échoué pour', notionId, e);
  }
}

/**
 * Réindexe les notions d'un paragraphe : à appeler quand le paragraphe est renommé,
 * car son nom est stocké dans les passages (et cité comme source).
 */
export async function indexParagraphSafe(paraId: string): Promise<void> {
  try {
    const notions = await prisma.notion.findMany({
      where: { parent_para: paraId },
      select: { notion_id: true },
    });
    for (const n of notions) await indexNotionSafe(n.notion_id);
  } catch (e) {
    console.error('[index] indexParagraph a échoué pour', paraId, e);
  }
}

/**
 * Réindexe tout un projet (import en masse, agent, restauration, modèle) et retire
 * les passages des notions qui n'existent plus. Les notions inchangées sont ignorées
 * grâce au hash, donc l'appel reste peu coûteux.
 */
export async function indexProjectSafe(projectId: string): Promise<void> {
  try {
    const notions = await prisma.notion.findMany({
      where: { paragraph: { chapter: { part: { parent_pr: projectId } } } },
      select: { notion_id: true },
    });
    for (const n of notions) await indexNotionSafe(n.notion_id);
    await prisma.coursePassage.deleteMany({
      where: { project_id: projectId, notion_id: { notIn: notions.map((n) => n.notion_id) } },
    });
  } catch (e) {
    console.error('[index] indexProject a échoué pour', projectId, e);
  }
}