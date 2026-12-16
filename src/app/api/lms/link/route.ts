/**
 * @fileoverview Module 9 — Liaison explicite d'un compte XCCM2 existant à un LMS.
 *
 * Quand un utilisateur de LMS correspond à un compte XCCM2 qui a un mot de passe, le
 * lancement est refusé et une demande de liaison signée (15 min) lui est remise. Connecté
 * à XCCM2 avec ce compte, son titulaire la confirme ici : l'identité LMS (iss + sub) est
 * alors liée à son compte, et les lancements suivants l'ouvrent directement.
 */
import { NextRequest } from "next/server";
import { LINK_USED_MESSAGE, LmsAccountError, isLinkRequestUsed, linkLmsIdentity, readLinkRequest } from "@/lib/lms-access";
import {
    errorResponse,
    forbiddenResponse,
    successResponse,
    validationErrorResponse,
    serverErrorResponse,
} from "@/utils/api-response";

/** Libellé lisible de l'émetteur (adresse du site, sans le préfixe du plugin). */
function platformLabel(issuer: string): string {
    return issuer.replace(/^moodle-plugin:/, "");
}

/**
 * @openapi
 * /api/lms/link:
 *   get:
 *     tags:
 *       - LMS
 *     summary: Décrire une demande de liaison de compte (module 9)
 *     parameters:
 *       - in: query
 *         name: request
 *         required: true
 *     responses:
 *       200:
 *         description: "data = { platform, email }"
 *       400:
 *         description: Demande invalide ou expirée
 *   post:
 *     tags:
 *       - LMS
 *     summary: Lier le compte connecté à l'identité LMS de la demande (module 9)
 *     responses:
 *       200:
 *         description: Compte lié
 *       403:
 *         description: Compte administrateur, ou demande destinée à un autre compte
 */
export async function GET(request: NextRequest) {
    const token = request.nextUrl.searchParams.get("request");
    if (!token) return validationErrorResponse({ request: ["Requis"] }, "Demande de liaison manquante");
    try {
        const req = await readLinkRequest(token);
        if (await isLinkRequestUsed(req.jti)) return errorResponse(LINK_USED_MESSAGE, undefined, 400);
        return successResponse("Demande de liaison", { platform: platformLabel(req.issuer), email: req.email });
    } catch {
        return errorResponse("Cette demande de liaison est invalide ou a expiré. Rouvrez l'activité depuis la plateforme.", undefined, 400);
    }
}

export async function POST(request: NextRequest) {
    const userId = request.headers.get("x-user-id");
    if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);
    const body = await request.json().catch(() => ({}));
    if (typeof body?.request !== "string" || !body.request) {
        return validationErrorResponse({ request: ["Requis"] }, "Demande de liaison manquante");
    }
    try {
        const linked = await linkLmsIdentity(body.request, userId);
        return successResponse("Compte lié à la plateforme d'apprentissage", {
            platform: platformLabel(linked.issuer),
            email: linked.email,
        });
    } catch (err) {
        if (err instanceof LmsAccountError) return forbiddenResponse(err.message);
        if (err instanceof Error && /JWT|JWS|signature|expired|invalide/i.test(err.message + err.name)) {
            return errorResponse("Cette demande de liaison est invalide ou a expiré. Rouvrez l'activité depuis la plateforme.", undefined, 400);
        }
        console.error("[lms/link] Erreur :", err);
        return serverErrorResponse("Impossible de lier le compte");
    }
}
