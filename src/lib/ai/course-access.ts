import prisma from '@/lib/prisma';
import {
  ensureProjectIndexed,
  extractKeywords,
  normalizeText,
  searchPassages,
  searchSnapshot,
  type FoundPassage,
} from '@/lib/ai/retrieval';

const OBJECT_ID = /^[a-f0-9]{24}$/i;

export interface AiScope {
  projectId: string;
  mode: 'reader' | 'author';
  /** Document publié figé (JSON) : l'étudiant n'est interrogé que sur ce contenu. */
  snapshot?: unknown[];
}

export interface CourseLookup {
  scope: AiScope | null;
  hasKeywords: boolean;
  passages: FoundPassage[];
  /** Le cours a du contenu cherchable : sans lui, une question sans passage n'est pas refusée. */
  courseHasContent: boolean;
  failed: boolean;
}

function parseSnapshot(urlContent: string | null | undefined): unknown[] | undefined {
  if (!urlContent || !urlContent.trimStart().startsWith('[')) return undefined;
  try {
    const parsed = JSON.parse(urlContent);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function resolveAiScope(
  userId: string | null,
  context: Record<string, unknown> | undefined
): Promise<AiScope | null> {
  if (!userId || !OBJECT_ID.test(userId)) return null;

  const docId = typeof context?.docId === 'string' ? context.docId : null;
  if (docId) {
    if (!OBJECT_ID.test(docId)) return null;
    const doc = await prisma.document.findUnique({
      where: { doc_id: docId },
      select: {
        url_content: true,
        project: {
          select: {
            pr_id: true,
            owner_id: true,
            is_published: true,
            invitations: {
              where: { guest_id: userId, invitation_state: 'Accepted' },
              select: { id: true },
            },
            classroom_links: {
              select: {
                classroom: {
                  select: {
                    teacher_id: true,
                    enrollments: { where: { student_id: userId }, select: { id: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    const p = doc?.project;
    if (!p) return null;
    const allowed =
      p.owner_id === userId ||
      p.is_published ||
      p.invitations.length > 0 ||
      p.classroom_links.some(
        (l) => l.classroom.teacher_id === userId || l.classroom.enrollments.length > 0
      );
    if (!allowed) return null;
    const snapshot = parseSnapshot(doc?.url_content);
    return { projectId: p.pr_id, mode: 'reader', ...(snapshot ? { snapshot } : {}) };
  }

  const projectName = typeof context?.projectName === 'string' ? context.projectName : null;
  if (!projectName) return null;
  const project = await prisma.project.findFirst({
    where: {
      pr_name: projectName,
      OR: [
        { owner_id: userId },
        { invitations: { some: { guest_id: userId, invitation_state: 'Accepted' } } },
      ],
    },
    select: { pr_id: true },
  });
  return project ? { projectId: project.pr_id, mode: 'author' } : null;
}

/**
 * Dernière question de l'utilisateur et celle d'avant, pour relire une relance
 * (« et sa complexité ? ») avec le sujet de la question précédente.
 */
export function lastUserQuestions(
  messages: { role: string; content: string }[]
): { question: string; previous: string } {
  const asked = messages.filter((m) => m.role === 'user').map((m) => m.content ?? '');
  return { question: asked[asked.length - 1] ?? '', previous: asked[asked.length - 2] ?? '' };
}

/**
 * Cherche dans le cours les passages qui répondent à la question.
 *
 * - Une question avec ses propres mots-clés n'est cherchée qu'avec eux : un message hors
 *   sujet qui suit une vraie question n'hérite pas des passages de celle-ci.
 * - Une relance sans mot-clé (« je ne comprends pas », « donne un exemple ») est cherchée
 *   avec la question précédente, pour garder le contexte ; elle n'est jamais refusée.
 * - Le cours est indexé à la volée s'il ne l'a jamais été (cours antérieurs à l'assistant).
 */
export async function lookupCourse(
  userId: string | null,
  context: Record<string, unknown> | undefined,
  question: string,
  previousQuestion = ''
): Promise<CourseLookup> {
  const hasKeywords = extractKeywords(question).length > 0;
  const empty = { hasKeywords, passages: [], courseHasContent: false };
  let scope: AiScope | null = null;
  try {
    scope = await resolveAiScope(userId, context);
    if (!scope) return { ...empty, scope, failed: false };

    const query = hasKeywords ? question : previousQuestion.trim();
    if (scope.snapshot) {
      const passages = query ? searchSnapshot(scope.snapshot, query, 4) : [];
      return { scope, hasKeywords, passages, courseHasContent: true, failed: false };
    }

    const courseHasContent = await ensureProjectIndexed(scope.projectId);
    const passages = query && courseHasContent ? await searchPassages(scope.projectId, query, 4) : [];
    return { scope, hasKeywords, passages, courseHasContent, failed: false };
  } catch (e) {
    console.error('[ai] recherche dans le cours impossible', e);
    return { ...empty, scope, failed: true };
  }
}

/**
 * Vrai si un mot-clé de la question figure dans le texte fourni (notion en cours
 * d'édition côté auteur, pas encore indexée).
 */
export function questionMatchesText(question: string, text: string): boolean {
  const norm = normalizeText(text);
  return !!norm && extractKeywords(question).some((w) => norm.includes(w));
}

/**
 * Faut-il refuser sans appeler le modèle ? Oui quand la question porte sur un sujet
 * (elle a des mots-clés) que le cours ne contient pas. Jamais quand le cours est vide
 * ou pas encore indexable, ni quand la recherche a échoué.
 */
export function shouldRefuse(lookup: CourseLookup, question: string, localText = ''): boolean {
  if (lookup.failed || !lookup.scope || !lookup.courseHasContent) return false;
  if (!lookup.hasKeywords || lookup.passages.length > 0) return false;
  return !questionMatchesText(question, localText);
}

export function toSources(passages: FoundPassage[]): { notionName: string; paraName: string }[] {
  const seen = new Set<string>();
  const out: { notionName: string; paraName: string }[] = [];
  for (const p of passages) {
    const key = `${p.paraName}|${p.notionName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ notionName: p.notionName, paraName: p.paraName });
  }
  return out;
}