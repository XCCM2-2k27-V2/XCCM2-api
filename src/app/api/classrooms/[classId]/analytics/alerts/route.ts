import { NextRequest, NextResponse } from "next/server";
import { successResponse, errorResponse, notFoundResponse, serverErrorResponse } from "@/utils/api-response";
import { loadClassAnalyticsData } from "@/lib/analytics/load-class-data";
import { buildAlertNotifications, detectDropoutRisks, sendAlertNotifications } from "@/lib/analytics/dropout";

type RouteParams = { params: Promise<{ classId: string }> };

type ClassData = NonNullable<Awaited<ReturnType<typeof loadClassAnalyticsData>>>;

/** Données de la classe pour son professeur, ou la réponse d'erreur à renvoyer. */
async function loadForTeacher(
    request: NextRequest,
    context: RouteParams
): Promise<{ error: NextResponse } | { classId: string; data: ClassData }> {
    const userId = request.headers.get("x-user-id");
    if (!userId) return { error: errorResponse("Utilisateur non authentifié", undefined, 401) };
    const { classId } = await context.params;
    const data = await loadClassAnalyticsData(classId);
    if (!data) return { error: notFoundResponse("Classe non trouvée") };
    if (data.teacherId !== userId) return { error: errorResponse("Accès réservé au professeur de cette classe", undefined, 403) };
    return { classId, data };
}

/**
 * @openapi
 * /api/classrooms/{classId}/analytics/alerts:
 *   get:
 *     tags: [Classrooms]
 *     summary: Aperçu des étudiants à risque de décrochage
 *     description: >
 *       À risque : inactif depuis 14 jours (ou jamais actif 7 jours après l'inscription), ou au moins deux
 *       signaux parmi moyenne sous le seuil, échec répété et devoir non rendu. N'envoie rien.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: classId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Liste des étudiants à risque }
 *       403: { description: Accès réservé au professeur de la classe }
 *   post:
 *     tags: [Classrooms]
 *     summary: Envoyer les alertes de décrochage en notifications
 *     description: >
 *       Une notification par étudiant à risque pour le professeur ; si remindStudents, un rappel à chaque
 *       étudiant inactif. Une même alerte n'est pas renvoyée avant 7 jours.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: classId, required: true, schema: { type: string } }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               remindStudents: { type: boolean, default: false }
 *     responses:
 *       200: { description: Alertes envoyées (et alertes ignorées car déjà envoyées récemment) }
 */
export async function GET(request: NextRequest, context: RouteParams) {
    try {
        const loaded = await loadForTeacher(request, context);
        if ("error" in loaded) return loaded.error;
        return successResponse("Étudiants à risque", { risks: detectDropoutRisks(loaded.data.input) });
    } catch (error) {
        console.error("Erreur alertes de décrochage:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}

export async function POST(request: NextRequest, context: RouteParams) {
    try {
        const loaded = await loadForTeacher(request, context);
        if ("error" in loaded) return loaded.error;
        const body = await request.json().catch(() => ({}));
        const remindStudents = body?.remindStudents === true;

        const { classId, data } = loaded;
        const risks = detectDropoutRisks(data.input);
        const notifications = buildAlertNotifications(
            risks,
            { id: classId, name: data.classroom.name, teacherId: data.teacherId },
            { remindStudents }
        );
        const { created, skipped } = await sendAlertNotifications(notifications);
        return successResponse("Alertes de décrochage traitées", {
            risks,
            sent: {
                teacher: created.filter((n) => n.type === "DROPOUT_ALERT").length,
                students: created.filter((n) => n.type === "DROPOUT_REMINDER").length,
            },
            skipped,
        });
    } catch (error) {
        console.error("Erreur envoi alertes de décrochage:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}
