/**
 * @fileoverview Module 9 — Outils communs aux routes du plugin Moodle (/api/auth/external…).
 */
import { timingSafeEqual, createHash } from "crypto";
import { NextResponse } from "next/server";
import { FRONT_PAGES, frontUrl, withQuery } from "@/lib/routes";
import { LmsAccountError, createLinkRequest } from "@/lib/lms-access";
import { errorResponse } from "@/utils/api-response";

/** Comparaison en temps constant (hachage préalable : longueurs égales, la longueur ne fuit pas). */
function sameSecret(received: string, expected: string): boolean {
    const a = createHash("sha256").update(received).digest();
    const b = createHash("sha256").update(expected).digest();
    return timingSafeEqual(a, b);
}

const normalizeSite = (site: string) => site.trim().replace(/\/+$/, "");

/**
 * Secrets par site Moodle : PLUGIN_SITE_SECRETS='{"https://moodle.ecole-a.fr":"secret-a", …}'.
 * Chaque site a son propre secret, et le site est déduit du secret présenté.
 */
function siteSecrets(): Array<[string, string]> {
    const raw = process.env.PLUGIN_SITE_SECRETS?.trim();
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        return Object.entries(parsed)
            .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0)
            .map(([site, secret]) => [normalizeSite(site), secret]);
    } catch {
        console.error("[plugin-auth] PLUGIN_SITE_SECRETS n'est pas un objet JSON valide");
        return [];
    }
}

/** Le serveur accepte-t-il le plugin Moodle (au moins un secret configuré) ? */
export function isPluginConfigured(): boolean {
    return siteSecrets().length > 0 || !!process.env.PLUGIN_API_SECRET;
}

/**
 * Authentifie le plugin et renvoie l'émetteur des identités (« moodle-plugin:<site> »),
 * ou null si le secret est invalide.
 *
 *  - PLUGIN_SITE_SECRETS (recommandé) : le site est celui à qui appartient le secret ;
 *    l'adresse envoyée par le plugin (platform) est ignorée. Un site ne peut donc pas se
 *    faire passer pour un autre.
 *  - PLUGIN_API_SECRET seul (un secret pour tous les sites) : le site vient du corps de la
 *    requête. LIMITE : qui connaît ce secret peut se présenter comme n'importe quel site et
 *    n'importe quel utilisateur de ce site. À réserver à un seul site Moodle de confiance.
 */
export function authenticatePlugin(received: unknown, platform: unknown, source: unknown): { issuer: string } | null {
    if (typeof received !== "string" || !received) return null;

    const sites = siteSecrets();
    if (sites.length > 0) {
        let matched: string | null = null;
        for (const [site, secret] of sites) {
            if (sameSecret(received, secret) && matched === null) matched = site; // pas de sortie anticipée
        }
        return matched ? { issuer: `moodle-plugin:${matched}` } : null;
    }

    const shared = process.env.PLUGIN_API_SECRET;
    if (!shared || !sameSecret(received, shared)) return null;
    const site = typeof platform === "string" && platform.trim() ? normalizeSite(platform) : String(source || "moodle");
    return { issuer: `moodle-plugin:${site}` };
}

/** Réponse JSON d'un refus de connexion LMS (compte admin, compte à lier…). */
export async function lmsAccountErrorResponse(
    err: LmsAccountError,
    identity: { issuer: string; subject: string; email: string }
): Promise<NextResponse> {
    if (err.code === "LINK_REQUIRED") {
        const request = await createLinkRequest(identity);
        return NextResponse.json(
            {
                success: false,
                message: err.message,
                code: "LMS_LINK_REQUIRED",
                data: { link_url: withQuery(frontUrl(FRONT_PAGES.lmsLink), `request=${encodeURIComponent(request)}`) },
            },
            { status: 409 }
        );
    }
    if (err.code === "IDENTITY_INCOMPLETE") return errorResponse(err.message, undefined, 400);
    return errorResponse(err.message, undefined, 403);
}
