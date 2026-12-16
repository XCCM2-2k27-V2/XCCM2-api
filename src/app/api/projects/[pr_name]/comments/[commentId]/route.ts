import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { updateCommentSchema } from "@/utils/validation";
import {
    successResponse,
    errorResponse,
    notFoundResponse,
    validationErrorResponse,
    serverErrorResponse,
} from "@/utils/api-response";
import { ZodError } from "zod";

type CollaborationRole = "OWNER" | "EDITOR" | "COMMENTATOR" | "VIEWER";

type RouteParams = {
    params: Promise<{ pr_name: string; commentId: string }>;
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

/**
 * PATCH /api/projects/:pr_name/comments/:commentId
 * - content: auteur du commentaire ou propriétaire du projet
 * - status: tout collaborateur sauf VIEWER
 */
export async function PATCH(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Non authentifié", undefined, 401);

        const { pr_name: encodedName, commentId } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        const access = await getProjectAccess(pr_name, userId);
        if (!access) return notFoundResponse("Projet non trouvé");

        const comment = await prisma.comment.findFirst({
            where: { comment_id: commentId, pr_id: access.project.pr_id },
        });
        if (!comment) return notFoundResponse("Commentaire non trouvé");

        const payload = updateCommentSchema.parse(await request.json());
        const isOwner = access.project.owner_id === userId;
        const isAuthor = comment.author_id === userId;

        if (payload.content !== undefined || payload.mentions !== undefined) {
            if (!isOwner && !isAuthor) {
                return errorResponse("Vous ne pouvez pas modifier ce commentaire", undefined, 403);
            }
        }

        if (payload.status !== undefined && access.role === "VIEWER") {
            return errorResponse("Permissions insuffisantes pour résoudre un commentaire", undefined, 403);
        }

        const updatedComment = await prisma.comment.update({
            where: { comment_id: commentId },
            data: {
                ...(payload.content !== undefined ? { content: payload.content } : {}),
                ...(payload.status !== undefined ? { status: payload.status } : {}),
                ...(payload.mentions !== undefined ? { mentions: payload.mentions } : {}),
            },
            include: {
                author: {
                    select: {
                        user_id: true,
                        firstname: true,
                        lastname: true,
                        email: true,
                    },
                },
            },
        });

        try {
            const { realtimeService } = await import("@/services/realtime-service");
            await realtimeService.broadcastStructureChange(pr_name, "COMMENT_UPDATED", {
                comment: updatedComment,
                action: "updated",
            });
        } catch {
            // fire-and-forget
        }

        return successResponse("Commentaire mis à jour", { comment: updatedComment });
    } catch (error) {
        if (error instanceof ZodError) return validationErrorResponse(error.flatten().fieldErrors);
        return serverErrorResponse(
            "Erreur mise à jour commentaire",
            error instanceof Error ? error.message : undefined
        );
    }
}

/**
 * DELETE /api/projects/:pr_name/comments/:commentId
 * Seul l'auteur du commentaire ou le propriétaire du projet peut supprimer.
 */
export async function DELETE(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Non authentifié", undefined, 401);

        const { pr_name: encodedName, commentId } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        const access = await getProjectAccess(pr_name, userId);

        if (!access) return notFoundResponse("Projet non trouvé");
        if (access.role === "VIEWER") {
            return errorResponse("Permissions insuffisantes pour supprimer un commentaire", undefined, 403);
        }

        // Vérifier que le commentaire existe et appartient à ce projet
        const comment = await prisma.comment.findFirst({
            where: { comment_id: commentId, pr_id: access.project.pr_id },
        });

        if (!comment) return notFoundResponse("Commentaire non trouvé");

        // Seul l'auteur ou le propriétaire du projet peut supprimer
        const isAuthor  = comment.author_id === userId;
        const isOwner   = access.project.owner_id  === userId;

        if (!isAuthor && !isOwner) {
            return errorResponse("Vous ne pouvez pas supprimer ce commentaire", undefined, 403);
        }

        // MongoDB n'autorise pas la cascade sur une auto-relation :
        // on supprime d'abord les réponses du fil, puis le commentaire racine.
        await prisma.comment.deleteMany({ where: { parent_comment_id: commentId } });
        await prisma.comment.delete({ where: { comment_id: commentId } });

        // Broadcast temps réel
        try {
            const { realtimeService } = await import("@/services/realtime-service");
            await realtimeService.broadcastStructureChange(pr_name, "COMMENT_DELETED", {
                commentId,
                action: "deleted",
            });
        } catch {
            // fire-and-forget — ne pas bloquer la réponse si Ably échoue
        }

        return successResponse("Commentaire supprimé");
    } catch (error) {
        return serverErrorResponse(
            "Erreur suppression commentaire",
            error instanceof Error ? error.message : undefined
        );
    }
}
