import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { generateToken, toPublicUser } from "@/lib/auth";
import {
    LTI_CLAIM,
    consumeNonce,
    getLtiConfig,
    isInstructor,
    ltiErrorPage,
    readLaunchState,
    verifyIdToken,
} from "@/lib/lti";
import {
    accessToRole,
    embedViewForRole,
    ensureOwnedProject,
    LmsAccountError,
    createLinkRequest,
    resolveLmsUser,
    grantProjectAccess,
    type LmsProjectRole,
} from "@/lib/lms-access";
import { FRONT_PAGES, frontUrl, withQuery } from "@/lib/routes";

/**
 * @openapi
 * /api/lti/launch:
 *   post:
 *     tags:
 *       - LTI
 *     summary: Lancement LTI 1.3 (LtiResourceLinkRequest) — module 9
 *     description: |
 *       Reçoit l'id_token signé de la plateforme, vérifie signature / nonce / déploiement,
 *       associe l'utilisateur et le projet, puis redirige vers l'éditeur (enseignant)
 *       ou le lecteur intégré (étudiant).
 *     responses:
 *       303:
 *         description: Redirection vers /embed/editor ou /embed/reader
 *       400:
 *         description: Lancement invalide
 */
export async function POST(request: NextRequest) {
    const config = getLtiConfig();
    if (!config) return ltiErrorPage("LTI n'est pas configuré sur ce serveur XCCM2.", 500);

    let form: FormData;
    try {
        form = await request.formData();
    } catch {
        return ltiErrorPage("Requête de lancement LTI invalide.");
    }
    const idToken = form.get("id_token");
    const state = form.get("state");
    if (typeof idToken !== "string" || typeof state !== "string") {
        return ltiErrorPage("id_token ou state manquant dans le lancement LTI.");
    }

    // ── 1. Sécurité : state signé, signature de la plateforme, nonce à usage unique ──
    let payload;
    try {
        const { nonce } = await readLaunchState(state);
        payload = await verifyIdToken(idToken, config);
        if (payload.nonce !== nonce) return ltiErrorPage("Nonce LTI invalide.", 401);
        if (!consumeNonce(nonce)) return ltiErrorPage("Ce lancement a déjà été utilisé. Rechargez la page.", 401);
    } catch (err) {
        console.error("[LTI] Vérification échouée:", err);
        return ltiErrorPage("Signature LTI invalide ou expirée. Rechargez l'activité depuis la plateforme.", 401);
    }

    const claims = payload as Record<string, any>;
    if (claims[LTI_CLAIM.version] !== "1.3.0") return ltiErrorPage("Version LTI non supportée (1.3.0 attendue).");
    if (claims[LTI_CLAIM.messageType] !== "LtiResourceLinkRequest") {
        return ltiErrorPage("Type de message LTI non supporté (LtiResourceLinkRequest attendu).");
    }
    const deploymentId = claims[LTI_CLAIM.deploymentId] as string | undefined;
    if (config.deploymentIds.length > 0 && (!deploymentId || !config.deploymentIds.includes(deploymentId))) {
        return ltiErrorPage("Déploiement LTI non autorisé.", 403);
    }

    // ── 2. Utilisateur ──
    const email = claims.email as string | undefined;
    if (!email) {
        return ltiErrorPage(
            "La plateforme n'a pas transmis l'adresse e-mail. Dans la configuration de l'outil, activez « Partager l'adresse e-mail du lanceur avec l'outil »."
        );
    }
    // Identité liée par iss + sub, jamais par le seul e-mail
    let user;
    try {
        user = await resolveLmsUser({
            issuer: config.issuer,
            subject: String(claims.sub ?? ""),
            email,
            firstname: claims.given_name,
            lastname: claims.family_name,
            source: "lti",
        });
    } catch (err) {
        if (err instanceof LmsAccountError) {
            if (err.code === "LINK_REQUIRED") {
                const request = await createLinkRequest({ issuer: config.issuer, subject: String(claims.sub), email });
                return ltiErrorPage(err.message, 409, {
                    label: "Lier mon compte XCCM2",
                    href: withQuery(frontUrl(FRONT_PAGES.lmsLink), `request=${encodeURIComponent(request)}`),
                });
            }
            return ltiErrorPage(err.message, 403);
        }
        throw err;
    }
    const instructor = isInstructor(claims[LTI_CLAIM.roles]);

    // ── 3. Projet associé à l'activité ──
    const resourceLink = (claims[LTI_CLAIM.resourceLink] || {}) as { id?: string; title?: string };
    const context = (claims[LTI_CLAIM.context] || {}) as { id?: string; title?: string };
    const custom = (claims[LTI_CLAIM.custom] || {}) as { project_name?: string; student_access?: string };
    if (!resourceLink.id) return ltiErrorPage("Lien de ressource LTI manquant.");

    let link = await prisma.ltiResourceLink.findUnique({
        where: { platform_iss_resource_link_id: { platform_iss: config.issuer, resource_link_id: resourceLink.id } },
    });

    if (!link) {
        if (!instructor) {
            return ltiErrorPage("Cette activité n'a pas encore été initialisée : l'enseignant doit l'ouvrir une première fois.", 409);
        }
        const projectName = (
            custom.project_name?.trim() ||
            [context.title, resourceLink.title].filter(Boolean).join(" — ") ||
            `Activité LTI ${resourceLink.id}`
        ).slice(0, 100);
        const project = await ensureOwnedProject(projectName, user.user_id);
        link = await prisma.ltiResourceLink.create({
            data: {
                platform_iss: config.issuer,
                deployment_id: deploymentId ?? null,
                context_id: context.id ?? null,
                context_title: context.title ?? null,
                resource_link_id: resourceLink.id,
                title: resourceLink.title ?? null,
                project_id: project.pr_id,
                owner_id: user.user_id,
            },
        });
    }

    const project = await prisma.project.findUnique({ where: { pr_id: link.project_id } });
    if (!project) return ltiErrorPage("Le projet XCCM2 lié à cette activité a été supprimé.", 404);

    // Enseignant → éditeur ; étudiant → accès choisi (paramètre personnalisé ou défaut serveur)
    const requestedRole = instructor
        ? "EDITOR"
        : accessToRole(custom.student_access || process.env.LTI_DEFAULT_STUDENT_ACCESS || "viewer");
    const role: LmsProjectRole = await grantProjectAccess(project, user.user_id, requestedRole);

    // ── 4. Session XCCM2 et ouverture de la bonne vue ──
    const token = await generateToken(toPublicUser(user));
    const frontend = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "");
    const target = new URL(`${frontend}/embed/${embedViewForRole(role)}`);
    target.searchParams.set("projectName", project.pr_name);
    target.searchParams.set("token", token);
    target.searchParams.set("source", "lti");

    return NextResponse.redirect(target.toString(), 303);
}
