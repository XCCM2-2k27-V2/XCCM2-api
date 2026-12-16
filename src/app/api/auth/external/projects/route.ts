import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { successResponse, unauthorizedResponse, validationErrorResponse, serverErrorResponse } from "@/utils/api-response";
import { authenticatePlugin, isPluginConfigured } from "@/lib/plugin-auth";

/**
 * @openapi
 * /api/auth/external/projects:
 *   post:
 *     tags:
 *       - Auth
 *     summary: Lister les projets d'un enseignant pour un plugin LMS (module 9)
 *     description: |
 *       Utilisé par le formulaire d'activité Moodle pour proposer la liste des projets
 *       existants de l'enseignant. Authentifié par le secret du site (PLUGIN_SITE_SECRETS ou PLUGIN_API_SECRET).
 *       Seule une identité Moodle (site + id) déjà liée à un compte XCCM2 obtient une liste.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [api_secret, external_id]
 *             properties:
 *               api_secret: { type: string }
 *               external_id: { type: string, description: "Identifiant de l'utilisateur Moodle" }
 *               platform: { type: string, description: "Adresse du site Moodle" }
 *     responses:
 *       200:
 *         description: Liste des projets (nom, date de mise à jour, publié)
 *       401:
 *         description: Secret invalide
 */
export async function POST(req: NextRequest) {
    try {
        const body = await req.json().catch(() => ({}));
        const { api_secret, external_id, platform, source } = body as {
            api_secret?: string;
            external_id?: string | number;
            platform?: string;
            source?: string;
        };

        if (!api_secret || external_id === undefined || external_id === null || external_id === "") {
            return validationErrorResponse(
                { api_secret: api_secret ? [] : ["Requis"], external_id: external_id ? [] : ["Requis"] },
                "Champs requis manquants : api_secret, external_id"
            );
        }

        if (!isPluginConfigured()) return serverErrorResponse("Configuration serveur incomplète");
        const plugin = authenticatePlugin(api_secret, platform, source);
        if (!plugin) return unauthorizedResponse("Secret invalide");

        // Seule une identité Moodle déjà liée à un compte XCCM2 voit ses projets
        // (jamais d'après le seul e-mail, qui ne prouve rien).
        const identity = await prisma.lmsIdentity.findUnique({
            where: { issuer_subject: { issuer: plugin.issuer, subject: String(external_id) } },
        });
        if (!identity) return successResponse("Aucun projet", { projects: [] });

        const projects = await prisma.project.findMany({
            where: { owner_id: identity.user_id },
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
