/**
 * @openapi
 * /api/projects/{pr_name}/revisions/{rev_id}:
 *   get:
 *     tags:
 *       - Projects
 *     summary: Détail d'une révision
 *     description: Retourne le snapshot complet d'une révision. Accessible au propriétaire et aux collaborateurs acceptés.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: rev_id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Révision récupérée
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     revision:
 *                       $ref: '#/components/schemas/Revision'
 *       401:
 *         description: Non authentifié
 *       404:
 *         description: Projet ou révision non trouvé
 *   delete:
 *     tags:
 *       - Projects
 *     summary: Supprimer une révision
 *     description: Seul le propriétaire du projet peut supprimer une révision.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: rev_id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Révision supprimée
 *       401:
 *         description: Non authentifié
 *       404:
 *         description: Révision non trouvée
 */
/**
 * @fileoverview Routes pour une révision spécifique d'un projet
 * - GET    : Détail complet d'une révision (snapshot inclus)
 * - DELETE : Supprime une révision
 */

import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import {
    successResponse,
    errorResponse,
    notFoundResponse,
    serverErrorResponse,
} from "@/utils/api-response";
import { z } from "zod";

const renameSchema = z.object({
    label: z.string().trim().max(100).nullable(),
});

type RouteParams = {
    params: Promise<{ pr_name: string; rev_id: string }>;
};

/**
 * GET /api/projects/:pr_name/revisions/:rev_id
 * Retourne le détail (y compris le snapshot) d'une révision
 */
export async function GET(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { pr_name: encodedName, rev_id } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        const project = await prisma.project.findFirst({
            where: {
                pr_name,
                OR: [
                    { owner_id: userId },
                    { invitations: { some: { guest_id: userId, invitation_state: "Accepted" } } },
                ],
            },
        });
        if (!project) return notFoundResponse("Projet non trouvé");

        const revision = await prisma.projectRevision.findFirst({
            where: { id: rev_id, project_id: project.pr_id },
        });
        if (!revision) return notFoundResponse("Révision non trouvée");

        return successResponse("Révision récupérée", { revision });
    } catch (error) {
        return serverErrorResponse("Erreur", error instanceof Error ? error.message : undefined);
    }
}

/**
 * DELETE /api/projects/:pr_name/revisions/:rev_id
 * Supprime une révision (seul le propriétaire du projet peut le faire)
 */
export async function DELETE(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { pr_name: encodedName, rev_id } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        const project = await prisma.project.findFirst({
            where: { pr_name, owner_id: userId },
        });
        if (!project) return notFoundResponse("Projet non trouvé ou accès refusé");

        const revision = await prisma.projectRevision.findFirst({
            where: { id: rev_id, project_id: project.pr_id },
        });
        if (!revision) return notFoundResponse("Révision non trouvée");

        await prisma.projectRevision.delete({ where: { id: rev_id } });

        return successResponse("Révision supprimée avec succès");
    } catch (error) {
        return serverErrorResponse("Erreur lors de la suppression", error instanceof Error ? error.message : undefined);
    }
}

/**
 * PATCH /api/projects/:pr_name/revisions/:rev_id
 * Module 8 : renommer une version (propriétaire ou éditeur).
 */
export async function PATCH(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { pr_name: encodedName, rev_id } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        const parsed = renameSchema.safeParse(await request.json().catch(() => ({})));
        if (!parsed.success) return errorResponse("Données invalides", JSON.stringify(parsed.error.format()), 400);

        const project = await prisma.project.findFirst({
            where: {
                pr_name,
                OR: [
                    { owner_id: userId },
                    { invitations: { some: { guest_id: userId, invitation_state: "Accepted", role: "EDITOR" } } },
                ],
            },
        });
        if (!project) return notFoundResponse("Projet non trouvé ou accès refusé");

        const revision = await prisma.projectRevision.findFirst({
            where: { id: rev_id, project_id: project.pr_id },
        });
        if (!revision) return notFoundResponse("Révision non trouvée");

        const updated = await prisma.projectRevision.update({
            where: { id: rev_id },
            data: { label: parsed.data.label || null },
            select: { id: true, label: true, created_at: true },
        });

        return successResponse("Version renommée", { revision: updated });
    } catch (error) {
        return serverErrorResponse("Erreur lors du renommage", error instanceof Error ? error.message : undefined);
    }
}
