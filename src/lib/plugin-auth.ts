/**
 * @fileoverview Module 9 — Outils communs aux routes du plugin Moodle (/api/auth/external…).
 */
import { timingSafeEqual, createHash } from "crypto";
import { NextResponse } from "next/server";
import { FRONT_PAGES, frontUrl, withQuery } from "@/lib/routes";
import { LmsAccountError, createLinkRequest } from "@/lib/lms-access";
import { errorResponse } from "@/utils/api-response";

/** Compare le secret partagé en temps constant (pas de fuite par la durée de la comparaison). */
export function isValidPluginSecret(received: unknown): boolean {
    const expected = process.env.PLUGIN_API_SECRET;
    if (!expected || typeof received !== "string") return false;
    // Hachage préalable : longueurs égales, et la longueur du secret ne fuit pas
    const a = createHash("sha256").update(received).digest();
    const b = createHash("sha256").update(expected).digest();
    return timingSafeEqual(a, b);
}

/** Émetteur des identités venant du plugin : un site Moodle = un émetteur. */
export function pluginIssuer(platform: unknown, source: unknown): string {
    const site = typeof platform === "string" && platform.trim() ? platform.trim().replace(/\/$/, "") : String(source || "moodle");
    return `moodle-plugin:${site}`;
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
