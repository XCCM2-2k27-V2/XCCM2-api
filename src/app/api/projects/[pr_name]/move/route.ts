/**
 * @fileoverview Route API pour deplacer un granule vers un nouveau parent
 * Permet de changer le parent d'un Chapter, Paragraph ou Notion
 */

import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { indexNotionSafe } from "@/lib/ai/retrieval";
import { realtimeService } from "@/services/realtime-service";
import { cacheService } from "@/services/cache-service";
import {
    successResponse,
    errorResponse,
    notFoundResponse,
    serverErrorResponse,
} from "@/utils/api-response";

type RouteParams = {
    params: Promise<{ pr_name: string }>;
};

interface MoveRequest {
    type: 'chapter' | 'paragraph' | 'notion';
    itemId: string;
    newParentId: string;
    newNumber?: number;
}

/**
 * @openapi
 * /api/projects/{pr_name}/move:
 *   patch:
 *     tags:
 *       - Projects
 *     summary: Déplacer un granule vers un nouveau parent
 *     description: Permet de changer le parent d'un chapitre, paragraphe ou notion.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema:
 *           type: string
 *         description: Nom du projet
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/MoveGranuleRequest'
 *     responses:
 *       200:
 *         description: Déplacement réussi
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiSuccess'
 *       400:
 *         description: Parent cible invalide ou non autorisé
 *       404:
 *         description: Projet ou granule source non trouvé
 */
export async function PATCH(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) {
            return errorResponse("Utilisateur non authentifie", undefined, 401);
        }

        const { pr_name: encodedName } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        // Verifier que le projet appartient a l'utilisateur ou qu'il y est invite
        const projects = await prisma.project.findMany({
            where: {
                pr_name: pr_name,
                OR: [
                    { owner_id: userId },
                    {
                        invitations: {
                            some: {
                                guest_id: userId,
                                invitation_state: "Accepted", role: "EDITOR"
                            }
                        }
                    }
                ]
            },
        });

        // 🚨 Priorité au projet possédé par l'utilisateur s'il y a plusieurs matches
        const project = projects.find(p => p.owner_id === userId) || projects[0];

        if (!project) {
            return notFoundResponse("Projet non trouve");
        }

        const body: MoveRequest = await request.json();
        const { type, itemId, newParentId, newNumber } = body;

        console.log(`🔄 Deplacement ${type}: ${itemId} -> nouveau parent: ${newParentId}`);

        if (type === 'chapter') {
            // Deplacer un chapitre vers une nouvelle partie
            const chapter = await prisma.chapter.findUnique({
                where: { chapter_id: itemId },
                include: { part: true },
            });

            if (!chapter) {
                return notFoundResponse("Chapitre non trouve");
            }

            // Verifier que la nouvelle partie appartient au meme projet
            const newPart = await prisma.part.findUnique({
                where: { part_id: newParentId },
            });

            if (!newPart || newPart.parent_pr !== project.pr_id) {
                return errorResponse("Partie cible invalide", undefined, 400);
            }

            // Calculer le nouveau numero si non fourni
            let targetNumber = newNumber;
            if (!targetNumber) {
                const maxChapter = await prisma.chapter.aggregate({
                    where: { parent_part: newParentId },
                    _max: { chapter_number: true },
                });
                targetNumber = (maxChapter._max.chapter_number || 0) + 1;
            }

            // Mettre a jour le chapitre
            const updated = await prisma.chapter.update({
                where: { chapter_id: itemId },
                data: {
                    parent_part: newParentId,
                    chapter_number: targetNumber,
                },
            });

            // 📡 Broadcast temps réel
            await realtimeService.broadcastStructureChange(
                pr_name,
                'STRUCTURE_CHANGED',
                {
                    type: 'chapter',
                    action: 'moved',
                    itemId: itemId,
                    newParentId: newParentId
                }
            );

            // 🗑️ Invalider le cache
            await cacheService.invalidateProjectStructure(pr_name);

            return successResponse("Chapitre deplace avec succes", { chapter: updated });

        } else if (type === 'paragraph') {
            // Deplacer un paragraphe vers un nouveau chapitre
            const paragraph = await prisma.paragraph.findUnique({
                where: { para_id: itemId },
            });

            if (!paragraph) {
                return notFoundResponse("Paragraphe non trouve");
            }

            // Verifier que le nouveau chapitre appartient au meme projet
            const newChapter = await prisma.chapter.findUnique({
                where: { chapter_id: newParentId },
                include: { part: true },
            });

            if (!newChapter || newChapter.part.parent_pr !== project.pr_id) {
                return errorResponse("Chapitre cible invalide", undefined, 400);
            }

            // Calculer le nouveau numero si non fourni
            let targetNumber = newNumber;
            if (!targetNumber) {
                const maxPara = await prisma.paragraph.aggregate({
                    where: { parent_chapter: newParentId },
                    _max: { para_number: true },
                });
                targetNumber = (maxPara._max.para_number || 0) + 1;
            }

            // Mettre a jour le paragraphe
            const updated = await prisma.paragraph.update({
                where: { para_id: itemId },
                data: {
                    parent_chapter: newParentId,
                    para_number: targetNumber,
                },
            });

            // 📡 Broadcast temps réel
            await realtimeService.broadcastStructureChange(
                pr_name,
                'STRUCTURE_CHANGED',
                {
                    type: 'paragraph',
                    action: 'moved',
                    itemId: itemId,
                    newParentId: newParentId
                }
            );

            // 🗑️ Invalider le cache
            await cacheService.invalidateProjectStructure(pr_name);

            return successResponse("Paragraphe deplace avec succes", { paragraph: updated });

        } else if (type === 'notion') {
            // Deplacer une notion vers un nouveau paragraphe
            const notion = await prisma.notion.findUnique({
                where: { notion_id: itemId },
            });

            if (!notion) {
                return notFoundResponse("Notion non trouvee");
            }

            // Verifier que le nouveau paragraphe appartient au meme projet
            const newParagraph = await prisma.paragraph.findUnique({
                where: { para_id: newParentId },
                include: {
                    chapter: {
                        include: { part: true },
                    },
                },
            });

            if (!newParagraph || newParagraph.chapter.part.parent_pr !== project.pr_id) {
                return errorResponse("Paragraphe cible invalide", undefined, 400);
            }

            // Calculer le nouveau numero si non fourni
            let targetNumber = newNumber;
            if (!targetNumber) {
                const maxNotion = await prisma.notion.aggregate({
                    where: { parent_para: newParentId },
                    _max: { notion_number: true },
                });
                targetNumber = (maxNotion._max.notion_number || 0) + 1;
            }

            // Mettre a jour la notion
            const updated = await prisma.notion.update({
                where: { notion_id: itemId },
                data: {
                    parent_para: newParentId,
                    notion_number: targetNumber,
                },
            });
            // 🔎 Le paragraphe parent a changé : son nom doit suivre dans l'index
            await indexNotionSafe(itemId);

            // 📡 Broadcast temps réel
            await realtimeService.broadcastStructureChange(
                pr_name,
                'STRUCTURE_CHANGED',
                {
                    type: 'notion',
                    action: 'moved',
                    itemId: itemId,
                    newParentId: newParentId
                }
            );

            // 🗑️ Invalider le cache
            await cacheService.invalidateProjectStructure(pr_name);

            return successResponse("Notion deplacee avec succes", { notion: updated });

        } else {
            return errorResponse("Type de granule invalide", undefined, 400);
        }

    } catch (error) {
        console.error("❌ Erreur critique lors du deplacement:", error);
        return serverErrorResponse(
            error instanceof Error ? error.message : undefined
        );
    }
}
