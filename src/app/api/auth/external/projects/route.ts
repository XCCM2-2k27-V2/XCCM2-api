import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { successResponse, unauthorizedResponse, validationErrorResponse, serverErrorResponse } from "@/utils/api-response";

/**
 * @openapi
 * /api/auth/external/projects:
 *   post:
 *     tags:
 *       - Auth
 *     summary: Lister les projets d'un enseignant pour un plugin LMS (module 9)
 *     description: |
 *       Utilisé par le formulaire d'activité Moodle pour proposer la liste des projets
 *       existants de l'enseignant. Authentifié par le secret partagé PLUGIN_API_SECRET.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [api_secret, email]
 *             properties:
 *               api_secret: { type: string }
 *               email: { type: string }
 *     responses:
 *       200:
 *         description: Liste des projets (nom, date de mise à jour, publié)
 *       401:
 *         description: Secret invalide
 */
export async function POST(req: NextRequest) {
    try {
        const body = await req.json().catch(() => ({}));
        const { api_secret, email } = body as { api_secret?: string; email?: string };

        if (!api_secret || !email) {
            return validationErrorResponse(
                { api_secret: api_secret ? [] : ["Requis"], email: email ? [] : ["Requis"] },
                "Champs requis manquants : api_secret, email"
            );
        }

        const expectedSecret = process.env.PLUGIN_API_SECRET;
        if (!expectedSecret) return serverErrorResponse("Configuration serveur incomplète");
        if (api_secret !== expectedSecret) return unauthorizedResponse("Secret invalide");

        const user = await prisma.user.findFirst({ where: { email: { in: [email.trim(), email.trim().toLowerCase()] } } });
        if (!user) return successResponse("Aucun projet", { projects: [] });

        const projects = await prisma.project.findMany({
            where: { owner_id: user.user_id },
            orderBy: { updated_at: "desc" },
            select: { pr_name: true, updated_at: true, is_published: true },
            take: 200,
        });

        return successResponse("Projets récupérés", {
            projects: projects.map((p) => ({ name: p.pr_name, updated_at: p.updated_at, published: p.is_published })),
        });
    } catch (err) {
        return serverErrorResponse(err instanceof Error ? err.message : "Erreur interne");
    }
}
