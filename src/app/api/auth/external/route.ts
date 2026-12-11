import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { generateToken, toPublicUser } from "@/lib/auth";
import { successResponse, unauthorizedResponse, validationErrorResponse, serverErrorResponse } from "@/utils/api-response";
import {
    accessToRole,
    embedViewForRole,
    ensureOwnedProject,
    findOrCreateLmsUser,
    grantProjectAccess,
} from "@/lib/lms-access";

/**
 * POST /api/auth/external
 *
 * Permet à un plugin externe (Moodle PHP, Moodle Client Node.js, LTI…)
 * d'obtenir un JWT XCCM2 pour un utilisateur identifié côté plugin.
 *
 * Le plugin s'authentifie lui-même via un secret partagé (PLUGIN_API_SECRET).
 * Si l'utilisateur n'existe pas encore en base, il est créé automatiquement
 * avec un mot de passe null (connexion uniquement via plugin).
 *
 * Body JSON attendu :
 * {
 *   api_secret    : string  — secret partagé configuré dans les deux systèmes
 *   email         : string  — email de l'utilisateur côté LMS
 *   firstname     : string  — prénom
 *   lastname      : string  — nom
 *   source        : string  — identifiant de la plateforme ("moodle" | "moodle_client" | ...)
 *   external_id?  : string  — ID opaque de l'utilisateur dans la plateforme source
 * }
 *
 * Réponse 200 :
 * { success: true, data: { token: string, user: PublicUser } }
 */
export async function POST(req: NextRequest) {
    try {
        const body = await req.json();
        const { api_secret, email, firstname, lastname, source, external_id } = body;

        // ── 1. Validation des champs obligatoires ──────────────────────────────
        if (!api_secret || !email || !firstname || !lastname || !source) {
            return validationErrorResponse(
                Object.fromEntries(
                    Object.entries({ api_secret, email, firstname, lastname, source })
                        .filter(([, value]) => !value)
                        .map(([field]) => [field, ["Requis"]])
                ),
                "Champs requis manquants : api_secret, email, firstname, lastname, source"
            );
        }

        // ── 2. Vérification du secret partagé ──────────────────────────────────
        const expectedSecret = process.env.PLUGIN_API_SECRET;
        if (!expectedSecret) {
            console.error("[/api/auth/external] PLUGIN_API_SECRET non configuré");
            return serverErrorResponse("Configuration serveur incomplète");
        }
        if (api_secret !== expectedSecret) {
            return unauthorizedResponse("Secret invalide");
        }

        // ── 3. Trouver ou créer l'utilisateur ──────────────────────────────────
        const user = await findOrCreateLmsUser({ email, firstname, lastname, source });

        // ── 4. Génération du JWT XCCM2 ─────────────────────────────────────────
        const publicUser = toPublicUser(user);
        const token = await generateToken(publicUser);

        // ── 5. (Module 9) Accès au projet de l'activité ────────────────────────
        // project = { name, owner_email, access: "editor" | "commentator" | "viewer" }
        // - l'utilisateur dont l'email = owner_email est propriétaire (projet créé si besoin) ;
        // - les autres reçoivent une invitation acceptée avec le rôle demandé.
        const projectRequest = body.project as
            | { name?: string; owner_email?: string; access?: string }
            | undefined;
        if (projectRequest?.name) {
            const projectName = String(projectRequest.name).trim();
            const ownerEmail = String(projectRequest.owner_email || email).trim().toLowerCase();
            const owner = ownerEmail === String(email).trim().toLowerCase()
                ? user
                : await findOrCreateLmsUser({ email: ownerEmail, source });
            const project = await ensureOwnedProject(projectName, owner.user_id);
            const role = await grantProjectAccess(project, user.user_id, accessToRole(projectRequest.access));

            return successResponse("Authentification réussie", {
                token,
                user: publicUser,
                project: { name: project.pr_name, role, view: embedViewForRole(role) },
            });
        }

        return successResponse("Authentification réussie", { token, user: publicUser });
    } catch (err: any) {
        console.error("[/api/auth/external] Erreur :", err);
        return serverErrorResponse(err.message || "Erreur interne");
    }
}
