import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { commentFiltersSchema, createCommentSchema } from "@/utils/validation";
import {
    successResponse,
    errorResponse,
    notFoundResponse,
    validationErrorResponse,
    serverErrorResponse,
} from "@/utils/api-response";
import { ZodError } from "zod";

type CollaborationRole = "OWNER" | "EDITOR" | "COMMENTATOR" | "VIEWER";

/**
 * Type pour les paramètres de route
 */
type RouteParams = {
    params: Promise<{ pr_name: string }>;
};

async function getProjectAccess(pr_name: string, userId: string) {
    const project = await prisma.project.findFirst({
        where: {
            pr_name,
            OR: [
                { owner_id: userId },
                {
                    invitations: {
                        some: {
                            guest_id: userId,
                            invitation_state: "Accepted",
                        },
                    },
                },
            ],
        },
        include: {
            invitations: {
                where: {
                    guest_id: userId,
                    invitation_state: "Accepted",
                },
                select: {
                    role: true,
                },
                take: 1,
            },
        },
    });

    if (!project) {
        return null;
    }

    const role: CollaborationRole = project.owner_id === userId
        ? "OWNER"
        : (project.invitations[0]?.role ?? "VIEWER");

    return { project, role };
}

async function granuleBelongsToProject(
    projectId: string,
    granuleType: "part" | "chapter" | "paragraph" | "notion",
    granuleId: string
) {
    switch (granuleType) {
        case "part":
            return !!(await prisma.part.findFirst({
                where: {
                    part_id: granuleId,
                    parent_pr: projectId,
                },
                select: { part_id: true },
            }));
        case "chapter":
            return !!(await prisma.chapter.findFirst({
                where: {
                    chapter_id: granuleId,
                    part: { parent_pr: projectId },
                },
                select: { chapter_id: true },
            }));
        case "paragraph":
            return !!(await prisma.paragraph.findFirst({
                where: {
                    para_id: granuleId,
                    chapter: { part: { parent_pr: projectId } },
                },
                select: { para_id: true },
            }));
        case "notion":
            return !!(await prisma.notion.findFirst({
                where: {
                    notion_id: granuleId,
                    paragraph: { chapter: { part: { parent_pr: projectId } } },
                },
                select: { notion_id: true },
            }));
        default:
            return false;
    }
}

/**
 * @openapi
 * /api/projects/{pr_name}/comments:
 *   get:
 *     tags:
 *       - Projects
 *     summary: Lister les commentaires d'un projet
 *     description: Récupère tous les commentaires (discussions) laissés sur le projet.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Liste des commentaires récupérée
 *   post:
 *     tags:
 *       - Projects
 *     summary: Ajouter un commentaire
 *     description: Poste un nouveau message dans la discussion du projet.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [content]
 *             properties:
 *               content: { type: string }
 *     responses:
 *       201:
 *         description: Commentaire créé
 */
export async function GET(
    request: NextRequest,
    context: RouteParams
) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Non authentifié", undefined, 401);

        const { pr_name: encodedName } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        const access = await getProjectAccess(pr_name, userId);
        const query = request.nextUrl.searchParams;
        const filters = commentFiltersSchema.parse({
            status: query.get("status") ?? "all",
            granule_type: query.get("granule_type") ?? undefined,
            granule_id: query.get("granule_id") ?? undefined,
        });

        if (!access) return notFoundResponse("Projet non trouvé");

        const whereClause: Record<string, unknown> = {
            pr_id: access.project.pr_id,
        };
        if (filters.status === "open") whereClause.status = "OPEN";
        if (filters.status === "resolved") whereClause.status = "RESOLVED";
        if (filters.granule_type && filters.granule_id) {
            whereClause.granule_type = filters.granule_type;
            whereClause.granule_id = filters.granule_id;
        }

        const comments = await prisma.comment.findMany({
            where: whereClause,
            include: {
                author: {
                    select: {
                        user_id: true,
                        firstname: true,
                        lastname: true,
                        email: true
                    }
                }
            },
            orderBy: { created_at: "asc" }
        });

        type ThreadedComment = (typeof comments)[number] & { replies: ThreadedComment[] };
        const commentsById = new Map<string, ThreadedComment>(
            comments.map((comment) => [comment.comment_id, { ...comment, replies: [] }])
        );
        const rootComments: ThreadedComment[] = [];
        for (const comment of commentsById.values()) {
            if (comment.parent_comment_id && commentsById.has(comment.parent_comment_id)) {
                commentsById.get(comment.parent_comment_id)!.replies.push(comment);
            } else {
                rootComments.push(comment);
            }
        }

        return successResponse("Commentaires récupérés", {
            comments: rootComments.reverse(),
            role: access.role,
        });
    } catch (error) {
        if (error instanceof ZodError) return validationErrorResponse(error.flatten().fieldErrors);
        return serverErrorResponse("Erreur recup commentaires", error instanceof Error ? error.message : undefined);
    }
}

/**
 * POST: Ajouter un commentaire à un projet
 */
export async function POST(
    request: NextRequest,
    context: RouteParams
) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Non authentifié", undefined, 401);

        const { pr_name: encodedName } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        const access = await getProjectAccess(pr_name, userId);

        if (!access) return notFoundResponse("Projet non trouvé");
        if (access.role === "VIEWER") {
            return errorResponse("Permissions insuffisantes pour commenter", undefined, 403);
        }

        const body = await request.json();
        const validatedData = createCommentSchema.parse(body);

        if (validatedData.granule_type && validatedData.granule_id) {
            const granuleExists = await granuleBelongsToProject(
                access.project.pr_id,
                validatedData.granule_type,
                validatedData.granule_id
            );
            if (!granuleExists) {
                return errorResponse("Granule non trouvé dans ce projet", undefined, 400);
            }
        }

        if (validatedData.parent_comment_id) {
            const parentComment = await prisma.comment.findFirst({
                where: {
                    comment_id: validatedData.parent_comment_id,
                    pr_id: access.project.pr_id,
                },
                select: {
                    comment_id: true,
                },
            });
            if (!parentComment) {
                return errorResponse("Commentaire parent introuvable", undefined, 400);
            }
        }

        const comment = await prisma.comment.create({
            data: {
                content: validatedData.content,
                author_id: userId,
                pr_id: access.project.pr_id,
                parent_comment_id: validatedData.parent_comment_id ?? null,
                granule_type: validatedData.granule_type ?? null,
                granule_id: validatedData.granule_id ?? null,
                anchor_text: validatedData.anchor_text ?? null,
                anchor_start: validatedData.anchor_start ?? null,
                anchor_end: validatedData.anchor_end ?? null,
                mentions: validatedData.mentions ?? [],
            },
            include: {
                author: {
                    select: {
                        user_id: true,
                        firstname: true,
                        lastname: true,
                        email: true
                    }
                }
            }
        });

        // 🔔 Module 8 : notifier les membres du projet mentionnés (@email)
        if (comment.mentions.length > 0) {
            try {
                const mentionedUsers = await prisma.user.findMany({
                    where: {
                        email: { in: comment.mentions },
                        user_id: { not: userId },
                        OR: [
                            { projects: { some: { pr_id: access.project.pr_id } } },
                            {
                                receivedInvitations: {
                                    some: { pr_id: access.project.pr_id, invitation_state: "Accepted" },
                                },
                            },
                        ],
                    },
                    select: { user_id: true },
                });
                if (mentionedUsers.length > 0) {
                    const authorName = `${comment.author.firstname} ${comment.author.lastname}`.trim();
                    await prisma.notification.createMany({
                        data: mentionedUsers.map((u) => ({
                            user_id: u.user_id,
                            type: "COMMENT_MENTION",
                            message: `${authorName} vous a mentionné dans un commentaire sur « ${pr_name} »`,
                            link: `/edit?projectName=${encodeURIComponent(pr_name)}&panel=comments`,
                        })),
                    });
                }
            } catch (error) {
                console.error("Erreur notification mentions:", error);
            }
        }

        // 📡 Broadcast temps réel
        try {
            const { realtimeService } = await import("@/services/realtime-service");
            await realtimeService.broadcastStructureChange(
                pr_name,
                "COMMENT_ADDED",
                {
                    comment,
                    action: "created"
                }
            );
        } catch (error) {
            console.error("Erreur broadcast commentaire:", error);
        }

        return successResponse("Commentaire ajouté", { comment }, 201);
    } catch (error) {
        if (error instanceof ZodError) return validationErrorResponse(error.flatten().fieldErrors);
        return serverErrorResponse("Erreur ajout commentaire", error instanceof Error ? error.message : undefined);
    }
}
