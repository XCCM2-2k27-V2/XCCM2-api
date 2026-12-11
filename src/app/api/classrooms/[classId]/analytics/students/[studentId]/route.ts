import { NextRequest } from "next/server";
import { successResponse, errorResponse, notFoundResponse, serverErrorResponse } from "@/utils/api-response";
import { loadClassAnalyticsData } from "@/lib/analytics/load-class-data";
import { computeStudentDetail } from "@/lib/analytics/student-detail";
import { clampTrendWeeks } from "@/lib/analytics/trends";

type RouteParams = {
    params: Promise<{ classId: string; studentId: string }>;
};

/**
 * @openapi
 * /api/classrooms/{classId}/analytics/students/{studentId}:
 *   get:
 *     tags:
 *       - Classrooms
 *     summary: Fiche de suivi d'un étudiant
 *     description: >
 *       Situation d'un étudiant inscrit, comparée à la classe : indicateurs, évolution hebdomadaire,
 *       maîtrise notion par notion, exercices (meilleure et dernière tentative) et devoirs.
 *       Mêmes règles de calcul que le tableau de bord de la classe.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: classId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: studentId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: weeks
 *         required: false
 *         description: Nombre de semaines de l'évolution (4 à 52, 12 par défaut)
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Fiche générée
 *       403:
 *         description: Accès réservé au professeur de la classe
 *       404:
 *         description: Classe non trouvée ou étudiant non inscrit
 */
export async function GET(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { classId, studentId } = await context.params;

        const data = await loadClassAnalyticsData(classId);
        if (!data) return notFoundResponse("Classe non trouvée");
        if (data.teacherId !== userId) {
            return errorResponse("Accès réservé au professeur de cette classe", undefined, 403);
        }

        const detail = computeStudentDetail(data.input, data.notionInfos, studentId, {
            weeks: clampTrendWeeks(request.nextUrl.searchParams.get("weeks")),
        });
        if (!detail) return notFoundResponse("Étudiant non inscrit dans cette classe");

        return successResponse("Fiche étudiant générée", { classroom: data.classroom, ...detail });
    } catch (error) {
        console.error("Erreur fiche étudiant:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}
