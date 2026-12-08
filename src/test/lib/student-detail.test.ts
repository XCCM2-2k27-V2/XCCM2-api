import { describe, it, expect } from "vitest";
import { computeStudentDetail } from "@/lib/analytics/student-detail";
import type { ClassAnalyticsInput } from "@/lib/analytics/class-analytics";
import type { NotionInfo } from "@/lib/analytics/notion-mastery";

const NOW = new Date(Date.UTC(2026, 11, 9, 12));
const day = (d: number) => new Date(Date.UTC(2026, 11, d, 10));
const student = (id: string) => ({ enrolled_at: day(1), student: { user_id: id, firstname: id.toUpperCase(), lastname: "X", email: `${id}@x` } });
const notion = (id: string, n: number): NotionInfo => ({ notion_id: id, name: `Notion ${id}`, position: `1.1.1.${n}`, partTitle: "P", chapterTitle: "C" });
const read = (student_id: string, notion_id: string, duration_s = 60) =>
    ({ student_id, type: "NOTION_READ" as const, notion_id, duration_s, started_at: day(7), last_seen: day(7) });

const input: ClassAnalyticsInput = {
    enrollments: [student("a"), student("b")],
    exercises: [
        { id: "e1", title: "E1", type: "QCU", settings: {}, notion_id: "n1" },
        { id: "e2", title: "E2", type: "QCU", settings: { points: 20 }, notion_id: "n2" },
        { id: "e3", title: "E3", type: "QCU", settings: {}, notion_id: null },
    ],
    submissions: [
        { student_id: "a", exercise_id: "e1", score: 3, submitted_at: day(7) },
        { student_id: "a", exercise_id: "e1", score: 8, submitted_at: day(8) }, // réussi, dernière = 80 %
        { student_id: "a", exercise_id: "e2", score: 2, submitted_at: day(8) },
        { student_id: "a", exercise_id: "e2", score: 4, submitted_at: day(8) },
        { student_id: "a", exercise_id: "e2", score: 6, submitted_at: day(8) }, // 3 échecs : échec répété
        { student_id: "b", exercise_id: "e1", score: 2, submitted_at: day(8) },
    ],
    classPassThreshold: null,
    notionIds: ["n1", "n2", "n3"],
    activities: [read("a", "n1"), read("a", "n2"), read("b", "n1", 5)],
    assignments: [
        { id: "d1", title: "Rendu", due_date: day(5), max_points: 20 },
        { id: "d2", title: "Oublié", due_date: day(6), max_points: null },
        { id: "d3", title: "À venir", due_date: day(20), max_points: null },
    ],
    assignmentSubmissions: [{ student_id: "a", assignment_id: "d1", score: 15, submitted_at: day(6) }],
};
const notions = [notion("n1", 1), notion("n2", 2), notion("n3", 3)];

describe("fiche étudiant", () => {
    const detail = computeStudentDetail(input, notions, "a", { weeks: 4, now: NOW })!;

    it("renvoie null pour un étudiant non inscrit", () => {
        expect(computeStudentDetail(input, notions, "intrus", { now: NOW })).toBeNull();
    });

    it("reprend les indicateurs du tableau de bord et les repères de la classe", () => {
        expect(detail.summary.student.user_id).toBe("a");
        expect(detail.summary.exercisesCompleted).toBe(1);
        expect(detail.classAverages.completionRate).toBe(17); // 1 couple réussi sur 2 × 3
        expect(detail.trends.student).toHaveLength(4);
        expect(detail.trends.class).toHaveLength(4);
    });

    it("donne le statut de chaque notion pour l'étudiant, avec les repères de la classe", () => {
        expect(detail.notions.map((n) => [n.notionId, n.status])).toEqual([
            ["n1", "mastered"],
            ["n2", "struggling"],
            ["n3", "unread"],
        ]);
        expect(detail.notions[0]).toMatchObject({ read: true, passed: 1, avgPercent: 80, classReadingRate: 50, classSuccessRate: 50 });
    });

    it("détaille chaque exercice : meilleure et dernière tentative, échec répété, exercice non tenté", () => {
        const [e1, e2, e3] = detail.exercises;
        expect(e1).toMatchObject({ attempts: 2, bestPercent: 80, latestPercent: 80, passed: true, notionName: "Notion n1" });
        expect(e2).toMatchObject({ attempts: 3, bestPercent: 30, passed: false, repeatedFailure: true, maxPoints: 20 });
        expect(e3).toMatchObject({ attempts: 0, passed: null, notionName: null });
    });

    it("classe les devoirs : noté, non rendu après l'échéance, à venir", () => {
        expect(detail.assignments.map((a) => [a.title, a.status, a.percent])).toEqual([
            ["Rendu", "graded", 75],
            ["Oublié", "missing", null],
            ["À venir", "todo", null],
        ]);
        expect(detail.assignments[0]).toMatchObject({ late: true, passed: true });
    });

    it("produit des constats propres à l'étudiant", () => {
        const titles = detail.insights.map((i) => i.title);
        expect(titles).toEqual([
            "Échec répété sur 1 exercice(s)",
            "1 notion(s) en difficulté",
            "1 devoir(s) non rendu(s)",
            "1 notion(s) jamais ouverte(s)",
        ]);
    });

    it("signale l'absence totale d'activité", () => {
        const idle = computeStudentDetail({ ...input, enrollments: [...input.enrollments, student("c")] }, notions, "c", { now: NOW })!;
        expect(idle.insights[0].title).toBe("Aucune activité");
    });
});
