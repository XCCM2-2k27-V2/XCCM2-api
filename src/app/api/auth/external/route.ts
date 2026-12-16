import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { generateToken, toPublicUser } from "@/lib/auth";
import { errorResponse, notFoundResponse, successResponse, unauthorizedResponse, validationErrorResponse, serverErrorResponse } from "@/utils/api-response";
import {
    LmsAccountError,
    accessToRole,
    createResourceLink,
    embedViewForRole,
    ensureOwnedProject,
    grantProjectAccess,
    resolveLmsUser,
} from "@/lib/lms-access";
import { authenticatePlugin, isPluginConfigured, lmsAccountErrorResponse } from "@/lib/plugin-auth";

/**
 * POST /api/auth/external
 *
 * Permet à un plugin externe (Moodle PHP, Moodle Client Node.js, LTI…)
 * d'obtenir un JWT XCCM2 pour un utilisateur identifié côté plugin.
 *
 * Le plugin s'authentifie lui-même par un secret : un secret par site Moodle
 * (PLUGIN_SITE_SECRETS, le site est déduit du secret) ou un secret commun (PLUGIN_API_SECRET).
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
 *   external_id   : string  — identifiant de l'utilisateur dans la plateforme (obligatoire)
 *   platform?     : string  — adresse du site (ex. https://moodle.ecole.fr) ; avec external_id,
 *                             forme l'identité LMS (le compte n'est jamais retrouvé par le seul e-mail)
 *   project?      : { name, activity_id, mode, access, is_teacher } — voir plus bas
 * }
 *
 * Refus : 403 pour un compte administrateur XCCM2 ; 409 (code LMS_LINK_REQUIRED, data.link_url)
 * pour un compte XCCM2 existant que son titulaire doit d'abord lier à la plateforme.
 *
 * Réponse 200 :
 * { success: true, data: { token: string, user: PublicUser } }
 */
export async function POST(req: NextRequest) {
    try {
        const body = await req.json().catch(() => ({}));
        const { api_secret, email, firstname, lastname, source, external_id, platform } = body;

        // ── 1. Validation des champs obligatoires ──────────────────────────────
        if (!api_secret || !email || !firstname || !lastname || !source || !external_id) {
            return validationErrorResponse(
                Object.fromEntries(
                    Object.entries({ api_secret, email, firstname, lastname, source, external_id })
                        .filter(([, value]) => !value)
                        .map(([field]) => [field, ["Requis"]])
                ),
                "Champs requis manquants : api_secret, email, firstname, lastname, source, external_id"
            );
        }

        // ── 2. Vérification du secret partagé (temps constant) ─────────────────
        if (!isPluginConfigured()) {
            console.error("[/api/auth/external] ni PLUGIN_SITE_SECRETS ni PLUGIN_API_SECRET configuré");
            return serverErrorResponse("Configuration serveur incomplète");
        }
        const plugin = authenticatePlugin(api_secret, platform, source);
        if (!plugin) {
            return unauthorizedResponse("Secret invalide");
        }

        // ── 3. Compte XCCM2 lié à l'identité Moodle (site + id), pas au seul e-mail ──
        const identity = { issuer: plugin.issuer, subject: String(external_id), email: String(email) };
        let user;
        try {
            user = await resolveLmsUser({ ...identity, firstname, lastname, source });
        } catch (err) {
            if (err instanceof LmsAccountError) return lmsAccountErrorResponse(err, identity);
            throw err;
        }

        // ── 4. Génération du JWT XCCM2 ─────────────────────────────────────────
        const publicUser = toPublicUser(user);
        const token = await generateToken(publicUser);

        // ── 5. (Module 9) Projet de l'activité ─────────────────────────────────
        // project = { name, activity_id, mode: "collaborative" | "individual",
        //             access: "editor" | "commentator" | "viewer", is_teacher }
        // Le lien activité → projet est enregistré côté XCCM2 au premier lancement :
        // le nom envoyé ensuite par le plugin n'est plus jamais utilisé pour choisir le projet.
        const projectRequest = body.project as
            | { name?: string; activity_id?: string | number; mode?: string; access?: string; is_teacher?: boolean }
            | undefined;
        if (projectRequest?.name) {
            if (projectRequest.activity_id === undefined || projectRequest.activity_id === null || projectRequest.activity_id === "") {
                return validationErrorResponse(
                    { "project.activity_id": ["Requis"] },
                    "Identifiant de l'activité manquant : mettez à jour le plugin Moodle XCCM2."
                );
            }
            const individual = projectRequest.mode === "individual";
            const isTeacher = projectRequest.is_teacher === true;
            const resourceLinkId = individual
                ? `${projectRequest.activity_id}:user:${external_id}`
                : String(projectRequest.activity_id);

            let link = await prisma.ltiResourceLink.findUnique({
                where: { platform_iss_resource_link_id: { platform_iss: identity.issuer, resource_link_id: resourceLinkId } },
            });
            if (!link) {
                if (!individual && !isTeacher) {
                    return errorResponse(
                        "Cette activité n'a pas encore été initialisée : l'enseignant doit l'ouvrir une première fois.",
                        undefined,
                        409
                    );
                }
                // Premier lancement : le projet appartient à celui qui l'ouvre
                // (l'enseignant en mode collaboratif, chaque étudiant en mode individuel).
                const projectName = String(projectRequest.name).trim().slice(0, 100);
                const owned = await ensureOwnedProject(projectName, user.user_id);
                link = await createResourceLink({
                    platform_iss: identity.issuer,
                    resource_link_id: resourceLinkId,
                    title: projectName,
                    project_id: owned.pr_id,
                    owner_id: user.user_id,
                });
            }

            const project = await prisma.project.findUnique({ where: { pr_id: link.project_id } });
            if (!project) return notFoundResponse("Le projet XCCM2 lié à cette activité a été supprimé.");

            const requested = individual || isTeacher ? "EDITOR" : accessToRole(projectRequest.access);
            const role = await grantProjectAccess(project, user.user_id, requested);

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
