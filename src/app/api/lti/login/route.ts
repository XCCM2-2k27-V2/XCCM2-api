import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { createLaunchState, getLtiConfig, ltiErrorPage, toolBaseUrl } from "@/lib/lti";

/**
 * @openapi
 * /api/lti/login:
 *   post:
 *     tags:
 *       - LTI
 *     summary: Initiation de connexion OIDC LTI 1.3 (module 9)
 *     description: Appelé par la plateforme (Moodle…) ; redirige vers son URL d'autorisation avec state et nonce.
 *     responses:
 *       302:
 *         description: Redirection vers la plateforme
 */
async function handle(request: NextRequest, params: URLSearchParams) {
    const config = getLtiConfig();
    if (!config) return ltiErrorPage("LTI n'est pas configuré sur ce serveur XCCM2 (variables LTI_* manquantes).", 500);

    const iss = params.get("iss");
    const loginHint = params.get("login_hint");
    const clientId = params.get("client_id");
    if (!iss || !loginHint) return ltiErrorPage("Requête d'initiation LTI incomplète (iss, login_hint).");
    if (iss !== config.issuer) return ltiErrorPage("Plateforme LTI inconnue (iss non reconnu).", 403);
    if (clientId && clientId !== config.clientId) return ltiErrorPage("client_id LTI non reconnu.", 403);

    const nonce = randomUUID();
    const state = await createLaunchState(nonce);

    const authUrl = new URL(config.authLoginUrl);
    authUrl.searchParams.set("scope", "openid");
    authUrl.searchParams.set("response_type", "id_token");
    authUrl.searchParams.set("response_mode", "form_post");
    authUrl.searchParams.set("prompt", "none");
    authUrl.searchParams.set("client_id", config.clientId);
    authUrl.searchParams.set("redirect_uri", `${toolBaseUrl(request.url)}/api/lti/launch`);
    authUrl.searchParams.set("login_hint", loginHint);
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("nonce", nonce);
    const messageHint = params.get("lti_message_hint");
    if (messageHint) authUrl.searchParams.set("lti_message_hint", messageHint);

    return NextResponse.redirect(authUrl.toString(), 302);
}

export async function GET(request: NextRequest) {
    return handle(request, request.nextUrl.searchParams);
}

export async function POST(request: NextRequest) {
    const form = await request.formData();
    const params = new URLSearchParams();
    form.forEach((value, key) => params.set(key, String(value)));
    return handle(request, params);
}
