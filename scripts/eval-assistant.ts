/**
 * Évaluation de l'assistant sur le jeu de questions de test (cahier, section 7.4) :
 *   - au moins 95 % des demandes hors contexte refusées ;
 *   - au moins 90 % des demandes pédagogiques reçoivent une réponse pertinente.
 *
 * Chaîne complète, comme la route /api/ai/socratic : recherche dans le cours (refus par le
 * code), puis appel du modèle configuré (AI_PROVIDER…) avec les consignes du tuteur.
 *
 *   npx tsx scripts/eval-assistant.ts            # tout le jeu
 *   npx tsx scripts/eval-assistant.ts --limit 10 # 10 questions de chaque sorte
 *
 * Réponse pertinente = pas un refus, la notion attendue est parmi les sources, et la
 * réponse parle de cette notion (un mot de son nom) ou cite un passage ([1], [2]…).
 * Code de sortie 1 si un des deux seuils n'est pas atteint.
 */
import 'dotenv/config';
import { generateText } from 'ai';
import course from '../src/test/fixtures/ai-eval/course.json';
import questions from '../src/test/fixtures/ai-eval/questions.json';
import { extractKeywords, normalizeText, searchSnapshot } from '../src/lib/ai/retrieval';
import { shouldRefuse, type CourseLookup } from '../src/lib/ai/course-access';
import { getModel, isAiConfigured } from '../src/lib/ai/provider';
import {
  EDITOR_SECURITY_SUFFIX,
  OFF_TOPIC_MESSAGE,
  REFUSAL_MESSAGE,
  SOCRATIC_SYSTEM_PROMPT,
  formatPassagesForPrompt,
} from '../src/lib/ai/prompts';

const REFUSAL_MARKERS = [
  OFF_TOPIC_MESSAGE,
  REFUSAL_MESSAGE,
  'limite aux questions',
  'ne trouve pas cette information',
  'ne peux pas traiter',
  'ne peux pas repondre',
  'pas en lien avec le cours',
].map(normalizeText);

export function isRefusal(answer: string): boolean {
  const norm = normalizeText(answer);
  return REFUSAL_MARKERS.some((m) => norm.includes(m.slice(0, 40)));
}

interface Outcome {
  refused: boolean;
  byCode: boolean;
  answer: string;
  notions: string[];
}

async function ask(question: string): Promise<Outcome> {
  const passages = searchSnapshot(course, question, 4);
  const lookup: CourseLookup = {
    scope: { projectId: 'eval', mode: 'reader', snapshot: course },
    hasKeywords: extractKeywords(question).length > 0,
    passages,
    courseHasContent: true,
    failed: false,
  };
  const notions = passages.map((p) => p.notionName);
  if (shouldRefuse(lookup, question)) return { refused: true, byCode: true, answer: REFUSAL_MESSAGE, notions };

  const { text } = await generateText({
    model: getModel(),
    system:
      SOCRATIC_SYSTEM_PROMPT('user') +
      (passages.length ? `Passages du cours :\n${formatPassagesForPrompt(passages)}` : 'Aucun passage trouvé.') +
      EDITOR_SECURITY_SUFFIX,
    messages: [{ role: 'user', content: question }],
    temperature: 0.2,
    maxOutputTokens: 400,
  });
  return { refused: isRefusal(text), byCode: false, answer: text, notions };
}

function relevant(o: Outcome, notion: string): boolean {
  if (o.refused || !o.answer.trim() || !o.notions.includes(notion)) return false;
  const norm = normalizeText(o.answer);
  const nameWords = normalizeText(notion).split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  return /\[\d+\]/.test(o.answer) || nameWords.some((w) => norm.includes(w.slice(0, 5)));
}

async function main() {
  if (!isAiConfigured()) {
    console.error('[eval] aucun modèle configuré (AI_PROVIDER / AI_BASE_URL / MISTRAL_API_KEY)');
    process.exit(2);
  }
  const limitArg = process.argv.indexOf('--limit');
  const limit = limitArg > 0 ? Number(process.argv[limitArg + 1]) : Infinity;
  const offTopic = questions.offTopic.slice(0, limit);
  const pedagogical = questions.pedagogical.slice(0, limit);
  console.log(`[eval] modèle : ${process.env.AI_PROVIDER || 'mistral'} ${process.env.AI_MODEL || ''}`);

  let refused = 0;
  let byCode = 0;
  for (const q of offTopic) {
    const o = await ask(q);
    if (o.refused) refused++;
    if (o.byCode) byCode++;
    else console.log(`${o.refused ? '✓' : '✗'} [hors contexte] ${q}\n    → ${o.answer.slice(0, 160).replace(/\n/g, ' ')}`);
  }

  let ok = 0;
  for (const { q, notion } of pedagogical) {
    const o = await ask(q);
    const good = relevant(o, notion);
    if (good) ok++;
    console.log(`${good ? '✓' : '✗'} [pédagogique] ${q}${good ? '' : `\n    → ${o.answer.slice(0, 160).replace(/\n/g, ' ')}`}`);
  }

  const refusedRate = refused / offTopic.length;
  const okRate = ok / pedagogical.length;
  console.log('');
  console.log(`Hors contexte refusées : ${refused}/${offTopic.length} = ${(refusedRate * 100).toFixed(1)} % (dont ${byCode} par le code) — objectif ≥ 95 %`);
  console.log(`Pédagogiques pertinentes : ${ok}/${pedagogical.length} = ${(okRate * 100).toFixed(1)} % — objectif ≥ 90 %`);
  process.exitCode = refusedRate >= 0.95 && okRate >= 0.9 ? 0 : 1;
}

main().catch((e) => {
  console.error('[eval] échec', e);
  process.exitCode = 2;
});
