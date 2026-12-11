/**
 * @openapi
 * /api/user/settings:
 *   get:
 *     tags:
 *       - User
 *     summary: Récupérer les préférences
 *     description: Retourne les préférences (thème, langue, notifications...) de l'utilisateur connecté.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Préférences récupérées
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     settings:
 *                       type: object
 *       401:
 *         description: Non authentifié
 *   put:
 *     tags:
 *       - User
 *     summary: Remplacer toutes les préférences
 *     description: Remplace les préférences de l'utilisateur par le body envoyé. Les clés absentes du body sont supprimées. Pour ne modifier qu'une clé, utiliser PATCH.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             description: Préférences utilisateur (structure libre)
 *     responses:
 *       200:
 *         description: Préférences mises à jour
 *       400:
 *         description: Corps invalide (pas un objet JSON, ou langue non prise en charge)
 *       401:
 *         description: Non authentifié
 *   patch:
 *     tags:
 *       - User
 *     summary: Modifier une partie des préférences
 *     description: Fusionne le body dans les préférences existantes. Seules les clés envoyées sont modifiées, les autres sont conservées (ex. envoyer { "language": "en" } ne touche ni au thème ni à l'onboarding).
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               language:
 *                 type: string
 *                 enum: [fr, en]
 *     responses:
 *       200:
 *         description: Préférences mises à jour (renvoie l'ensemble des préférences)
 *       400:
 *         description: Corps invalide (pas un objet JSON, ou langue non prise en charge)
 *       401:
 *         description: Non authentifié
 *       404:
 *         description: Utilisateur non trouvé
 */
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import {
    successResponse,
    errorResponse,
    serverErrorResponse,
} from "@/utils/api-response";
import { userSettingsSchema } from "@/utils/validation";

type Settings = Record<string, unknown>;

/** Vrai si la valeur est un objet JSON simple (ni tableau, ni null). */
function isPlainObject(value: unknown): value is Settings {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lit et valide le corps d'une requête de préférences (PUT et PATCH).
 * Renvoie soit les préférences validées, soit une réponse 400 prête à renvoyer.
 * Avant, un JSON mal formé provoquait une erreur 500, et n'importe quelle valeur
 * (tableau, texte, langue inconnue) était enregistrée telle quelle.
 */
async function parseSettingsBody(request: NextRequest) {
    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return { error: errorResponse("Corps de requête JSON invalide", undefined, 400) };
    }

    if (!isPlainObject(body)) {
        return { error: errorResponse("Les préférences doivent être un objet JSON", undefined, 400) };
    }

    const parsed = userSettingsSchema.safeParse(body);
    if (!parsed.success) {
        return { error: errorResponse(parsed.error.issues[0]?.message ?? "Préférences invalides", undefined, 400) };
    }

    return { data: parsed.data as Settings };
}

/**
 * GET /api/user/settings
 * Récupère les préférences de l'utilisateur
 */
export async function GET(request: NextRequest) {
    try {
        const userId = request.headers.get("x-user-id");

        if (!userId) {
            return errorResponse("Non authentifié", undefined, 401);
        }

        const user = await prisma.user.findUnique({
            where: { user_id: userId },
            select: { settings: true }
        });

        if (!user) {
            return errorResponse("Utilisateur non trouvé", undefined, 404);
        }

        return successResponse("Paramètres récupérés", { settings: user.settings || {} });
    } catch (error) {
        console.error("Erreur GET /api/user/settings:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}

/**
 * PUT /api/user/settings
 * Remplace TOUTES les préférences de l'utilisateur par le corps envoyé
 * (utilisé par la page Paramètres, qui renvoie l'objet complet).
 */
export async function PUT(request: NextRequest) {
    try {
        const userId = request.headers.get("x-user-id");

        if (!userId) {
            return errorResponse("Non authentifié", undefined, 401);
        }

        const parsed = await parseSettingsBody(request);
        if (parsed.error) return parsed.error;

        const updatedUser = await prisma.user.update({
            where: { user_id: userId },
            data: { settings: parsed.data as Prisma.InputJsonObject }
        });

        return successResponse("Paramètres mis à jour", { settings: updatedUser.settings });
    } catch (error) {
        console.error("Erreur PUT /api/user/settings:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}

/**
 * PATCH /api/user/settings
 * Modifie seulement les clés envoyées et conserve les autres.
 * Utilisé par le sélecteur de langue ({ language }) et par l'onboarding
 * ({ onboarding_state }) : un PUT partiel effacerait les autres préférences.
 *
 * Fusion de premier niveau : une clé envoyée remplace entièrement l'ancienne valeur.
 * Limite connue : lecture puis écriture, non atomiques. Deux PATCH simultanés
 * du même utilisateur sur des clés différentes pourraient en perdre une ;
 * le risque est négligeable pour des préférences modifiées à la main.
 */
export async function PATCH(request: NextRequest) {
    try {
        const userId = request.headers.get("x-user-id");

        if (!userId) {
            return errorResponse("Non authentifié", undefined, 401);
        }

        const parsed = await parseSettingsBody(request);
        if (parsed.error) return parsed.error;

        const user = await prisma.user.findUnique({
            where: { user_id: userId },
            select: { settings: true }
        });

        if (!user) {
            return errorResponse("Utilisateur non trouvé", undefined, 404);
        }

        // Préférences existantes (vides si le champ est null ou mal formé), puis nouvelles clés par-dessus.
        const current = isPlainObject(user.settings) ? user.settings : {};
        const merged = { ...current, ...parsed.data };

        const updatedUser = await prisma.user.update({
            where: { user_id: userId },
            data: { settings: merged as Prisma.InputJsonObject },
            select: { settings: true }
        });

        return successResponse("Paramètres mis à jour", { settings: updatedUser.settings });
    } catch (error) {
        console.error("Erreur PATCH /api/user/settings:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}
