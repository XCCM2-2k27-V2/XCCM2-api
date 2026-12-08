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

export async function lookupCourse(
  userId: string | null,
  context: Record<string, unknown> | undefined,
  question: string
): Promise<CourseLookup> {
  const hasKeywords = extractKeywords(question).length > 0;
  try {
    const scope = await resolveAiScope(userId, context);
    if (!scope || !hasKeywords) return { scope, hasKeywords, passages: [], failed: false };
    const passages = await searchPassages(scope.projectId, question, 4);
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