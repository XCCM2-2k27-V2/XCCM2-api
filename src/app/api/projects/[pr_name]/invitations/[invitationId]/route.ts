/**
 * @openapi
 * /api/projects/{pr_name}/invitations/{invitationId}:
 *   patch:
 *     tags:
 *       - Invitations
 *     summary: Changer le rôle d'un invité
 *     description: Réservé au propriétaire du projet. Le nouveau rôle s'applique immédiatement (API et édition temps réel).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: invitationId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [role]
 *             properties:
 *               role: { type: string, enum: [EDITOR, COMMENTATOR, VIEWER] }
 *     responses:
 *       200: { description: Rôle mis à jour }
 *       401: { description: Non authentifié }
 *       404: { description: Projet ou invitation introuvable }
 *       422: { description: Rôle invalide }
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import {
    successResponse,
    errorResponse,
    validationErrorResponse,
    serverErrorResponse,
} from "@/utils/api-response";
import { notifySynapseAccessRevoked } from "@/lib/synapse-notify";

const updateRoleSchema = z.object({
    role: z.enum(["EDITOR", "COMMENTATOR", "VIEWER"]),
});

export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ pr_name: string; invitationId: string }> }
) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Non authentifié", undefined, 401);

        const { pr_name: encodedName, invitationId } = await params;
        const pr_name = decodeURIComponent(encodedName);

        const parsed = updateRoleSchema.safeParse(await request.json().catch(() => ({})));
        if (!parsed.success) {
            return validationErrorResponse({ role: ["Rôle invalide (EDITOR, COMMENTATOR ou VIEWER)"] }, "Rôle invalide");
        }

        if (!/^[a-f\d]{24}$/i.test(invitationId)) {
            return validationErrorResponse({ invitationId: ["Identifiant invalide"] }, "Identifiant d'invitation invalide");
        }

        const project = await prisma.project.findUnique({
            where: { pr_name_owner_id: { pr_name, owner_id: userId } },
            select: { pr_id: true },
        });
        if (!project) {
            return errorResponse("Projet non trouvé ou vous n'êtes pas autorisé à y accéder", undefined, 404);
        }

        const invitation = await prisma.invitation.findFirst({
            where: { id: invitationId, pr_id: project.pr_id },
            select: { id: true, guest_id: true, role: true, invitation_state: true },
        });
        if (!invitation) return errorResponse("Invitation introuvable", undefined, 404);

        const updated = await prisma.invitation.update({
            where: { id: invitation.id },
            data: { role: parsed.data.role },
            select: { id: true, role: true, invitation_state: true },
        });

        // Les connexions temps réel ouvertes gardent l'ancien rôle : on les ferme pour que
        // la personne se reconnecte avec ses nouveaux droits (un éditeur rétrogradé ne peut plus écrire).
        if (invitation.role !== updated.role && invitation.invitation_state === "Accepted") {
            await notifySynapseAccessRevoked(invitation.guest_id);
        }

        return successResponse("Rôle mis à jour", { invitation: updated });
    } catch (error) {
        console.error("[invitations PATCH role]", error);
        return serverErrorResponse("Erreur lors du changement de rôle");
    }
}
