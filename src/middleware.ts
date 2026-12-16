/**
 * @fileoverview Middleware Next.js global
 * - Gère le CORS (preflight OPTIONS + headers)
 * - Protège les routes API avec JWT
 * - Laisse passer les routes publiques
 * - Injecte l'userId dans les headers (x-user-id)
 * - Applique les headers de sécurité HTTP sur toutes les réponses
 */

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { verifyToken, extractTokenFromHeader } from "@/lib/jwt-edge";
import { API_PREFIXES, API_ROUTES } from "@/lib/routes";

/**
 * Routes publiques dont les réponses GET peuvent être mises en cache par le CDN
 */
const CACHEABLE_PUBLIC_ROUTES: string[] = [
    API_ROUTES.marketplace.list,
    API_ROUTES.communityFeed,
    API_ROUTES.creatorsTop,
    API_ROUTES.documents.list,
];

/**
 * Fournisseurs de contenus externes autorisés par défaut (surchargeable via
 * ALLOWED_EMBED_ORIGINS). Toute autre origine est refusée par la CSP.
 */
const DEFAULT_ALLOWED_EMBED_ORIGINS = [
    "https://www.youtube-nocookie.com",
    "https://www.youtube.com",
    "https://player.vimeo.com",
    "https://www.dailymotion.com",
    "https://geo.dailymotion.com",
    "https://www.loom.com",
    "https://docs.google.com",
];

/** Miniatures utilisées par les exports PDF/DOCX. */
const PROVIDER_IMAGE_ORIGINS = [
    "https://i.ytimg.com",
    "https://i.vimeocdn.com",
    "https://s1.dmcdn.net",
    "https://cdn.loom.com",
    "https://lh3.googleusercontent.com",
];

function splitOrigins(raw: string | undefined, fallback: string[] = []): string[] {
    if (!raw) return fallback;
    const values = raw.split(",").map((value) => value.trim()).filter(Boolean);
    return values.length > 0 ? values : fallback;
}

/**
 * Construit la CSP à partir des variables d'environnement (MinIO, Ably, origines app).
 */
function buildContentSecurityPolicy(isSwagger = false): string {
    const imgSrc = ["'self'", "data:", "blob:", ...PROVIDER_IMAGE_ORIGINS];
    if (process.env.MINIO_PUBLIC_URL) {
        imgSrc.push(process.env.MINIO_PUBLIC_URL);
    }
    // Supabase Storage (publication cloud)
    if (process.env.SUPABASE_URL) {
        try {
            imgSrc.push(new URL(process.env.SUPABASE_URL).origin);
        } catch {
            /* ignore URL invalide */
        }
    }
    imgSrc.push("https://*.supabase.co");

    // Cadres de contenus externes : liste blanche stricte.
    const frameSrc = ["'self'", ...splitOrigins(process.env.ALLOWED_EMBED_ORIGINS, DEFAULT_ALLOWED_EMBED_ORIGINS)];

    // Médias : nos stockages + fichiers locaux/blob.
    const mediaSrc = ["'self'", "blob:", "data:"];
    mediaSrc.push(...splitOrigins(process.env.ALLOWED_MEDIA_ORIGINS));
    if (process.env.MINIO_PUBLIC_URL) mediaSrc.push(process.env.MINIO_PUBLIC_URL);
    if (process.env.SUPABASE_URL) {
        try {
            mediaSrc.push(new URL(process.env.SUPABASE_URL).origin);
        } catch {
            /* ignore URL invalide */
        }
    }
    mediaSrc.push("https://*.supabase.co");

    const connectSrc = new Set<string>(["'self'", "https://*.ably.io", "wss://*.ably.io"]);
    const allowedOrigins = process.env.ALLOWED_ORIGINS?.split(",").map((o) => o.trim()).filter(Boolean) ?? [];
    for (const origin of allowedOrigins) {
        connectSrc.add(origin);
        if (origin.startsWith("https://")) {
            connectSrc.add(origin.replace("https://", "wss://"));
        }
        if (origin.startsWith("http://")) {
            connectSrc.add(origin.replace("http://", "ws://"));
        }
    }
    if (process.env.SYNAPSE_PUBLIC_URL) {
        connectSrc.add(process.env.SYNAPSE_PUBLIC_URL);
    }

    return [
        "default-src 'self'",
        isSwagger
            ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
            : "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        `img-src ${imgSrc.join(" ")}`,
        `media-src ${mediaSrc.join(" ")}`,
        `frame-src ${frameSrc.join(" ")}`,
        "object-src 'none'",
        "font-src 'self' data:",
        `connect-src ${[...connectSrc].join(" ")}`,
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
    ].join("; ");
}

/**
 * Headers de sécurité HTTP appliqués sur toutes les réponses
 */
function getSecurityHeaders(isSwaggerPage = false): Record<string, string> {
    return {
        "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        "X-XSS-Protection": "1; mode=block",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Permissions-Policy": "geolocation=(), microphone=(), camera=(), payment=(), usb=()",
        "Content-Security-Policy": buildContentSecurityPolicy(isSwaggerPage),
    };
}

function applySecurityHeaders(response: NextResponse, isSwaggerPage = false): void {
    const headers = getSecurityHeaders(isSwaggerPage);
    if (process.env.NODE_ENV === "production") {
        Object.entries(headers).forEach(([key, value]) => {
            response.headers.set(key, value);
        });
    } else {
        Object.entries(headers).forEach(([key, value]) => {
            if (key !== "Strict-Transport-Security") {
                response.headers.set(key, value);
            }
        });
    }
}

/**
 * Liste des origines autorisées pour CORS (lue à chaque requête — pas au build).
 * Configure via ALLOWED_ORIGINS dans .env (séparées par des virgules).
 * Accès dynamique via process.env["…"] pour éviter l'inlining au `next build`.
 */
const DEFAULT_ALLOWED_ORIGINS = [
    "http://localhost:3000",
    "http://localhost:3001",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:3001",
    // Moodle (docker-compose)
    "http://localhost:8080",
    "http://127.0.0.1:8080",
];

function getAllowedOrigins(): string[] {
    const raw = process.env["ALLOWED_ORIGINS"];
    if (!raw) return DEFAULT_ALLOWED_ORIGINS;
    return raw.split(",").map((origin) => origin.trim()).filter(Boolean);
}

/**
 * Récupère les headers CORS en vérifiant que l'origine est autorisée
 * SÉCURITÉ: N'accepte QUE les origines whitelistées
 */
function getCorsHeaders(request: NextRequest) {
    const requestOrigin = request.headers.get("origin");
    const allowedOrigins = getAllowedOrigins();

    // Vérification de l'origine
    const isAllowedOrigin = requestOrigin && allowedOrigins.includes(requestOrigin);

    if (requestOrigin && !isAllowedOrigin) {
        console.warn(`⚠️ Origine CORS non autorisée: ${requestOrigin}`);
    }

    const headers: Record<string, string> = {
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, PATCH, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, X-User-Id, X-Requested-With, Accept",
        "Access-Control-Expose-Headers": "X-Sources, X-Refused",
    };

    if (isAllowedOrigin && requestOrigin) {
        headers["Access-Control-Allow-Origin"] = requestOrigin;
        headers["Access-Control-Allow-Credentials"] = "true";
    }

    return headers;
}

/**
 * Routes publiques accessibles sans authentification
 */
const PUBLIC_ROUTES: string[] = [
    // Auth (sauf API_ROUTES.auth.me, qui exige un jeton)
    API_ROUTES.auth.login,
    API_ROUTES.auth.register,
    API_ROUTES.auth.external,              // Plugin Moodle / LMS (auth via PLUGIN_API_SECRET) + /projects
    API_PREFIXES.lti,                      // Module 9 : LTI 1.3 (login OIDC, launch signé, JWKS)
    API_ROUTES.auth.nextAuth.callback,     // Retours des fournisseurs OAuth
    API_ROUTES.auth.nextAuth.signIn,
    API_ROUTES.auth.nextAuth.error,
    API_ROUTES.auth.nextAuth.session,
    API_ROUTES.auth.bridge,                // Session NextAuth → JWT
    API_ROUTES.auth.sessionToken,
    API_ROUTES.auth.nextAuth.providers,
    API_ROUTES.auth.nextAuth.csrf,
    API_ROUTES.auth.nextAuth.signOut,
    API_ROUTES.auth.refresh,               // Valide le jeton en interne
    API_ROUTES.auth.forgotPassword,        // Réinitialisation du mot de passe (pas de JWT)
    API_ROUTES.auth.resetPassword,

    // Autres routes publiques
    API_PREFIXES.authPages,
    API_ROUTES.health,
    API_PREFIXES.cron,                     // Tâches planifiées (auth via CRON_SECRET dans la route)
    API_ROUTES.docs,
    API_PREFIXES.docsPage,
    API_ROUTES.documents.list,             // Bibliothèque publique (GET liste + GET par ID)
    API_PREFIXES.invitations,              // Consultation d'une invitation par jeton (GET)
    // /api/users/ n'est pas public : protégé par JWT + vérification admin dans la route
    API_ROUTES.creatorsTop,
    API_ROUTES.communityFeed,
    API_ROUTES.contact,
    API_ROUTES.newsletterSubscribe,
];

/**
 * Middleware Next.js exécuté avant chaque requête
 * @param request - Requête Next.js
 * @returns NextResponse
 */
export async function middleware(request: NextRequest) {
    const { pathname } = request.nextUrl;

    const corsHeaders = getCorsHeaders(request);
    const isSwaggerPage = pathname === API_PREFIXES.docsPage;

    /**
     * 1️⃣ Gestion des requêtes OPTIONS (CORS preflight)
     */
    if (request.method === "OPTIONS") {
        const preflightResponse = new NextResponse(null, {
            status: 200,
            headers: corsHeaders,
        });
        applySecurityHeaders(preflightResponse, isSwaggerPage);
        return preflightResponse;
    }

    /**
     * 2️⃣ Laisse passer les fichiers statiques et routes internes Next.js
     */
    if (
        pathname.startsWith("/_next") ||
        pathname.startsWith("/static") ||
        (pathname.includes(".") && !pathname.startsWith(API_PREFIXES.api))
    ) {
        return NextResponse.next();
    }

    /**
     * 3️⃣ Prépare la réponse avec les headers CORS + sécurité
     * Ces headers doivent être présents sur TOUTES les réponses API
     */
    const response = NextResponse.next();

    Object.entries(corsHeaders).forEach(([key, value]) => {
        response.headers.set(key, value);
    });
    applySecurityHeaders(response, isSwaggerPage);

    /**
     * 4️⃣ Laisse passer les routes publiques sans authentification
     * Sauf les actions spécifiques sur les invitations qui nécessitent un userId (accept, decline, revoke)
     */
    const isPublicRoute = PUBLIC_ROUTES.some((route: string) => pathname.startsWith(route));
    const isInvitationAction = pathname.startsWith(API_PREFIXES.invitations) &&
        (pathname.includes("/accept") ||
            pathname.includes("/decline") ||
            pathname.includes("/revoke"));

    if (isPublicRoute && !isInvitationAction) {
        const isCacheable = request.method === "GET" &&
            CACHEABLE_PUBLIC_ROUTES.some(route => pathname.startsWith(route));
        if (isCacheable) {
            response.headers.set("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
        }
        return response;
    }

    /**
     * 5️⃣ Protection des routes API avec JWT
     */
    if (pathname.startsWith(API_PREFIXES.api)) {
        const authHeader = request.headers.get("Authorization");
        const token = extractTokenFromHeader(authHeader);

        if (!token) {
            const r = NextResponse.json(
                { success: false, message: "Token manquant. Authentification requise." },
                { status: 401, headers: corsHeaders }
            );
            applySecurityHeaders(r);
            return r;
        }

        // Vérifie le token JWT
        const payload = await verifyToken(token);

        if (!payload) {
            const r = NextResponse.json(
                { success: false, message: "Token invalide ou expiré." },
                { status: 401, headers: corsHeaders }
            );
            applySecurityHeaders(r);
            return r;
        }

        // La blacklist JWT (Redis/ioredis) est vérifiée dans les routes API —
        // pas ici : ioredis est incompatible avec le Edge Runtime du middleware.

        /**
         * 6️⃣ Ajoute l'userId dans les headers
         * Accessible dans les routes via request.headers.get('x-user-id')
         */
        const requestHeaders = new Headers(request.headers);

        const userId = (payload as any).userId;
        const userRole = (payload as any).role || 'user';

        requestHeaders.set("x-user-id", String(userId));
        requestHeaders.set("x-user-role", String(userRole));

        const responseWithHeaders = NextResponse.next({
            request: { headers: requestHeaders },
        });

        Object.entries(corsHeaders).forEach(([key, value]) => {
            responseWithHeaders.headers.set(key, value);
        });
        applySecurityHeaders(responseWithHeaders, isSwaggerPage);
        responseWithHeaders.headers.set("Cache-Control", "private, no-store");

        return responseWithHeaders;
    }

    /**
     * 7️⃣ Laisse passer les autres routes (pages web)
     */
    return response;
}

/**
 * Configuration du matcher
 * Applique le middleware à toutes les routes sauf les assets Next.js
 */
export const config = {
    matcher: [
        "/((?!_next/static|_next/image|favicon.ico).*)",
    ],
};