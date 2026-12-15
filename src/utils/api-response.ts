/**
 * @fileoverview Helpers pour les réponses API standardisées
 * Chaque erreur contient un message lisible et un code stable (`code`) que
 * le frontend peut utiliser pour choisir son affichage.
 */

import { NextResponse } from "next/server";
import type { ApiSuccessResponse, ApiErrorResponse } from "@/types/api.types";

/** Codes d'erreur stables, indépendants du texte du message. */
export type ApiErrorCode =
    | "BAD_REQUEST"
    | "UNAUTHORIZED"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "CONFLICT"
    | "PAYLOAD_TOO_LARGE"
    | "VALIDATION_ERROR"
    | "RATE_LIMITED"
    | "SERVER_ERROR";

function codeFromStatus(status: number): ApiErrorCode {
    switch (status) {
        case 401: return "UNAUTHORIZED";
        case 403: return "FORBIDDEN";
        case 404: return "NOT_FOUND";
        case 409: return "CONFLICT";
        case 413: return "PAYLOAD_TOO_LARGE";
        case 422: return "VALIDATION_ERROR";
        case 429: return "RATE_LIMITED";
        default: return status >= 500 ? "SERVER_ERROR" : "BAD_REQUEST";
    }
}

/**
 * Les détails techniques (messages d'exception, erreurs de base de données)
 * ne sont renvoyés qu'en dehors de la production.
 */
const exposeTechnicalDetails = () => process.env.NODE_ENV !== "production";

/**
 * Crée une réponse de succès standardisée
 * @param message - Message de succès
 * @param data - Données à retourner (optionnel)
 * @param status - Code de statut HTTP (défaut: 200)
 */
export function successResponse<T>(
    message: string,
    data?: T,
    status: number = 200
): NextResponse<ApiSuccessResponse<T>> {
    return NextResponse.json(
        {
            success: true,
            message,
            ...(data !== undefined && { data }),
        },
        { status }
    );
}

/**
 * Crée une réponse d'erreur standardisée
 * @param message - Message d'erreur lisible par l'utilisateur
 * @param error - Détails techniques (renvoyés hors production uniquement)
 * @param status - Code de statut HTTP (défaut: 400)
 * @param code - Code d'erreur stable (déduit du statut par défaut)
 */
export function errorResponse(
    message: string,
    error?: string,
    status: number = 400,
    code?: ApiErrorCode
): NextResponse<ApiErrorResponse> {
    return NextResponse.json(
        {
            success: false,
            message,
            code: code ?? codeFromStatus(status),
            ...(error && exposeTechnicalDetails() && { error }),
        },
        { status }
    );
}

/**
 * Crée une réponse d'erreur de validation avec détails par champ (422)
 */
export function validationErrorResponse(
    errors: Record<string, string[]>,
    message: string = "Certaines informations saisies ne sont pas valides."
): NextResponse<ApiErrorResponse> {
    return NextResponse.json(
        {
            success: false,
            message,
            code: "VALIDATION_ERROR",
            errors,
        },
        { status: 422 }
    );
}

/** Erreur non autorisée (401) */
export function unauthorizedResponse(
    message: string = "Vous devez être connecté pour effectuer cette action."
): NextResponse<ApiErrorResponse> {
    return errorResponse(message, undefined, 401);
}

/** Erreur interdite (403) */
export function forbiddenResponse(
    message: string = "Vous n'avez pas l'autorisation d'effectuer cette action."
): NextResponse<ApiErrorResponse> {
    return errorResponse(message, undefined, 403);
}

/** Ressource non trouvée (404) */
export function notFoundResponse(
    message: string = "L'élément demandé est introuvable."
): NextResponse<ApiErrorResponse> {
    return errorResponse(message, undefined, 404);
}

/** Conflit (409) */
export function conflictResponse(
    message: string = "Cette action est impossible : elle entre en conflit avec des données existantes."
): NextResponse<ApiErrorResponse> {
    return errorResponse(message, undefined, 409);
}

/**
 * Trop de requêtes (429)
 * @param retryAfterSeconds - Délai d'attente conseillé, en secondes (optionnel)
 */
export function tooManyRequestsResponse(
    message: string = "Trop de tentatives en peu de temps. Patientez quelques minutes avant de réessayer.",
    retryAfterSeconds?: number
): NextResponse<ApiErrorResponse> {
    const response = errorResponse(message, undefined, 429);
    if (retryAfterSeconds) response.headers.set("Retry-After", String(retryAfterSeconds));
    return response;
}

/**
 * Erreur serveur (500)
 * @param message - Message lisible par l'utilisateur
 * @param error - Détails techniques (renvoyés hors production uniquement)
 */
export function serverErrorResponse(
    message: string = "Un problème est survenu de notre côté. Réessayez dans un instant.",
    error?: string
): NextResponse<ApiErrorResponse> {
    return errorResponse(message, error, 500);
}
