/**
 * Import bulk de structure (Agent IA & Intégration XCSM) — crée Parties → Notions en un appel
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
  validationErrorResponse,
  serverErrorResponse,
} from '@/utils/api-response';
import { htmlToYdocBuffer, isEmptyEditorHtml, isYdocBufferEmpty } from '@/lib/ydoc-seed';

type RouteParams = { params: Promise<{ pr_name: string }> };

function toPrismaBytes(
  value: Uint8Array | Buffer | ArrayBufferLike | null | undefined
): Uint8Array<ArrayBuffer> | undefined {
  if (!value) return undefined;
  const buf = Buffer.from(value as Uint8Array);
  const copy = new Uint8Array(new ArrayBuffer(buf.byteLength));
  copy.set(buf);
  return copy;
}

const xcsmIdsSchema = z.object({
  xcsm_id: z.string().trim().min(1).optional(),
  externalId: z.string().trim().min(1).optional(),
  external_id: z.string().trim().min(1).optional(),
});

const bulkNotionSchema = xcsmIdsSchema.extend({
  title: z.string().min(1).max(200).optional(),
  notion_name: z.string().min(1).max(200).optional(),
  content: z.string().optional(),
  notion_content: z.string().optional(),
  notion_number: z.number().int().positive().optional(),
}).passthrough().refine(
  (data) => Boolean((data.title || data.notion_name)?.trim()),
  { message: 'Le titre ou nom de la notion est requis' }
);

const bulkParagraphSchema = xcsmIdsSchema.extend({
  title: z.string().min(1).max(200).optional(),
  para_name: z.string().min(1).max(200).optional(),
  intro: z.string().optional(),
  para_intro: z.string().optional(),
  para_number: z.number().int().positive().optional(),
  notions: z.array(bulkNotionSchema).optional(),
}).passthrough().refine(
  (data) => Boolean((data.title || data.para_name)?.trim()),
  { message: 'Le titre ou nom du paragraphe est requis' }
);

const bulkChapterSchema = xcsmIdsSchema.extend({
  title: z.string().min(1).max(200).optional(),
  chapter_title: z.string().min(1).max(200).optional(),
  intro: z.string().optional(),
  chapter_intro: z.string().optional(),
  chapter_number: z.number().int().positive().optional(),
  paragraphs: z.array(bulkParagraphSchema).optional(),
}).passthrough().refine(
  (data) => Boolean((data.title || data.chapter_title)?.trim()),
  { message: 'Le titre du chapitre est requis' }
);

const bulkPartSchema = xcsmIdsSchema.extend({
  title: z.string().min(1).max(200).optional(),
  part_title: z.string().min(1).max(200).optional(),
  intro: z.string().optional(),
  part_intro: z.string().optional(),
  part_number: z.number().int().positive().optional(),
  chapters: z.array(bulkChapterSchema).optional(),
}).passthrough().refine(
  (data) => {
    const t = (data.title || data.part_title)?.trim() || '';
    return t.length >= 1 && t.length <= 200;
  },
  { message: 'Le titre de la partie est requis (1 à 200 caractères)' }
);

const bulkStructureSchema = xcsmIdsSchema.extend({
  source: z.string().trim().min(1).optional(),
  overwrite: z.boolean().optional(),
  parts: z.array(bulkPartSchema).min(1),
}).passthrough();

type ExternalIdMap = Record<string, {
  xcsm_id?: string;
  externalId?: string;
  external_id?: string;
}>;

function extractExternalIds(item: {
  xcsm_id?: string;
  externalId?: string;
  external_id?: string;
}) {
  const resolved = item.xcsm_id || item.externalId || item.external_id;
  if (!resolved) return null;
  return {
    xcsm_id: item.xcsm_id || resolved,
    externalId: item.externalId || resolved,
    external_id: item.external_id || resolved,
  };
}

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
            some: { guest_id: userId, invitation_state: 'Accepted' },
          },
        },
      ],
    },
  });
  return projects.find((p) => p.owner_id === userId) || projects[0] || null;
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

    const body = await request.json();
    const parsed = bulkStructureSchema.parse(body);
    const { parts, source } = parsed;
    const payloadExternalIds = extractExternalIds(parsed);
    const isXcsmSource =
      source?.toLowerCase() === 'xcsm' ||
      request.headers.get('x-auth-source') === 'xcsm' ||
      Boolean(payloadExternalIds);

    const stats = {
      parts: 0,
      chapters: 0,
      paragraphs: 0,
      notions: 0,
      updated: 0,
      skipped: 0,
    };

    const mappedIdentifiers: ExternalIdMap = {};

    let partCount = await prisma.part.count({ where: { parent_pr: project.pr_id } });

    for (const partData of parts) {
      const partTitle = (partData.title || partData.part_title || '').trim();
      const partIntro = partData.intro ?? partData.part_intro;
      const partIds = extractExternalIds(partData);

      let part = await prisma.part.findUnique({
        where: {
          part_title_parent_pr: {
            part_title: partTitle,
            parent_pr: project.pr_id,
          },
        },
      });

      if (!part) {
        partCount += 1;
        const partYdoc = toPrismaBytes(htmlToYdocBuffer(partIntro));
        part = await prisma.part.create({
          data: {
            part_title: partTitle,
            part_intro: partIntro || null,
            ...(partYdoc ? { part_ydoc: partYdoc } : {}),
            part_number: partData.part_number ?? partCount,
            parent_pr: project.pr_id,
            owner_id: userId,
          },
        });
        stats.parts += 1;
      } else if (partIntro && !hasText(part.part_intro)) {
        const partYdoc = toPrismaBytes(htmlToYdocBuffer(partIntro));
        await prisma.part.update({
          where: { part_id: part.part_id },
          data: {
            part_intro: partIntro,
            ...(partYdoc && isYdocBufferEmpty(part.part_ydoc as Buffer | null) ? { part_ydoc: partYdoc } : {}),
          },
        });
        stats.updated += 1;
      } else {
        stats.skipped += 1;
      }

      if (partIds) {
        mappedIdentifiers[`part:${part.part_id}`] = partIds;
      }

      let chapterCount = await prisma.chapter.count({ where: { parent_part: part.part_id } });

      for (const chapterData of partData.chapters || []) {
        const chapterTitle = (chapterData.title || chapterData.chapter_title || '').trim();
        const chapterIntro = chapterData.intro ?? chapterData.chapter_intro;
        const chapterIds = extractExternalIds(chapterData);

        let chapter = await prisma.chapter.findUnique({
          where: {
            parent_part_chapter_title: {
              chapter_title: chapterTitle,
              parent_part: part.part_id,
            },
          },
        });

        if (!chapter) {
          chapterCount += 1;
          const chapterYdoc = toPrismaBytes(htmlToYdocBuffer(chapterIntro));
          chapter = await prisma.chapter.create({
            data: {
              chapter_title: chapterTitle,
              chapter_intro: chapterIntro || null,
              ...(chapterYdoc ? { chapter_ydoc: chapterYdoc } : {}),
              chapter_number: chapterData.chapter_number ?? chapterCount,
              parent_part: part.part_id,
              owner_id: userId,
            },
          });
          stats.chapters += 1;
        } else if (chapterIntro && !hasText(chapter.chapter_intro)) {
          const chapterYdoc = toPrismaBytes(htmlToYdocBuffer(chapterIntro));
          await prisma.chapter.update({
            where: { chapter_id: chapter.chapter_id },
            data: {
              chapter_intro: chapterIntro,
              ...(chapterYdoc && isYdocBufferEmpty(chapter.chapter_ydoc as Buffer | null)
                ? { chapter_ydoc: chapterYdoc }
                : {}),
            },
          });
          stats.updated += 1;
        } else {
          stats.skipped += 1;
        }

        if (chapterIds) {
          mappedIdentifiers[`chapter:${chapter.chapter_id}`] = chapterIds;
        }

        let paraCount = await prisma.paragraph.count({ where: { parent_chapter: chapter.chapter_id } });

        for (const paraData of chapterData.paragraphs || []) {
          const paraTitle = (paraData.title || paraData.para_name || '').trim();
          const paraIntro = paraData.intro ?? paraData.para_intro;
          const paraIds = extractExternalIds(paraData);

          let paragraph = await prisma.paragraph.findFirst({
            where: {
              parent_chapter: chapter.chapter_id,
              para_name: paraTitle,
            },
          });

          if (!paragraph) {
            paraCount += 1;
            const paraYdoc = toPrismaBytes(htmlToYdocBuffer(paraIntro));
            paragraph = await prisma.paragraph.create({
              data: {
                para_name: paraTitle,
                para_intro: paraIntro || null,
                ...(paraYdoc ? { para_ydoc: paraYdoc } : {}),
                para_number: paraData.para_number ?? paraCount,
                parent_chapter: chapter.chapter_id,
                owner_id: userId,
              },
            });
            stats.paragraphs += 1;
          } else if (paraIntro && !hasText(paragraph.para_intro)) {
            const paraYdoc = toPrismaBytes(htmlToYdocBuffer(paraIntro));
            await prisma.paragraph.update({
              where: { para_id: paragraph.para_id },
              data: {
                para_intro: paraIntro,
                ...(paraYdoc && isYdocBufferEmpty(paragraph.para_ydoc as Buffer | null)
                  ? { para_ydoc: paraYdoc }
                  : {}),
              },
            });
            stats.updated += 1;
          } else {
            stats.skipped += 1;
          }

          if (paraIds) {
            mappedIdentifiers[`paragraph:${paragraph.para_id}`] = paraIds;
          }

          let notionCount = await prisma.notion.count({ where: { parent_para: paragraph.para_id } });

          for (const notionData of paraData.notions || []) {
            const notionTitle = (notionData.title || notionData.notion_name || '').trim();
            const notionContent = notionData.content ?? notionData.notion_content ?? '';
            const notionIds = extractExternalIds(notionData);

            const existingNotion = await prisma.notion.findUnique({
              where: {
                parent_para_notion_name: {
                  notion_name: notionTitle,
                  parent_para: paragraph.para_id,
                },
              },
            });

            if (existingNotion) {
              if (notionContent && isPlaceholderContent(existingNotion.notion_content)) {
                // Toujours réécrire le ydoc : l'éditeur collab lit le CRDT, pas seulement le HTML
                const notionYdoc = toPrismaBytes(htmlToYdocBuffer(notionContent));
                await prisma.notion.update({
                  where: { notion_id: existingNotion.notion_id },
                  data: {
                    notion_content: notionContent,
                    ...(notionYdoc ? { notion_ydoc: notionYdoc } : {}),
                  },
                });
                stats.updated += 1;
              } else {
                stats.skipped += 1;
              }
              if (notionIds) {
                mappedIdentifiers[`notion:${existingNotion.notion_id}`] = notionIds;
              }
              continue;
            }

            notionCount += 1;
            const notionYdoc = toPrismaBytes(htmlToYdocBuffer(notionContent));
            const createdNotion = await prisma.notion.create({
              data: {
                notion_name: notionTitle,
                notion_content: notionContent,
                ...(notionYdoc ? { notion_ydoc: notionYdoc } : {}),
                notion_number: notionData.notion_number ?? notionCount,
                parent_para: paragraph.para_id,
                owner_id: userId,
              },
            });
            stats.notions += 1;

            if (notionIds) {
              mappedIdentifiers[`notion:${createdNotion.notion_id}`] = notionIds;
            }
          }
        }
      }
    }

    await realtimeService.broadcastStructureChange(pr_name, 'STRUCTURE_CHANGED', {
      type: 'bulk',
      action: 'created',
      source: isXcsmSource ? 'xcsm' : source,
      stats,
    });
    await cacheService.invalidateProjectStructure(pr_name);

    return successResponse(
      'Structure importée avec succès',
      {
        stats,
        ...(isXcsmSource || source ? { source: source || 'xcsm' } : {}),
        ...(payloadExternalIds ? { externalIdentifiers: payloadExternalIds } : {}),
        ...(Object.keys(mappedIdentifiers).length > 0 ? { mappedIdentifiers } : {}),
      },
      201
    );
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