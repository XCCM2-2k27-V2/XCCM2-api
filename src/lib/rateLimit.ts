import type { NextResponse } from "next/server";
import redis from "@/lib/redis";
import { errorResponse } from "@/utils/api-response";
import type { ApiErrorResponse } from "@/types/api.types";

export interface RateLimitResult {
    allowed: boolean;
    remaining: number;
    resetInSeconds: number;
    /**
     * Vrai quand Redis est indisponible : la limite n'a pas pu être vérifiée.
     * Distingue une panne (allowed: false + unavailable: true, avec failClosed)
     * d'une limite réellement atteinte (allowed: false + unavailable: false).
     */
    unavailable: boolean;
}

/**
 * Délai conseillé avant de réessayer quand Redis est indisponible, en secondes.
 * Correspond à ERROR_COOLDOWN de src/lib/redis.ts (60 s) : le disjoncteur se rouvre
 * ensuite et Redis est de nouveau interrogé.
 */
const UNAVAILABLE_RETRY_SEC = 60;

export interface RateLimitOptions {
    /**
     * Comportement quand Redis est indisponible :
     * - false (par défaut) : on laisse passer (« fail open »), pour ne pas bloquer
     *   la connexion ou l'inscription des utilisateurs légitimes ;
     * - true : on refuse (« fail closed »), pour les actions coûteuses comme l'IA :
     *   une panne de Redis ne doit pas supprimer toute limite de consommation.
     */
    failClosed?: boolean;
}

/**
 * Limitation de débit par fenêtre fixe : au plus `limit` requêtes par fenêtre
 * de `windowSec` secondes. La fenêtre démarre à la première requête et le compteur
 * repart de zéro quand elle expire.
 *
 * Le comptage est atomique (voir redis.incrWithTtl) : des requêtes simultanées
 * ne peuvent plus dépasser la limite.
 * Les requêtes refusées sont aussi comptées. Cela ne prolonge pas la fenêtre,
 * dont l'expiration est fixée une seule fois, à la première requête.
 *
 * @param key       Clé unique (ex : "login:127.0.0.1"), préfixée par "rl:" dans Redis
 * @param limit     Nombre maximal de requêtes autorisées dans la fenêtre
 * @param windowSec Durée de la fenêtre en secondes
 * @param options   Voir RateLimitOptions
 */
export async function rateLimit(
    key: string,
    limit: number,
    windowSec: number,
    options: RateLimitOptions = {}
): Promise<RateLimitResult> {
    const counter = await redis.incrWithTtl(`rl:${key}`, windowSec);

    // Redis indisponible (erreur, délai dépassé ou disjoncteur ouvert).
    if (counter === null) {
        return options.failClosed
            ? { allowed: false, remaining: 0, resetInSeconds: UNAVAILABLE_RETRY_SEC, unavailable: true }
            : { allowed: true, remaining: Math.max(0, limit - 1), resetInSeconds: windowSec, unavailable: true };
    }

    return {
        allowed: counter.count <= limit,
        unavailable: false,
        remaining: Math.max(0, limit - counter.count),
        // Temps réellement restant avant la remise à zéro (et non plus la durée
        // totale de la fenêtre) : utile pour indiquer quand réessayer.
        resetInSeconds: counter.ttl,
    };
}

/** Limites par défaut des actions IA, réglables dans le .env sans toucher au code. */
const DEFAULT_AI_LIMIT = 20;
const DEFAULT_AI_WINDOW_SEC = 10 * 60;

/**
 * Applique la limite de débit aux actions IA d'un utilisateur.
 * À appeler au début de chaque route IA, juste après la récupération de l'utilisateur :
 *
 *     const userId = request.headers.get("x-user-id");
 *     if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);
 *     const limited = await enforceAiRateLimit(userId, "rephrase");
 *     if (limited) return limited;
 *
 * La limite est comptée par utilisateur et non par adresse IP : les étudiants
 * d'une même salle sortent souvent par la même adresse.
 * Elle bloque si Redis est indisponible (failClosed), car chaque appel au modèle
 * a un coût. L'utilisateur reçoit alors une erreur 503 « Assistant momentanément
 * indisponible » : ce n'est pas lui qui a dépassé une limite.
 *
 * @param userId    Identifiant de l'utilisateur (en-tête x-user-id posé par le middleware)
 * @param action    Nom de l'action ; chaque action a son propre compteur
 * @param limit     Nombre maximal d'appels (défaut : AI_RATE_LIMIT du .env, sinon 20)
 * @param windowSec Durée de la fenêtre (défaut : AI_RATE_WINDOW_SEC du .env, sinon 600 s)
 * @returns Une réponse prête à renvoyer (429 : limite atteinte ; 503 : vérification
 * impossible car Redis est en panne), ou null si l'action est autorisée
 */
export async function enforceAiRateLimit(
    userId: string,
    action = "default",
    limit = Number(process.env.AI_RATE_LIMIT) || DEFAULT_AI_LIMIT,
    windowSec = Number(process.env.AI_RATE_WINDOW_SEC) || DEFAULT_AI_WINDOW_SEC
): Promise<NextResponse<ApiErrorResponse> | null> {
    const rl = await rateLimit(`ai:${action}:${userId}`, limit, windowSec, { failClosed: true });
    if (rl.allowed) return null;

    // Panne de Redis : service indisponible (503), pas une limite atteinte (429).
    if (rl.unavailable) {
        const response = errorResponse(
            "Assistant momentanément indisponible. Réessayez dans quelques instants.",
            undefined,
            503
        );
        response.headers.set("Retry-After", String(rl.resetInSeconds));
        return response;
    }

    const minutes = Math.max(1, Math.ceil(rl.resetInSeconds / 60));
    const response = errorResponse(
        `Trop de demandes à l'assistant IA. Réessayez dans ${minutes} minute${minutes > 1 ? "s" : ""}.`,
        undefined,
        429
    );
    // En-tête standard (RFC 9110) : indique au client combien de secondes attendre.
    response.headers.set("Retry-After", String(rl.resetInSeconds));
    return response;
}

/**
 * Garde commune des routes IA : utilisateur authentifié, puis limite de débit.
 * Le middleware pose x-user-id sur toutes les routes /api protégées ; son absence
 * signifie un appel qui a contourné le middleware.
 *
 *     const blocked = await guardAiRoute(req, "editor");
 *     if (blocked) return blocked;
 *
 * @returns Une réponse 401, 429 ou 503 prête à renvoyer, ou null si l'appel est autorisé
 */
export async function guardAiRoute(
    request: Request,
    action: string
): Promise<NextResponse<ApiErrorResponse> | null> {
    const userId = request.headers.get("x-user-id");
    if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);
    return enforceAiRateLimit(userId, action);
}

/**
 * Extrait l'IP réelle depuis les headers (Vercel, Railway, proxies)
 */
export function getClientIp(request: Request): string {
    return (
        (request.headers as any).get?.("x-real-ip") ||
        (request.headers as any).get?.("x-forwarded-for")?.split(",")[0]?.trim() ||
        "unknown"
    );
}
