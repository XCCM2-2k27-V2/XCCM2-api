import { describe, it, expect } from "vitest";
import { computeClassAnalytics, type ClassAnalyticsInput } from "@/lib/analytics/class-analytics";

const student = (id: string) => ({
    enrolled_at: new Date(2026, 10, 1),
    student: { user_id: id, firstname: id.toUpperCase(), lastname: "X", email: `${id}@x` },
});
const exercise = (id: string, settings: unknown = {}) => ({ id, title: `Exo ${id}`, type: "QCU", settings });
let minute = 0;
const sub = (student_id: string, exercise_id: string, score: number | null) => ({
    student_id,
    exercise_id,
    score,
    submitted_at: new Date(2026, 11, 1, 10, minute++),
});

const run = (partial: Partial<ClassAnalyticsInput>) =>
    computeClassAnalytics({ enrollments: [], exercises: [], submissions: [], classPassThreshold: null, ...partial });

describe("corrections des calculs relevés dans l'étude", () => {
    it("ramène les scores au barème : 15/20 et 5/10 ne se moyennent plus en points bruts", () => {
        const a = run({
            enrollments: [student("s1")],
            exercises: [exercise("e20", { points: 20 }), exercise("e10", { points: 10 })],
            submissions: [sub("s1", "e20", 15), sub("s1", "e10", 5)],
        });
        // Ancien calcul : (15 + 5) / 2 = 10 « sur 10 ». Nouveau : (75 % + 50 %) / 2.
        expect(a.overview.avgPercent).toBe(62.5);
        expect(a.students[0].avgPercent).toBe(62.5);
    });

    it("« réussi » ne signifie plus score > 0", () => {
        const a = run({
            enrollments: [student("s1")],
            exercises: [exercise("e1")],
            submissions: [sub("s1", "e1", 1)], // 1/10
        });
        expect(a.students[0].exercisesCompleted).toBe(0);
        expect(a.students[0].progress).toBe(0);
        expect(a.exercises[0].successRate).toBe(0);
    });

    it("la complétion ne dépasse plus 100 % avec des tentatives répétées", () => {
        const a = run({
            enrollments: [student("s1")],
            exercises: [exercise("e1")],
            submissions: [sub("s1", "e1", 10), sub("s1", "e1", 10), sub("s1", "e1", 10)],
        });
        // Ancien calcul : 3 soumissions correctes / (1 × 1) = 300 %.
        expect(a.overview.completionRate).toBe(100);
    });

    it("retient la meilleure tentative : réessayer ne pénalise plus", () => {
        const a = run({
            enrollments: [student("s1")],
            exercises: [exercise("e1")],
            submissions: [sub("s1", "e1", 0), sub("s1", "e1", 2), sub("s1", "e1", 9)],
        });
        expect(a.students[0].avgPercent).toBe(90);
        expect(a.students[0].exercisesCompleted).toBe(1);
        expect(a.students[0].totalSubmissions).toBe(3);
        expect(a.exercises[0].avgAttempts).toBe(3);
    });

    it("le taux de réussite d'un exercice se calcule par étudiant, pas par soumission", () => {
        const a = run({
            enrollments: [student("s1"), student("s2")],
            exercises: [exercise("e1")],
            // s1 échoue 4 fois, s2 réussit une fois : 1 étudiant sur 2 = 50 % (ancien : 1/5 = 20 %)
            submissions: [sub("s1", "e1", 0), sub("s1", "e1", 1), sub("s1", "e1", 2), sub("s1", "e1", 3), sub("s2", "e1", 8)],
        });
        expect(a.exercises[0].successRate).toBe(50);
    });

    it("compte à part les réponses en attente de correction", () => {
        const a = run({
            enrollments: [student("s1"), student("s2")],
            exercises: [exercise("e1")],
            submissions: [sub("s1", "e1", null), sub("s2", "e1", 8)],
        });
        expect(a.overview.pendingReviews).toBe(1);
        expect(a.students.find((s) => s.student.user_id === "s1")!.pendingReviews).toBe(1);
        expect(a.overview.avgPercent).toBe(80); // la réponse non notée ne fausse pas la moyenne
        expect(a.insights.some((i) => i.title.includes("en attente de correction"))).toBe(true);
    });

    it("applique le seuil de la classe puis celui de l'exercice", () => {
        const input = {
            enrollments: [student("s1")],
            exercises: [exercise("e1"), exercise("e2", { passThreshold: 90 })],
            submissions: [sub("s1", "e1", 6), sub("s1", "e2", 8)],
        };
        const defaut = run(input); // seuil 50 % : e1 (60 %) et e2 (80 % < 90 %)
        expect(defaut.students[0].exercisesCompleted).toBe(1);
        const exigeant = run({ ...input, classPassThreshold: 70 }); // e1 (60 % < 70 %)
        expect(exigeant.students[0].exercisesCompleted).toBe(0);
        expect(exigeant.overview.passThreshold).toBe(70);
    });

    it("la distribution des scores est en % du barème", () => {
        const a = run({
            enrollments: [student("s1"), student("s2"), student("s3"), student("s4")],
            exercises: [exercise("e1", { points: 20 })],
            submissions: [sub("s1", "e1", 18), sub("s2", "e1", 12), sub("s3", "e1", 6), sub("s4", "e1", 2)],
        });
        // 90 %, 60 %, 30 %, 10 % avec seuil 50 %
        expect(a.overview.scoreDistribution).toEqual({ excellent: 1, good: 1, struggling: 1, failing: 1 });
    });

    it("ignore les soumissions d'étudiants non inscrits ou d'exercices inconnus", () => {
        const a = run({
            enrollments: [student("s1")],
            exercises: [exercise("e1")],
            submissions: [sub("s1", "e1", 10), sub("intrus", "e1", 0), sub("s1", "autre", 0)],
        });
        expect(a.overview.totalSubmissions).toBe(1);
        expect(a.exercises[0].studentsAttempted).toBe(1);
    });
});

describe("constats", () => {
    it("signale les échecs répétés", () => {
        const a = run({
            enrollments: [student("s1")],
            exercises: [exercise("e1")],
            submissions: [sub("s1", "e1", 1), sub("s1", "e1", 2), sub("s1", "e1", 3)],
        });
        expect(a.students[0].repeatedFailures).toBe(1);
        expect(a.insights.some((i) => i.title.includes("échec répété"))).toBe(true);
    });

    it("signale les étudiants sous le seuil en %", () => {
        const a = run({
            enrollments: [student("s1")],
            exercises: [exercise("a", { points: 20 }), exercise("b", { points: 20 }), exercise("c", { points: 20 })],
            submissions: [sub("s1", "a", 6), sub("s1", "b", 6), sub("s1", "c", 6)], // 30 %
        });
        const alert = a.insights.find((i) => i.title.includes("sous le seuil"));
        expect(alert?.description).toContain("30 %");
        expect(alert?.description).toContain("S1 (30 %) a une moyenne");
    });

    it("ne mentionne plus l'IA ni de note sur 10", () => {
        const a = run({
            enrollments: [student("s1"), student("s2")],
            exercises: [exercise("e1")],
            submissions: [sub("s1", "e1", 10), sub("s2", "e1", 10)],
        });
        const text = a.insights.map((i) => i.title + i.description).join(" ");
        expect(text).not.toMatch(/\/10|IA/);
    });

    it("classe vide : aucun calcul ne divise par zéro", () => {
        const a = run({});
        expect(a.overview).toMatchObject({ completionRate: 0, avgPercent: null, pendingReviews: 0 });
        expect(a.insights).toEqual([]);
    });
});

describe("lecture", () => {
    const at = (min: number) => new Date(2026, 11, 1, 10, min);
    const read = (student_id: string, notion_id: string, duration_s: number, min = 0) => ({
        student_id, type: "NOTION_READ" as const, notion_id, duration_s, last_seen: at(min),
    });
    const open = (student_id: string, duration_s: number, min = 0) => ({
        student_id, type: "DOCUMENT_OPEN" as const, notion_id: null, duration_s, last_seen: at(min),
    });

    it("compte les notions lues, la couverture et le temps passé", () => {
        const a = run({
            enrollments: [student("s1"), student("s2")],
            notionIds: ["n1", "n2", "n3", "n4"],
            activities: [
                read("s1", "n1", 60), read("s1", "n2", 4), read("s1", "n2", 8), // n2 : 12 s cumulées → lue
                read("s1", "n3", 5), // survol → non lue
                open("s1", 300, 5),
            ],
        });
        const s1 = a.students.find((s) => s.student.user_id === "s1")!;
        expect(s1.reading).toMatchObject({ notionsRead: 2, totalNotions: 4, coverage: 50, timeSpentS: 300 });
        expect(s1.reading.lastReadAt).toEqual(at(5));
        expect(s1.lastActivity).toEqual(at(5));
        expect(a.overview.reading).toMatchObject({ totalNotions: 4, avgCoverage: 25, totalTimeSpentS: 300, avgTimeSpentS: 150, activeReaders: 1 });
    });

    it("ignore les notions hors des cours de la classe et les étudiants non inscrits", () => {
        const a = run({
            enrollments: [student("s1")],
            notionIds: ["n1"],
            activities: [read("s1", "autre", 60), read("intrus", "n1", 60)],
        });
        expect(a.students[0].reading.notionsRead).toBe(0);
        expect(a.overview.reading.activeReaders).toBe(0);
    });

    it("un étudiant qui a seulement lu n'est plus « sans activité »", () => {
        const a = run({
            enrollments: [student("s1"), student("s2")],
            notionIds: ["n1"],
            activities: [read("s1", "n1", 60)],
        });
        const alert = a.insights.find((i) => i.title.includes("sans aucune activité"));
        expect(alert?.title).toContain("1 étudiant");
        expect(alert?.description).toContain("S2");
        expect(alert?.description).not.toContain("S1");
    });
});

describe("devoirs", () => {
    const NOW = new Date(2026, 11, 10);
    const assignment = (id: string, max_points: number | null, due_date: Date | null = null) => ({ id, title: `Devoir ${id}`, max_points, due_date });
    const remise = (student_id: string, assignment_id: string, score: number | null) => ({
        student_id, assignment_id, score, submitted_at: new Date(2026, 11, 5),
    });

    it("ramène les notes au barème du devoir (20 par défaut)", () => {
        const a = run({
            now: NOW,
            enrollments: [student("s1")],
            assignments: [assignment("d1", null), assignment("d2", 40)],
            assignmentSubmissions: [remise("s1", "d1", 15), remise("s1", "d2", 10)], // 75 % et 25 %
        });
        expect(a.students[0].assignments).toMatchObject({ total: 2, submitted: 2, graded: 2, passed: 1, avgPercent: 50 });
        expect(a.assignments.find((d) => d.id === "d2")).toMatchObject({ maxPoints: 40, avgPercent: 25, successRate: 0 });
    });

    it("distingue les devoirs à corriger et les devoirs non rendus après l'échéance", () => {
        const a = run({
            now: NOW,
            enrollments: [student("s1"), student("s2")],
            assignments: [assignment("passe", 20, new Date(2026, 11, 1)), assignment("futur", 20, new Date(2026, 11, 20))],
            assignmentSubmissions: [remise("s1", "passe", null)],
        });
        const s2 = a.students.find((s) => s.student.user_id === "s2")!;
        expect(s2.assignments.missing).toBe(1); // « futur » n'est pas encore en retard
        expect(a.students.find((s) => s.student.user_id === "s1")!.assignments.pending).toBe(1);
        expect(a.overview.assignments).toMatchObject({ total: 2, submissionRate: 25, pending: 1, missing: 1, avgPercent: null });
        expect(a.insights.some((i) => i.title === "1 devoir non rendu après l'échéance")).toBe(true);
        expect(a.insights.some((i) => i.title === "1 devoir à corriger")).toBe(true);
    });

    it("la remise d'un devoir compte comme activité", () => {
        const a = run({
            now: NOW,
            enrollments: [student("s1")],
            assignments: [assignment("d1", 20)],
            assignmentSubmissions: [remise("s1", "d1", 12)],
        });
        expect(a.students[0].lastActivity).toEqual(new Date(2026, 11, 5));
        expect(a.insights.some((i) => i.title.includes("sans aucune activité"))).toBe(false);
    });
});
