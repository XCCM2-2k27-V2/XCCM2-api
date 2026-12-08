import prisma from '@/lib/prisma';
import { extractKeywords, searchPassages, type FoundPassage } from '@/lib/ai/retrieval';

const OBJECT_ID = /^[a-f0-9]{24}$/i;

export interface AiScope {
  projectId: string;
  mode: 'reader' | 'author';
}

export interface CourseLookup {
  scope: AiScope | null;
  hasKeywords: boolean;
  passages: FoundPassage[];
  failed: boolean;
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
    return allowed ? { projectId: p.pr_id, mode: 'reader' } : null;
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

export async function lookupCourse(
  userId: string | null,
  context: Record<string, unknown> | undefined,
  question: string,
  previousQuestion = ''
): Promise<CourseLookup> {
  const hasKeywords = extractKeywords(question).length > 0;
  try {
    const scope = await resolveAiScope(userId, context);
    if (!scope || !hasKeywords) return { scope, hasKeywords, passages: [], failed: false };
    let passages = await searchPassages(scope.projectId, question, 4);
    // Relance sans passage : on cherche avec la question précédente (la nouvelle en premier,
    // car extractKeywords ne garde que les 8 premiers mots-clés).
    if (passages.length === 0 && previousQuestion.trim()) {
      passages = await searchPassages(scope.projectId, `${question}\n${previousQuestion}`, 4);
    }
    return { scope, hasKeywords, passages, failed: false };
  } catch (e) {
    console.error('[ai] recherche dans le cours impossible', e);
    return { scope: null, hasKeywords, passages: [], failed: true };
  }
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