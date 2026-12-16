/**
 * @fileoverview Routes pour la gestion du Versioning des projets (module 8)
 * - GET   : Liste des versions d'un projet + politique de conservation
 * - POST  : Crée une version nommée (propriétaire ou éditeur)
 * - PATCH : Modifie la politique de conservation (propriétaire uniquement)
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
import {
    DEFAULT_MAX_REVISIONS,
    MAX_REVISIONS_LIMIT,
    applyRetentionPolicy,
    createProjectRevision,
    retentionCutoff,
} from "@/lib/project-snapshot";

type RouteParams = {
    params: Promise<{ pr_name: string }>;
};

const postSchema = z.object({
    label: z.string().trim().max(100).optional(),
});

const settingsSchema = z.object({
    max_revisions: z.number().int().min(1).max(MAX_REVISIONS_LIMIT).nullable().optional(),
    revision_retention_days: z.number().int().min(1).max(3650).nullable().optional(),
});

/** Projet accessible + rôle de l'utilisateur (OWNER | EDITOR | COMMENTATOR | VIEWER). */
async function getProjectWithRole(pr_name: string, userId: string) {
    const projects = await prisma.project.findMany({
        where: {
            pr_name,
            OR: [
                { owner_id: userId },
                { invitations: { some: { guest_id: userId, invitation_state: "Accepted" } } },
            ],
        },
        include: {
            invitations: {
                where: { guest_id: userId, invitation_state: "Accepted" },
                select: { role: true },
                take: 1,
            },
        },
    });
    const project = projects.find((p) => p.owner_id === userId) || projects[0];
    if (!project) return null;
    const role = project.owner_id === userId ? "OWNER" : project.invitations[0]?.role ?? "VIEWER";
    return { project, role };
}

/**
 * @openapi
 * /api/projects/{pr_name}/revisions:
 *   get:
 *     tags:
 *       - Projects
 *     summary: Lister les versions (snapshots) du projet
 *     description: Récupère les versions sauvegardées et la politique de conservation du projet.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Liste des versions récupérée
 *   post:
 *     tags:
 *       - Projects
 *     summary: Créer une version nommée
 *     description: Sauvegarde l'état actuel du projet. Réservé au propriétaire et aux éditeurs.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               label: { type: string, description: "Nom de la version" }
 *     responses:
 *       201:
 *         description: Version sauvegardée
 *   patch:
 *     tags:
 *       - Projects
 *     summary: Modifier la politique de conservation des versions
 *     description: Nombre maximal de versions et durée de conservation en jours (propriétaire uniquement).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               max_revisions: { type: integer, nullable: true }
 *               revision_retention_days: { type: integer, nullable: true }
 *     responses:
 *       200:
 *         description: Politique mise à jour
 */
export async function GET(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { pr_name: encodedName } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        const access = await getProjectWithRole(pr_name, userId);
        if (!access) return notFoundResponse("Projet non trouvé");
        const { project, role } = access;

        // Lecture seule : aucune purge ici (un simple lecteur ne doit rien supprimer).
        // Les versions expirées sont masquées ; elles sont supprimées à la prochaine écriture.
        const expiry = project.revision_retention_days && project.revision_retention_days > 0
            ? { created_at: { gte: retentionCutoff(project.revision_retention_days) } }
            : {};

        const revisions = await prisma.projectRevision.findMany({
            where: { project_id: project.pr_id, ...expiry },
            orderBy: { created_at: "desc" },
            select: {
                id: true,
                label: true,
                created_at: true,
                creator: {
                    select: { firstname: true, lastname: true },
                },
            },
        });

        return successResponse("Révisions récupérées avec succès", {
            revisions,
            count: revisions.length,
            max: project.max_revisions ?? DEFAULT_MAX_REVISIONS,
            retention_days: project.revision_retention_days ?? null,
            role,
        });
    } catch (error) {
        return serverErrorResponse("Erreur lors de la récupération des révisions", error instanceof Error ? error.message : undefined);
    }
}

export async function POST(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { pr_name: encodedName } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        const body = await request.json().catch(() => ({}));
        const parsed = postSchema.safeParse(body);
        if (!parsed.success) return errorResponse("Données invalides", JSON.stringify(parsed.error.format()), 400);

        const access = await getProjectWithRole(pr_name, userId);
        if (!access) return notFoundResponse("Projet non trouvé");
        if (access.role !== "OWNER" && access.role !== "EDITOR") {
            return errorResponse("Seuls le propriétaire et les éditeurs peuvent créer une version", undefined, 403);
        }

        const revision = await createProjectRevision(access.project, userId, parsed.data.label);

        return successResponse("Révision sauvegardée avec succès", {
            revision: { id: revision.id, label: revision.label, created_at: revision.created_at },
        }, 201);
    } catch (error) {
        return serverErrorResponse("Erreur lors de la sauvegarde de la révision", error instanceof Error ? error.message : undefined);
    }
}

export async function PATCH(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { pr_name: encodedName } = await context.params;
        const pr_name = decodeURIComponent(encodedName);

        const body = await request.json().catch(() => ({}));
        const parsed = settingsSchema.safeParse(body);
        if (!parsed.success) return errorResponse("Données invalides", JSON.stringify(parsed.error.format()), 400);

        const project = await prisma.project.findFirst({ where: { pr_name, owner_id: userId } });
        if (!project) return notFoundResponse("Projet non trouvé ou accès refusé");

        const updated = await prisma.project.update({
            where: { pr_id: project.pr_id },
            data: {
                ...(parsed.data.max_revisions !== undefined ? { max_revisions: parsed.data.max_revisions } : {}),
                ...(parsed.data.revision_retention_days !== undefined
                    ? { revision_retention_days: parsed.data.revision_retention_days }
                    : {}),
            },
        });

        await applyRetentionPolicy(updated);

        return successResponse("Politique de conservation mise à jour", {
            max: updated.max_revisions ?? DEFAULT_MAX_REVISIONS,
            retention_days: updated.revision_retention_days ?? null,
        });
    } catch (error) {
        return serverErrorResponse("Erreur lors de la mise à jour", error instanceof Error ? error.message : undefined);
    }
}
