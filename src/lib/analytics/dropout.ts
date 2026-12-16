/**
 * @fileoverview Alertes de décrochage : détection (fonction pure) et envoi en notifications (avec anti-doublon).
 *
 * Un étudiant est « à risque » s'il est inactif (aucune activité depuis INACTIVITY_DAYS jours, ou jamais
 * actif plus de NEVER_ACTIVE_GRACE_DAYS jours après son inscription), ou s'il cumule au moins deux signaux
 * parmi : moyenne sous le seuil (avec au moins MIN_GRADED_FOR_BELOW exercices notés), échec répété,
 * devoir non rendu après l'échéance.
 */

import prisma from "@/lib/prisma";
import { computeClassAnalytics, type ClassAnalyticsInput } from "./class-analytics";
import { FRONT_PAGES } from "@/lib/routes";

export const INACTIVITY_DAYS = 14;
export const NEVER_ACTIVE_GRACE_DAYS = 7;
export const MIN_GRADED_FOR_BELOW = 2;
export const MIN_SIGNALS = 2;
/** Une même alerte n'est pas renvoyée avant ce délai. */
export const ALERT_COOLDOWN_DAYS = 7;

export const DROPOUT_ALERT = "DROPOUT_ALERT";
export const DROPOUT_REMINDER = "DROPOUT_REMINDER";

const DAY_MS = 86400000;

export type DropoutSignal = "inactive" | "never_active" | "below_threshold" | "repeated_failure" | "missing_assignment";

export interface DropoutRisk {
    studentId: string;
    name: string;
    signals: DropoutSignal[];
    /** Jours depuis la dernière activité (null si jamais actif). */
    inactiveDays: number | null;
    /** Résumé lisible des raisons, ex. « inactif depuis 16 jours, 1 devoir non rendu ». */
    reasons: string;
}

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;

export function detectDropoutRisks(input: ClassAnalyticsInput, now: Date = new Date()): DropoutRisk[] {
    const analytics = computeClassAnalytics({ ...input, now });
    const threshold = analytics.overview.passThreshold;
    const risks: DropoutRisk[] = [];

    for (const s of analytics.students) {
        const signals: DropoutSignal[] = [];
        const reasons: string[] = [];
        const inactiveDays = s.lastActivity ? Math.floor((now.getTime() - s.lastActivity.getTime()) / DAY_MS) : null;
        const enrolledDays = Math.floor((now.getTime() - new Date(s.enrolled_at).getTime()) / DAY_MS);

        if (inactiveDays === null) {
            if (enrolledDays >= NEVER_ACTIVE_GRACE_DAYS) {
                signals.push("never_active");
                reasons.push(`aucune activité depuis l'inscription (${plural(enrolledDays, "jour")})`);
            }
        } else if (inactiveDays >= INACTIVITY_DAYS) {
            signals.push("inactive");
            reasons.push(`inactif depuis ${plural(inactiveDays, "jour")}`);
        }

        const graded = s.exercisesAttempted - s.pendingReviews;
        if (s.avgPercent !== null && s.avgPercent < threshold && graded >= MIN_GRADED_FOR_BELOW) {
            signals.push("below_threshold");
            reasons.push(`moyenne de ${s.avgPercent.toLocaleString("fr-FR")} % (seuil ${threshold} %)`);
        }
        if (s.repeatedFailures > 0) {
            signals.push("repeated_failure");
            reasons.push(`échec répété sur ${plural(s.repeatedFailures, "exercice")}`);
        }
        if (s.assignments.missing > 0) {
            signals.push("missing_assignment");
            reasons.push(`${plural(s.assignments.missing, "devoir")} non rendu${s.assignments.missing > 1 ? "s" : ""}`);
        }

        const disengaged = signals.includes("inactive") || signals.includes("never_active");
        if (disengaged || signals.length >= MIN_SIGNALS) {
            risks.push({
                studentId: s.student.user_id,
                name: `${s.student.firstname} ${s.student.lastname}`.trim(),
                signals,
                inactiveDays,
                reasons: reasons.join(", "),
            });
        }
    }
    return risks;
}

export interface AlertNotification {
    user_id: string;
    type: typeof DROPOUT_ALERT | typeof DROPOUT_REMINDER;
    message: string;
    link: string;
}

/** Notifications à envoyer : une par étudiant à risque pour l'enseignant, un rappel à l'étudiant inactif. */
export function buildAlertNotifications(
    risks: DropoutRisk[],
    classroom: { id: string; name: string; teacherId: string },
    options: { remindStudents: boolean }
): AlertNotification[] {
    const notifications: AlertNotification[] = [];
    for (const risk of risks) {
        notifications.push({
            user_id: classroom.teacherId,
            type: DROPOUT_ALERT,
            message: `Risque de décrochage dans « ${classroom.name} » : ${risk.name} — ${risk.reasons}.`,
            link: FRONT_PAGES.classroomStudent(classroom.id, risk.studentId),
        });
        const disengaged = risk.signals.includes("inactive") || risk.signals.includes("never_active");
        if (options.remindStudents && disengaged) {
            notifications.push({
                user_id: risk.studentId,
                type: DROPOUT_REMINDER,
                message: risk.inactiveDays === null
                    ? `Vous n'avez pas encore commencé « ${classroom.name} ». Votre progression vous attend !`
                    : `Cela fait ${plural(risk.inactiveDays, "jour")} que vous n'avez rien fait dans « ${classroom.name} ». Reprenez là où vous en étiez !`,
                link: FRONT_PAGES.classroomProgress(classroom.id),
            });
        }
    }
    return notifications;
}

/**
 * Enregistre les notifications, sauf celles déjà envoyées (même destinataire, même type, même lien)
 * depuis moins de ALERT_COOLDOWN_DAYS jours.
 */
export async function sendAlertNotifications(
    notifications: AlertNotification[],
    now: Date = new Date()
): Promise<{ created: AlertNotification[]; skipped: number }> {
    if (notifications.length === 0) return { created: [], skipped: 0 };
    const recent = await prisma.notification.findMany({
        where: {
            user_id: { in: [...new Set(notifications.map((n) => n.user_id))] },
            type: { in: [DROPOUT_ALERT, DROPOUT_REMINDER] },
            created_at: { gte: new Date(now.getTime() - ALERT_COOLDOWN_DAYS * DAY_MS) },
        },
        select: { user_id: true, type: true, link: true },
    });
    const already = new Set(recent.map((n) => `${n.user_id}|${n.type}|${n.link}`));
    const created = notifications.filter((n) => !already.has(`${n.user_id}|${n.type}|${n.link}`));
    if (created.length > 0) await prisma.notification.createMany({ data: created });
    return { created, skipped: notifications.length - created.length };
}
