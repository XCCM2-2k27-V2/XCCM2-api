import { NextRequest } from "next/server";
import {
    successResponse,
    errorResponse,
    notFoundResponse,
    serverErrorResponse,
} from "@/utils/api-response";
import { computeClassAnalytics } from "@/lib/analytics/class-analytics";
import { computeTrends, clampTrendWeeks } from "@/lib/analytics/trends";
import { computeNotionMastery, notionInsight } from "@/lib/analytics/notion-mastery";
import { loadClassAnalyticsData } from "@/lib/analytics/load-class-data";

type RouteParams = {
    params: Promise<{ classId: string }>;
};

/**
 * @openapi
 * /api/classrooms/{classId}/analytics:
 *   get:
 *     tags:
 *       - Classrooms
 *     summary: Obtenir les statistiques d'une classe
 *     description: >
 *       Progression des étudiants (exercices, lecture des notions, devoirs), résultats par exercice
 *       et par devoir, et constats automatiques (règles fixes).
 *       Les scores sont exprimés en pourcentage du barème de chaque exercice ; un exercice est
 *       réussi si la meilleure tentative atteint le seuil de réussite (exercice, sinon classe,
 *       sinon 50 %). Les taux sont calculés par couple (étudiant, exercice).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: classId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: weeks
 *         required: false
 *         description: Nombre de semaines de l'évolution (4 à 52, 12 par défaut)
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Statistiques générées avec succès
 *       403:
 *         description: Accès réservé au professeur de la classe
 *       404:
 *         description: Classe non trouvée
 */
export async function GET(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { classId } = await context.params;

        const data = await loadClassAnalyticsData(classId);
        if (!data) return notFoundResponse("Classe non trouvée");
        if (data.teacherId !== userId) {
            return errorResponse("Accès réservé au professeur de cette classe", undefined, 403);
        }
        const { input, notionInfos } = data;

        // Calculs (règles de scoring.ts), évolution hebdomadaire et maîtrise par notion
        const analytics = computeClassAnalytics(input);
        const trends = computeTrends(input, { weeks: clampTrendWeeks(request.nextUrl.searchParams.get("weeks")) });

        const notions = computeNotionMastery(input, notionInfos);
        const notionAlert = notionInsight(notions);
        if (notionAlert) {
            // Placé juste après la dernière alerte existante
            const lastWarning = analytics.insights.map((i) => i.type).lastIndexOf("warning");
            analytics.insights.splice(lastWarning + 1, 0, notionAlert);
        }

        return successResponse("Analytics générées", { classroom: data.classroom, ...analytics, trends, notions });
    } catch (error) {
        console.error("Erreur analytics:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}
