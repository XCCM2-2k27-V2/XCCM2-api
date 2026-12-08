import { describe, it, expect } from "vitest";
import { computeTrends, weekStartUTC, clampTrendWeeks } from "@/lib/analytics/trends";
import type { ClassAnalyticsInput } from "@/lib/analytics/class-analytics";

// Mercredi 9 décembre 2026, 12:00 UTC → semaine en cours : lundi 7 décembre
const NOW = new Date(Date.UTC(2026, 11, 9, 12));
const day = (d: number, h = 10) => new Date(Date.UTC(2026, 11, d, h)); // jour de décembre 2026

const student = (id: string) => ({
    enrolled_at: day(1),
    student: { user_id: id, firstname: id, lastname: "X", email: `${id}@x` },
});
const run = (partial: Partial<ClassAnalyticsInput>, weeks = 4) =>
    computeTrends(
        { enrollments: [student("s1"), student("s2")], exercises: [], submissions: [], classPassThreshold: null, ...partial },
        { weeks, now: NOW }
    );

describe("semaines", () => {
    it("commencent le lundi (UTC)", () => {
        expect(weekStartUTC(day(9)).toISOString().slice(0, 10)).toBe("2026-12-07");
        expect(weekStartUTC(day(7, 0)).toISOString().slice(0, 10)).toBe("2026-12-07");
        expect(weekStartUTC(day(6, 23)).toISOString().slice(0, 10)).toBe("2026-11-30");
    });

    it("se terminent par la semaine en cours", () => {
        expect(run({}).weeks).toEqual(["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"]);
    });

    it("bornent le nombre de semaines demandé", () => {
        expect(clampTrendWeeks("2")).toBe(4);
        expect(clampTrendWeeks("500")).toBe(52);
        expect(clampTrendWeeks(null)).toBe(12);
        expect(clampTrendWeeks("abc")).toBe(12);
    });
});

describe("indicateurs de la semaine", () => {
    it("répartit activité, tentatives, temps et remises dans la bonne semaine", () => {
        const t = run({
            exercises: [{ id: "e1", title: "E", type: "QCU", settings: { points: 20 } }],
            submissions: [
                { student_id: "s1", exercise_id: "e1", score: 5, submitted_at: day(1) }, // 25 %, semaine du 30/11
                { student_id: "s1", exercise_id: "e1", score: 15, submitted_at: day(8) }, // 75 %, semaine du 07/12
                { student_id: "s2", exercise_id: "e1", score: 20, submitted_at: day(9) }, // 100 %
            ],
            activities: [
                { student_id: "s2", type: "DOCUMENT_OPEN", notion_id: null, duration_s: 600, started_at: day(2), last_seen: day(2) },
            ],
            assignments: [{ id: "d1", title: "D", due_date: null, max_points: 20 }],
            assignmentSubmissions: [{ student_id: "s1", assignment_id: "d1", score: null, submitted_at: day(8) }],
        });
        const [, , w30, w07] = t.class;
        expect(w30).toMatchObject({ activeStudents: 2, exerciseAttempts: 1, avgAttemptPercent: 25, readingTimeS: 600, assignmentsSubmitted: 0 });
        expect(w07).toMatchObject({ activeStudents: 2, exerciseAttempts: 2, avgAttemptPercent: 87.5, assignmentsSubmitted: 1 });
        expect(t.class[0]).toMatchObject({ activeStudents: 0, exerciseAttempts: 0, avgAttemptPercent: null });
        expect(t.students.s1[3]).toMatchObject({ activeStudents: 1, exerciseAttempts: 1, assignmentsSubmitted: 1 });
    });

    it("ignore les étudiants non inscrits et l'activité hors période", () => {
        const t = run({
            exercises: [{ id: "e1", title: "E", type: "QCU", settings: {} }],
            submissions: [
                { student_id: "intrus", exercise_id: "e1", score: 10, submitted_at: day(8) },
                { student_id: "s1", exercise_id: "e1", score: 10, submitted_at: new Date(Date.UTC(2025, 0, 1)) },
            ],
        });
        expect(t.class.every((p) => p.exerciseAttempts === 0)).toBe(true);
    });
});

describe("indicateurs cumulés", () => {
    it("la réussite d'un exercice compte à partir de la semaine où elle a lieu, et reste acquise", () => {
        const t = run({
            exercises: [{ id: "e1", title: "E", type: "QCU", settings: {} }, { id: "e2", title: "F", type: "QCU", settings: {} }],
            submissions: [
                { student_id: "s1", exercise_id: "e1", score: 2, submitted_at: day(1) }, // échec
                { student_id: "s1", exercise_id: "e1", score: 8, submitted_at: day(8) }, // réussite la semaine du 07/12
                { student_id: "s1", exercise_id: "e1", score: 0, submitted_at: day(9) }, // un échec ensuite ne l'efface pas
            ],
        });
        // 2 étudiants × 2 exercices = 4 couples ; 1 réussi en fin de période
        expect(t.class.map((p) => p.completionRate)).toEqual([0, 0, 0, 25]);
        expect(t.students.s1.map((p) => p.completionRate)).toEqual([0, 0, 0, 50]);
    });

    it("une notion devient lue quand le temps cumulé atteint le seuil", () => {
        const visit = (d: number, duration_s: number) => ({
            student_id: "s1", type: "NOTION_READ" as const, notion_id: "n1", duration_s, started_at: day(d), last_seen: day(d),
        });
        const t = run({
            notionIds: ["n1", "n2"],
            activities: [visit(1, 6), visit(8, 6)], // 6 s puis 12 s cumulées : lue la semaine du 07/12
        });
        expect(t.students.s1.map((p) => p.readingCoverage)).toEqual([0, 0, 0, 50]);
        expect(t.class[3].readingCoverage).toBe(25); // 1 notion lue sur 2 étudiants × 2 notions
    });
});
