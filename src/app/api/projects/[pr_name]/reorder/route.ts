/**
 * @fileoverview Route API pour réordonner plusieurs granules au sein d'un même parent
 * Résout les problèmes de contrainte unique lors de déplacements multiples
 */

import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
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

interface ReorderRequest {
    type: 'part' | 'chapter' | 'paragraph' | 'notion';
    items: { id: string; number: number }[];
}

/**
 * @openapi
 * /api/projects/{pr_name}/reorder:
 *   post:
 *     tags:
 *       - Projects
 *     summary: Réordonner plusieurs granules en masse
 *     description: Permet de mettre à jour les numéros d'ordre de plusieurs granules du même parent en une transaction.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/BulkReorderRequest'
 *     responses:
 *       200:
 *         description: Réordonnancement réussi
 */
export async function POST(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) {
            return errorResponse("Utilisateur non authentifié", undefined, 401);
        }

        const { pr_name: encodedName } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        // Vérifier l'accès au projet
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
            return notFoundResponse("Projet non trouvé");
        }

        const body: ReorderRequest = await request.json();
        const { type, items } = body;

        if (!items || !Array.isArray(items) || items.length === 0) {
            return errorResponse("Liste d'items invalide", undefined, 400);
        }

        console.log(`📦 Reorder Bulk ${type} for ${pr_name} (${items.length} items)`);

        // Exécuter en transaction
        await prisma.$transaction(async (tx) => {
            const TEMP_OFFSET = 10000;
            const itemIds = items.map(i => i.id);

            if (type === 'part') {
                // 1. Décalage temporaire en un seul appel (Optimisé)
                await tx.part.updateMany({
                    where: { part_id: { in: itemIds } },
                    data: { part_number: { increment: TEMP_OFFSET } }
                });
                // 2. Assignation finale (Nécéssite un loop car valeurs différentes)
                for (const item of items) {
                    await tx.part.update({
                        where: { part_id: item.id },
                        data: { part_number: item.number }
                    });
                }
            } else if (type === 'chapter') {
                await tx.chapter.updateMany({
                    where: { chapter_id: { in: itemIds } },
                    data: { chapter_number: { increment: TEMP_OFFSET } }
                });
                for (const item of items) {
                    await tx.chapter.update({
                        where: { chapter_id: item.id },
                        data: { chapter_number: item.number }
                    });
                }
            } else if (type === 'paragraph') {
                await tx.paragraph.updateMany({
                    where: { para_id: { in: itemIds } },
                    data: { para_number: { increment: TEMP_OFFSET } }
                });
                for (const item of items) {
                    await tx.paragraph.update({
                        where: { para_id: item.id },
                        data: { para_number: item.number }
                    });
                }
            } else if (type === 'notion') {
                await tx.notion.updateMany({
                    where: { notion_id: { in: itemIds } },
                    data: { notion_number: { increment: TEMP_OFFSET } }
                });
                for (const item of items) {
                    await tx.notion.update({
                        where: { notion_id: item.id },
                        data: { notion_number: item.number }
                    });
                }
            }
        }, {
            timeout: 15000 // Augmenter le timeout à 15s (défaut 5s) pour éviter les erreurs transactionnelles
        });

        // 📡 Broadcast temps réel
        await realtimeService.broadcastStructureChange(
            pr_name,
            'STRUCTURE_CHANGED',
            {
                type: type,
                action: 'reordered',
                count: items.length
            }
        );

        // 🗑️ Invalider le cache
        await cacheService.invalidateProjectStructure(pr_name);

        return successResponse("Réordonnancement réussi");

    } catch (error) {
        console.error("❌ Erreur critique lors du réordonnancement bulk:", error);
        return serverErrorResponse(
            error instanceof Error ? error.message : undefined
        );
    }
}
