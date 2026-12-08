import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: { notification: { findMany: vi.fn(), createMany: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));

import { buildAlertNotifications, detectDropoutRisks, sendAlertNotifications } from "@/lib/analytics/dropout";
import type { ClassAnalyticsInput } from "@/lib/analytics/class-analytics";

const NOW = new Date(Date.UTC(2026, 11, 30, 12));
const day = (d: number) => new Date(Date.UTC(2026, 11, d, 10));
const student = (id: string, enrolled = day(1)) => ({
    enrolled_at: enrolled, student: { user_id: id, firstname: id.toUpperCase(), lastname: "X", email: `${id}@x` },
});
const sub = (student_id: string, exercise_id: string, score: number, d: number) => ({ student_id, exercise_id, score, submitted_at: day(d) });

const input: ClassAnalyticsInput = {
    enrollments: [student("actif"), student("inactif"), student("jamais"), student("nouveau", day(27)), student("fragile")],
    exercises: [
        { id: "e1", title: "E1", type: "QCU", settings: {} },
        { id: "e2", title: "E2", type: "QCU", settings: {} },
    ],
    submissions: [
        sub("actif", "e1", 9, 29),
        sub("inactif", "e1", 9, 10), // dernière activité il y a 20 jours
        // fragile : actif, 2 exercices notés sous le seuil + 3 échecs sur e2 → 2 signaux
        sub("fragile", "e1", 2, 28), sub("fragile", "e2", 1, 28), sub("fragile", "e2", 2, 29), sub("fragile", "e2", 3, 29),
    ],
    classPassThreshold: null,
    assignments: [{ id: "d1", title: "D", due_date: day(20), max_points: 20 }],
    assignmentSubmissions: ["actif", "inactif", "jamais", "nouveau", "fragile"].filter((s) => !["jamais", "fragile", "nouveau"].includes(s))
        .map((s) => ({ student_id: s, assignment_id: "d1", score: 15, submitted_at: day(10) })),
};

describe("détection du décrochage", () => {
    const risks = detectDropoutRisks(input, NOW);
    const byId = Object.fromEntries(risks.map((r) => [r.studentId, r]));

    it("repère l'inactivité, l'absence totale d'activité et le cumul de signaux, sans signaler les autres", () => {
        expect(Object.keys(byId).sort()).toEqual(["fragile", "inactif", "jamais"]);
        expect(byId.inactif.signals).toEqual(["inactive"]);
        expect(byId.inactif.reasons).toBe("inactif depuis 20 jours");
        expect(byId.jamais.signals).toEqual(["never_active", "missing_assignment"]);
        expect(byId.fragile.signals).toEqual(["below_threshold", "repeated_failure", "missing_assignment"]);
    });

    it("laisse un délai aux nouveaux inscrits et ne signale pas un seul signal isolé", () => {
        expect(byId.nouveau).toBeUndefined(); // inscrit il y a 3 jours, jamais actif : pas encore d'alerte
        const oneSignal = detectDropoutRisks({ ...input, assignments: [], assignmentSubmissions: [], submissions: [sub("actif", "e1", 2, 29), sub("actif", "e2", 2, 29)], enrollments: [student("actif")] }, NOW);
        expect(oneSignal).toEqual([]); // seulement « sous le seuil »
    });
});

describe("notifications", () => {
    const risks = detectDropoutRisks(input, NOW);
    const classroom = { id: "c1", name: "Algo", teacherId: "prof" };

    it("une alerte par étudiant pour l'enseignant, un rappel seulement aux inactifs si demandé", () => {
        const without = buildAlertNotifications(risks, classroom, { remindStudents: false });
        expect(without.map((n) => [n.user_id, n.type])).toEqual(
            risks.map((r) => ["prof", "DROPOUT_ALERT"])
        );
        expect(without[0].link).toMatch(/^\/classrooms\/c1\/analytics\//);

        const withReminders = buildAlertNotifications(risks, classroom, { remindStudents: true });
        const reminders = withReminders.filter((n) => n.type === "DROPOUT_REMINDER");
        expect(reminders.map((n) => n.user_id).sort()).toEqual(["inactif", "jamais"]); // pas « fragile », qui est actif
        expect(reminders.find((n) => n.user_id === "inactif")?.message).toMatch(/20 jours/);
    });

    beforeEach(() => {
        mockPrisma.notification.findMany.mockReset();
        mockPrisma.notification.createMany.mockReset();
    });

    it("n'envoie pas deux fois la même alerte dans la semaine", async () => {
        const notifications = buildAlertNotifications(risks, classroom, { remindStudents: false });
        mockPrisma.notification.findMany.mockResolvedValue([
            { user_id: "prof", type: "DROPOUT_ALERT", link: notifications[0].link },
        ]);
        const { created, skipped } = await sendAlertNotifications(notifications, NOW);
        expect(skipped).toBe(1);
        expect(created).toHaveLength(notifications.length - 1);
        expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({ data: created });
        const since = mockPrisma.notification.findMany.mock.calls[0][0].where.created_at.gte as Date;
        expect(NOW.getTime() - since.getTime()).toBe(7 * 86400000);
    });
});
