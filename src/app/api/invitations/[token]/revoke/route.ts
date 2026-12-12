/**
 * @openapi
 * /api/invitations/{token}/revoke:
 *   delete:
 *     tags:
 *       - Invitations
 *     summary: Révoquer une invitation
 *     description: Annule ou supprime une invitation (host seulement).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Invitation révoquée
 *       403:
 *         description: Non autorisé (pas le host)
 */

import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { cacheService } from "@/services/cache-service";
import {
    successResponse,
    errorResponse,
    serverErrorResponse,
} from "@/utils/api-response";

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ token: string }> }
) {
    try {
        // Récupérer l'userId depuis le header (injecté par le middleware)
        const userId = request.headers.get("x-user-id");
        if (!userId) {
            return errorResponse("Non authentifié", undefined, 401);
        }

        const { token: invitationToken } = await params;

        // Récupérer l'invitation
        const invitation = await prisma.invitation.findUnique({
            where: { invitation_token: invitationToken },
            include: { project: true },
        });

        if (!invitation) {
            return errorResponse("Invitation non trouvée", undefined, 404);
        }

        // Vérifier que c'est le créateur du projet qui essaie de révoquer
        if (invitation.host_id !== userId) {
            return errorResponse(
                "Vous n'êtes pas autorisé à révoquer cette invitation",
                undefined,
                403
            );
        }

        // Note: On autorise désormais la révocation même si acceptée (pour supprimer un collaborateur)
        if (invitation.invitation_state === "Rejected") {
            return errorResponse(
                "Cette invitation a déjà été déclinée",
                undefined,
                400
            );
        }

        // Supprimer l'invitation
        await prisma.invitation.delete({
            where: { id: invitation.id },
        });
        await cacheService.del(`projects:user:${invitation.guest_id}`);

        // Les listes de projets de l'hôte et de l'invité ont changé : on vide leur cache
        await Promise.all([
            cacheService.del(`projects:user:${invitation.host_id}`),
            cacheService.del(`projects:user:${invitation.guest_id}`),
        ]);

        return successResponse(
            "Invitation révoquée avec succès",
            {
                invitation_id: invitation.id,
                project_name: invitation.project.pr_name,
            },
            200
        );
    } catch (error) {
        console.error("Erreur lors de la révocation de l'invitation:", error);
        return serverErrorResponse(
            "Erreur lors de la révocation de l'invitation"
        );
    }
}
