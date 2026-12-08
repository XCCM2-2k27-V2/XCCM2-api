import { NextRequest } from "next/server";
import { timingSafeEqual } from "crypto";
import prisma from "@/lib/prisma";
import { successResponse, errorResponse, serverErrorResponse } from "@/utils/api-response";
import { loadClassAnalyticsData } from "@/lib/analytics/load-class-data";
import { buildAlertNotifications, detectDropoutRisks, sendAlertNotifications } from "@/lib/analytics/dropout";

/** Compare le jeton reçu au secret en temps constant. */
function isAuthorized(request: NextRequest, secret: string): boolean {
    const received = Buffer.from(request.headers.get("authorization") ?? "");
    const expected = Buffer.from(`Bearer ${secret}`);
    return received.length === expected.length && timingSafeEqual(received, expected);
}

/**
 * @openapi
 * /api/cron/dropout-alerts:
 *   post:
 *     tags: [Classrooms]
 *     summary: Alertes de décrochage pour toutes les classes (tâche planifiée)
 *     description: >
 *       À appeler une fois par jour par un planificateur (cron), avec l'en-tête
 *       « Authorization: Bearer CRON_SECRET ». Refusé si CRON_SECRET n'est pas configuré.
 *       Rappels aux étudiants inactifs sauf si DROPOUT_REMIND_STUDENTS=false.
 *     responses:
 *       200: { description: Bilan par classe }
 *       401: { description: Secret absent ou invalide }
 *       503: { description: CRON_SECRET non configuré }
 */
export async function POST(request: NextRequest) {
    const secret = process.env.CRON_SECRET;
    if (!secret) return errorResponse("Tâche planifiée désactivée (CRON_SECRET non configuré)", undefined, 503);
    if (!isAuthorized(request, secret)) return errorResponse("Non autorisé", undefined, 401);

    try {
        const remindStudents = process.env.DROPOUT_REMIND_STUDENTS !== "false";
        const classrooms = await prisma.classroom.findMany({
            where: { enrollments: { some: {} } },
            select: { id: true },
        });

        const report: { classId: string; risks: number; sent: number; skipped: number }[] = [];
        for (const { id } of classrooms) {
            const data = await loadClassAnalyticsData(id);
            if (!data) continue;
            const risks = detectDropoutRisks(data.input);
            const notifications = buildAlertNotifications(
                risks,
                { id, name: data.classroom.name, teacherId: data.teacherId },
                { remindStudents }
            );
            const { created, skipped } = await sendAlertNotifications(notifications);
            report.push({ classId: id, risks: risks.length, sent: created.length, skipped });
        }
        return successResponse("Alertes de décrochage traitées", {
            classrooms: report.length,
            sent: report.reduce((n, r) => n + r.sent, 0),
            report,
        });
    } catch (error) {
        console.error("Erreur tâche alertes de décrochage:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}
