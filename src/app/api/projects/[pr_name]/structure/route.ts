/**
 * @fileoverview Route API pour récupérer la structure complète d'un projet
 * Un seul appel, toujours lu en base : le contenu est aussi écrit par Synapse
 * pendant l'édition, et l'accès doit être revérifié à chaque lecture.
 */

import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import {
    successResponse,
    errorResponse,
    notFoundResponse,
    serverErrorResponse,
} from "@/utils/api-response";
import { linksBetweenNotions } from "@/lib/notion-links";

type RouteParams = {
    params: Promise<{ pr_name: string }>;
};


/**
 * @openapi
 * /api/projects/{pr_name}/structure:
 *   get:
 *     tags:
 *       - Projects
 *     summary: Récupérer la structure complète du projet
 *     description: "Retourne l'arborescence complète (Parties > Chapitres > Paragraphes > Notions) en un seul appel, ainsi que les mentions entre notions (data.links = [{ source_id, target_id, broken }], broken = notion cible supprimée)."
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *     responses:
 *       200:
 *         description: Structure récupérée avec succès
 */
export async function GET(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");

        if (!userId) {
            return errorResponse("Utilisateur non authentifié", undefined, 401);
        }

        const { pr_name: encodedName } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        // 1. Vérifier que le projet existe et appartient à l'utilisateur
        const projects = await prisma.project.findMany({
            where: {
                pr_name,
                OR: [
                    { owner_id: userId },
                    {
                        invitations: {
                            some: {
                                guest_id: userId,
                                invitation_state: "Accepted"
                            }
                        }
                    }
                ]
            }
        });

        // 🚨 Priorité au projet possédé par l'utilisateur s'il y a plusieurs matches
        const project = projects.find(p => p.owner_id === userId) || projects[0];

        if (!project) {
            return notFoundResponse("Projet non trouvé ou accès refusé");
        }

        // 2. Récupérer TOUTE la structure en 1 seul appel (Prisma magic ✨)
        const parts = await prisma.part.findMany({
            where: {
                parent_pr: project.pr_id,
            },
            orderBy: { part_number: 'asc' },
            include: {
                chapters: {
                    orderBy: { chapter_number: 'asc' },
                    include: {
                        paragraphs: {
                            orderBy: { para_number: 'asc' },
                            include: {
                                notions: {
                                    orderBy: { notion_number: 'asc' }
                                }
                            }
                        }
                    }
                }
            }
        });

        // Graphe de connaissances : mentions entre notions, lues dans le contenu chargé
        const notions = parts.flatMap(p => p.chapters.flatMap(c => c.paragraphs.flatMap(para => para.notions)));
        const links = linksBetweenNotions(notions);

        const result = {
            project: {
                pr_id: project.pr_id,
                pr_name: project.pr_name,
                description: project.description,
                category: project.category,
                level: project.level,
                is_published: project.is_published,
            },
            structure: parts,
            links,
            count: {
                parts: parts.length,
                chapters: parts.reduce((sum, p) => sum + p.chapters.length, 0),
                paragraphs: parts.reduce((sum, p) =>
                    sum + p.chapters.reduce((s, c) => s + c.paragraphs.length, 0), 0),
                notions: parts.reduce((sum, p) =>
                    sum + p.chapters.reduce((s, c) =>
                        s + c.paragraphs.reduce((ss, para) => ss + para.notions.length, 0), 0), 0),
            }
        };

        return successResponse("Structure récupérée avec succès", result);

    } catch (error) {
        console.error("Erreur lors de la récupération de la structure:", error);
        return serverErrorResponse(
            "Une erreur est survenue lors de la récupération de la structure",
            error instanceof Error ? error.message : undefined
        );
    }
}
