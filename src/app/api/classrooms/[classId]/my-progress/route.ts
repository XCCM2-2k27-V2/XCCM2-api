import { NextRequest } from "next/server";
import { successResponse, errorResponse, notFoundResponse, serverErrorResponse } from "@/utils/api-response";
import { loadClassAnalyticsData } from "@/lib/analytics/load-class-data";
import { computeStudentDetail } from "@/lib/analytics/student-detail";
import { clampTrendWeeks } from "@/lib/analytics/trends";

type RouteParams = { params: Promise<{ classId: string }> };

/**
 * @openapi
 * /api/classrooms/{classId}/my-progress:
 *   get:
 *     tags: [Classrooms]
 *     summary: Ma progression dans une classe (étudiant)
 *     description: >
 *       Le suivi de l'étudiant connecté : indicateurs comparés à la moyenne de la classe, évolution,
 *       maîtrise par notion, exercices et devoirs. Aucune donnée individuelle des autres étudiants.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: classId, required: true, schema: { type: string } }
 *       - { in: query, name: weeks, required: false, schema: { type: integer }, description: "4 à 52, 12 par défaut" }
 *     responses:
 *       200: { description: Progression de l'étudiant }
 *       403: { description: Non inscrit dans cette classe }
 *       404: { description: Classe non trouvée }
 */
export async function GET(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { classId } = await context.params;
        const data = await loadClassAnalyticsData(classId);
        if (!data) return notFoundResponse("Classe non trouvée");

        // Uniquement soi-même : l'identifiant vient du jeton, jamais de la requête
        const detail = computeStudentDetail(data.input, data.notionInfos, userId, {
            weeks: clampTrendWeeks(request.nextUrl.searchParams.get("weeks")),
        });
        if (!detail) return errorResponse("Vous n'êtes pas inscrit dans cette classe", undefined, 403);

        return successResponse("Progression générée", {
            classroom: { name: data.classroom.name, passThreshold: data.classroom.passThreshold },
            ...detail,
        });
    } catch (error) {
        console.error("Erreur ma progression:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}
