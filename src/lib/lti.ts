/**
 * @fileoverview Module 9 — LTI 1.3 (IMS Learning Tools Interoperability)
 *
 * Flux de lancement standard (Moodle, Canvas, Blackboard, Brightspace…) :
 *   1. La plateforme appelle  /api/lti/login   (OIDC third-party initiated login)
 *   2. XCCM2 redirige vers l'URL d'autorisation de la plateforme avec state + nonce
 *   3. La plateforme POSTe un id_token signé sur /api/lti/launch
 *   4. XCCM2 vérifie la signature (JWKS de la plateforme), le nonce, le déploiement,
 *      associe l'utilisateur, applique son rôle puis ouvre l'éditeur ou le lecteur.
 *
 * Configuration (.env) :
 *   LTI_PLATFORM_ISSUER   ex : http://localhost/moodle
 *   LTI_CLIENT_ID         fourni par Moodle à la création de l'outil
 *   LTI_AUTH_LOGIN_URL    ex : http://localhost/moodle/mod/lti/auth.php
 *   LTI_KEYSET_URL        ex : http://localhost/moodle/mod/lti/certs.php
 *   LTI_DEPLOYMENT_ID     (optionnel) un ou plusieurs ids séparés par des virgules
 *   LTI_TOOL_PRIVATE_KEY  (optionnel) clé RSA PKCS#8 PEM de l'outil ; sinon clé éphémère
 *   LTI_TOOL_URL          (optionnel) URL publique de l'API si derrière un proxy
 *   LTI_DEFAULT_STUDENT_ACCESS  viewer | commentator | editor (défaut : viewer)
 */
import {
    SignJWT,
    createRemoteJWKSet,
    exportJWK,
    generateKeyPair,
    importPKCS8,
    jwtVerify,
    type JWK,
    type JWTPayload,
} from "jose";

export const LTI_CLAIM = {
    messageType: "https://purl.imsglobal.org/spec/lti/claim/message_type",
    version: "https://purl.imsglobal.org/spec/lti/claim/version",
    deploymentId: "https://purl.imsglobal.org/spec/lti/claim/deployment_id",
    roles: "https://purl.imsglobal.org/spec/lti/claim/roles",
    resourceLink: "https://purl.imsglobal.org/spec/lti/claim/resource_link",
    context: "https://purl.imsglobal.org/spec/lti/claim/context",
    custom: "https://purl.imsglobal.org/spec/lti/claim/custom",
} as const;

export interface LtiConfig {
    issuer: string;
    clientId: string;
    authLoginUrl: string;
    keysetUrl: string;
    deploymentIds: string[];
}

export function getLtiConfig(): LtiConfig | null {
    const issuer = process.env.LTI_PLATFORM_ISSUER?.trim();
    const clientId = process.env.LTI_CLIENT_ID?.trim();
    const authLoginUrl = process.env.LTI_AUTH_LOGIN_URL?.trim();
    const keysetUrl = process.env.LTI_KEYSET_URL?.trim();
    if (!issuer || !clientId || !authLoginUrl || !keysetUrl) return null;
    return {
        issuer,
        clientId,
        authLoginUrl,
        keysetUrl,
        deploymentIds: (process.env.LTI_DEPLOYMENT_ID || "")
            .split(",")
            .map((d) => d.trim())
            .filter(Boolean),
    };
}

/** URL publique de l'API (pour construire redirect_uri). */
export function toolBaseUrl(requestUrl: string): string {
    return (process.env.LTI_TOOL_URL || new URL(requestUrl).origin).replace(/\/$/, "");
}

function stateSecret() {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error("JWT_SECRET non configuré");
    return new TextEncoder().encode(secret);
}

/** state signé (sans session serveur) qui transporte le nonce attendu. */
export async function createLaunchState(nonce: string): Promise<string> {
    return new SignJWT({ nonce })
        .setProtectedHeader({ alg: "HS256" })
        .setAudience("xccm2-lti-state")
        .setIssuedAt()
        .setExpirationTime("10m")
        .sign(stateSecret());
}

export async function readLaunchState(state: string): Promise<{ nonce: string }> {
    const { payload } = await jwtVerify(state, stateSecret(), { audience: "xccm2-lti-state" });
    if (typeof payload.nonce !== "string") throw new Error("state invalide");
    return { nonce: payload.nonce };
}

// ── Anti-rejeu des nonces (mémoire du processus, suffisant pour une instance) ──
const usedNonces = new Map<string, number>();
export function consumeNonce(nonce: string): boolean {
    const now = Date.now();
    for (const [n, exp] of usedNonces) if (exp < now) usedNonces.delete(n);
    if (usedNonces.has(nonce)) return false;
    usedNonces.set(nonce, now + 15 * 60 * 1000);
    return true;
}

// ── Vérification de l'id_token de la plateforme ──
let remoteJwks: { url: string; set: ReturnType<typeof createRemoteJWKSet> } | null = null;
function platformJwks(url: string) {
    if (!remoteJwks || remoteJwks.url !== url) remoteJwks = { url, set: createRemoteJWKSet(new URL(url)) };
    return remoteJwks.set;
}

export async function verifyIdToken(idToken: string, config: LtiConfig): Promise<JWTPayload> {
    const { payload } = await jwtVerify(idToken, platformJwks(config.keysetUrl), {
        issuer: config.issuer,
        audience: config.clientId,
        algorithms: ["RS256"], // LTI 1.3 impose RS256 : aucun autre algorithme accepté
    });
    return payload;
}

// ── Rôles LTI → rôle XCCM2 ──
const INSTRUCTOR_ROLE = /(#|\/)(Instructor|Administrator|ContentDeveloper|TeachingAssistant)$/;
export function isInstructor(roles: unknown): boolean {
    return Array.isArray(roles) && roles.some((r) => typeof r === "string" && INSTRUCTOR_ROLE.test(r));
}

// ── Clé publique de l'outil (JWKS) ──
let toolKey: Promise<{ jwk: JWK }> | null = null;
export function getToolPublicJwk(): Promise<{ jwk: JWK }> {
    if (!toolKey) {
        toolKey = (async () => {
            const pem = process.env.LTI_TOOL_PRIVATE_KEY?.replace(/\\n/g, "\n");
            let publicJwk: JWK;
            if (pem) {
                const privateKey = await importPKCS8(pem, "RS256", { extractable: true });
                const { d: _d, p: _p, q: _q, dp: _dp, dq: _dq, qi: _qi, ...pub } = await exportJWK(privateKey);
                publicJwk = pub;
            } else {
                console.warn("[LTI] LTI_TOOL_PRIVATE_KEY absent : clé éphémère générée (change à chaque redémarrage)");
                const { publicKey } = await generateKeyPair("RS256", { extractable: true });
                publicJwk = await exportJWK(publicKey);
            }
            return { jwk: { ...publicJwk, alg: "RS256", use: "sig", kid: "xccm2-lti-1" } };
        })();
    }
    return toolKey;
}

/** Page HTML d'erreur lisible dans l'iframe de la plateforme. */
export function ltiErrorPage(message: string, status = 400, action?: { label: string; href: string }): Response {
    const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
    const button = action
        ? `<p style="margin-top:20px"><a href="${esc(action.href)}" target="_blank" rel="noopener" style="display:inline-block;background:#99334C;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none;font-weight:600">${esc(action.label)}</a></p>
<p style="color:#6b7280;font-size:.85rem">Une fois le compte lié, revenez ici et rouvrez l'activité.</p>`
        : "";
    return new Response(
        `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>XCCM2 — LTI</title></head>
<body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:90vh;background:#f9fafb">
<div style="max-width:520px;background:#fff;padding:32px;border-radius:16px;box-shadow:0 10px 30px rgba(0,0,0,.08)">
<h1 style="color:#99334C;font-size:1.3rem;margin-top:0">Impossible d'ouvrir XCCM2</h1>
<p style="color:#374151;line-height:1.5">${esc(message)}</p>${button}</div></body></html>`,
        { status, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
}
