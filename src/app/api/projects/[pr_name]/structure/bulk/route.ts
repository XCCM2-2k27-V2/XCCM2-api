/**
 * Import bulk de structure (Agent IA) — crée Parties → Notions en un appel
 */

import { NextRequest } from 'next/server';
import { z, ZodError } from 'zod';
import prisma from '@/lib/prisma';
import { cacheService } from '@/services/cache-service';
import { realtimeService } from '@/services/realtime-service';
import {
  successResponse,
  errorResponse,
  notFoundResponse,
  forbiddenResponse,
  validationErrorResponse,
  serverErrorResponse,
} from '@/utils/api-response';
import { htmlToYdocBuffer, isEmptyEditorHtml, isYdocBufferEmpty } from '@/lib/ydoc-seed';
import { indexProjectSafe } from '@/lib/ai/retrieval';
import { sanitizeRichContent } from '@/lib/sanitize-rich-content';
import { sanitizeDeep } from '@/utils/sanitize-html';

type RouteParams = { params: Promise<{ pr_name: string }> };

const bulkStructureSchema = z.object({
  parts: z.array(z.object({
    title: z.string().min(3).max(200),
    intro: z.string().optional(),
    chapters: z.array(z.object({
      title: z.string().min(1).max(200),
      intro: z.string().optional(),
      paragraphs: z.array(z.object({
        title: z.string().min(1).max(200),
        intro: z.string().optional(),
        notions: z.array(z.object({
          title: z.string().min(1).max(200),
          content: z.string().min(1),
        })).optional(),
      })).optional(),
    })).optional(),
  })).min(1),
});

function hasText(value: string | null | undefined): boolean {
  if (!value) return false;
  const stripped = value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return stripped.length >= 10;
}

function isPlaceholderContent(value: string | null | undefined): boolean {
  return isEmptyEditorHtml(value);
}

async function resolveProject(pr_name: string, userId: string) {
  const projects = await prisma.project.findMany({
    where: {
      pr_name,
      OR: [
        { owner_id: userId },
        {
          invitations: {
            some: { guest_id: userId, invitation_state: 'Accepted', role: 'EDITOR' },
          },
        },
      ],
    },
    include: {
      invitations: {
        where: { guest_id: userId, invitation_state: 'Accepted' },
        select: { role: true },
      },
    },
  });
  return projects.find((p) => p.owner_id === userId) || projects[0] || null;
}

/** Vrai si l'utilisateur n'est qu'invité en lecture seule (rôle VIEWER) sur ce projet. */
function isReadOnlyGuest(
  project: { owner_id: string; invitations: { role: string }[] },
  userId: string,
): boolean {
  return project.owner_id !== userId && project.invitations.every((i) => i.role === 'VIEWER');
}

export async function POST(request: NextRequest, context: RouteParams) {
  try {
    const userId = request.headers.get('x-user-id');
    if (!userId) {
      return errorResponse('Utilisateur non authentifié', undefined, 401);
    }

    const { pr_name: encodedName } = await context.params;
    const pr_name = decodeURIComponent(encodedName);
    const project = await resolveProject(pr_name, userId);

    if (!project) {
      return notFoundResponse('Projet non trouvé');
    }
    if (isReadOnlyGuest(project, userId)) {
      return forbiddenResponse('Vous avez un accès en lecture seule à ce projet : vous ne pouvez pas le modifier.');
    }

    const body = await request.json();
    // Contenu produit par l'IA : assaini avant enregistrement (introductions et notions).
    const { parts } = bulkStructureSchema.parse(sanitizeDeep(body));

    const stats = {
      parts: 0,
      chapters: 0,
      paragraphs: 0,
      notions: 0,
      updated: 0,
      skipped: 0,
    };

    let partCount = await prisma.part.count({ where: { parent_pr: project.pr_id } });

    for (const partData of parts) {
      let part = await prisma.part.findUnique({
        where: {
          part_title_parent_pr: {
            part_title: partData.title,
            parent_pr: project.pr_id,
          },
        },
      });

      if (!part) {
        partCount += 1;
        const partIntro = partData.intro ? sanitizeRichContent(partData.intro) : partData.intro;
        const partYdoc = htmlToYdocBuffer(partIntro);
        part = await prisma.part.create({
          data: {
            part_title: partData.title,
            part_intro: partIntro || null,
            ...(partYdoc ? { part_ydoc: partYdoc as any } : {}),
            part_number: partCount,
            parent_pr: project.pr_id,
            owner_id: userId,
          },
        });
        stats.parts += 1;
      } else if (partData.intro && !hasText(part.part_intro)) {
        const partIntro = sanitizeRichContent(partData.intro);
        const partYdoc = htmlToYdocBuffer(partIntro);
        await prisma.part.update({
          where: { part_id: part.part_id },
          data: {
            part_intro: partIntro,
            ...(partYdoc && isYdocBufferEmpty(part.part_ydoc as Buffer | null) ? { part_ydoc: partYdoc as any } : {}),
          },
        });
        stats.updated += 1;
      } else {
        stats.skipped += 1;
      }

      let chapterCount = await prisma.chapter.count({ where: { parent_part: part.part_id } });

      for (const chapterData of partData.chapters || []) {
        let chapter = await prisma.chapter.findUnique({
          where: {
            parent_part_chapter_title: {
              chapter_title: chapterData.title,
              parent_part: part.part_id,
            },
          },
        });

        if (!chapter) {
          chapterCount += 1;
          const chapterIntro = chapterData.intro ? sanitizeRichContent(chapterData.intro) : chapterData.intro;
          const chapterYdoc = htmlToYdocBuffer(chapterIntro);
          chapter = await prisma.chapter.create({
            data: {
              chapter_title: chapterData.title,
              chapter_intro: chapterIntro || null,
              ...(chapterYdoc ? { chapter_ydoc: chapterYdoc as any } : {}),
              chapter_number: chapterCount,
              parent_part: part.part_id,
              owner_id: userId,
            },
          });
          stats.chapters += 1;
        } else if (chapterData.intro && !hasText(chapter.chapter_intro)) {
          const chapterIntro = sanitizeRichContent(chapterData.intro);
          const chapterYdoc = htmlToYdocBuffer(chapterIntro);
          await prisma.chapter.update({
            where: { chapter_id: chapter.chapter_id },
            data: {
              chapter_intro: chapterIntro,
              ...(chapterYdoc && isYdocBufferEmpty(chapter.chapter_ydoc as Buffer | null)
                ? { chapter_ydoc: chapterYdoc as any }
                : {}),
            },
          });
          stats.updated += 1;
        } else {
          stats.skipped += 1;
        }

        let paraCount = await prisma.paragraph.count({ where: { parent_chapter: chapter.chapter_id } });

        for (const paraData of chapterData.paragraphs || []) {
          let paragraph = await prisma.paragraph.findFirst({
            where: {
              parent_chapter: chapter.chapter_id,
              para_name: paraData.title,
            },
          });

          if (!paragraph) {
            paraCount += 1;
            const paraIntro = paraData.intro ? sanitizeRichContent(paraData.intro) : paraData.intro;
            const paraYdoc = htmlToYdocBuffer(paraIntro);
            paragraph = await prisma.paragraph.create({
              data: {
                para_name: paraData.title,
                para_intro: paraIntro || null,
                ...(paraYdoc ? { para_ydoc: paraYdoc as any } : {}),
                para_number: paraCount,
                parent_chapter: chapter.chapter_id,
                owner_id: userId,
              },
            });
            stats.paragraphs += 1;
          } else if (paraData.intro && !hasText(paragraph.para_intro)) {
            const paraIntro = sanitizeRichContent(paraData.intro);
            const paraYdoc = htmlToYdocBuffer(paraIntro);
            await prisma.paragraph.update({
              where: { para_id: paragraph.para_id },
              data: {
                para_intro: paraIntro,
                ...(paraYdoc && isYdocBufferEmpty(paragraph.para_ydoc as Buffer | null)
                  ? { para_ydoc: paraYdoc as any }
                  : {}),
              },
            });
            stats.updated += 1;
          } else {
            stats.skipped += 1;
          }

          let notionCount = await prisma.notion.count({ where: { parent_para: paragraph.para_id } });

          for (const notionData of paraData.notions || []) {
            const existingNotion = await prisma.notion.findUnique({
              where: {
                parent_para_notion_name: {
                  notion_name: notionData.title,
                  parent_para: paragraph.para_id,
                },
              },
            });

            if (existingNotion) {
              if (notionData.content && isPlaceholderContent(existingNotion.notion_content)) {
                // Toujours réécrire le ydoc : l'éditeur collab lit le CRDT, pas seulement le HTML
                const notionContent = sanitizeRichContent(notionData.content);
                const notionYdoc = htmlToYdocBuffer(notionContent);
                await prisma.notion.update({
                  where: { notion_id: existingNotion.notion_id },
                  data: {
                    notion_content: notionContent,
                    ...(notionYdoc ? { notion_ydoc: notionYdoc as any } : {}),
                  },
                });
                stats.updated += 1;
              } else {
                stats.skipped += 1;
              }
              continue;
            }

            notionCount += 1;
            const notionContent = notionData.content ? sanitizeRichContent(notionData.content) : notionData.content;
            const notionYdoc = htmlToYdocBuffer(notionContent);
            await prisma.notion.create({
              data: {
                notion_name: notionData.title,
                notion_content: notionContent,
                ...(notionYdoc ? { notion_ydoc: notionYdoc as any } : {}),
                notion_number: notionCount,
                parent_para: paragraph.para_id,
                owner_id: userId,
              },
            });
            stats.notions += 1;
          }
        }
      }
    }

    await realtimeService.broadcastStructureChange(pr_name, 'STRUCTURE_CHANGED', {
      type: 'bulk',
      action: 'created',
      stats,
    });
    await cacheService.invalidateProjectStructure(pr_name);
    // 🔎 Indexer les notions créées ou complétées pour la recherche de l'assistant IA
    await indexProjectSafe(project.pr_id);

    return successResponse('Structure importée avec succès', { stats }, 201);
  } catch (error) {
    if (error instanceof ZodError) {
      const errors: Record<string, string[]> = {};
      error.issues.forEach((err) => {
        const field = err.path.join('.');
        if (!errors[field]) errors[field] = [];
        errors[field].push(err.message);
      });
      return validationErrorResponse(errors);
    }

    console.error('[Bulk Structure] Error:', error);
    return serverErrorResponse(
      'Erreur lors de l\'import bulk de la structure',
      error instanceof Error ? error.message : undefined
    );
  }
}
