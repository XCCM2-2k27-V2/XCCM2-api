import { describe, it, expect } from "vitest";
import { computeNotionMastery, notionInsight, type NotionInfo } from "@/lib/analytics/notion-mastery";
import type { AnalyticsActivity, AnalyticsSubmission, ClassAnalyticsInput } from "@/lib/analytics/class-analytics";

const at = new Date("2026-12-01T10:00:00Z");
const student = (id: string) => ({ enrolled_at: at, student: { user_id: id, firstname: id.toUpperCase(), lastname: "X", email: `${id}@x` } });
const notion = (id: string, n = 1): NotionInfo => ({ notion_id: id, name: `Notion ${id}`, position: `1.1.1.${n}`, partTitle: "P", chapterTitle: "C" });
const read = (student_id: string, notion_id: string, duration_s: number): AnalyticsActivity => ({ student_id, type: "NOTION_READ", notion_id, duration_s, last_seen: at });
const sub = (student_id: string, exercise_id: string, score: number | null): AnalyticsSubmission => ({ student_id, exercise_id, score, submitted_at: at });

const base = (partial: Partial<ClassAnalyticsInput>): ClassAnalyticsInput => ({
    enrollments: ["a", "b", "c", "d"].map(student),
    exercises: [],
    submissions: [],
    classPassThreshold: null,
    ...partial,
});

describe("lecture par notion", () => {
    it("compte un lecteur à partir de 10 s cumulées et calcule le temps moyen par lecteur", () => {
        const [m] = computeNotionMastery(
            base({ activities: [read("a", "n1", 6), read("a", "n1", 6), read("b", "n1", 30), read("c", "n1", 5), read("intrus", "n1", 99)] }),
            [notion("n1")]
        );
        expect(m).toMatchObject({ readers: 2, readingRate: 50, avgReadingTimeS: 21 }); // (12 + 30) / 2
    });
});

describe("réussite aux exercices rattachés", () => {
    const exercises = [
        { id: "e1", title: "E1", type: "QCU", settings: {}, notion_id: "n1" },
        { id: "e2", title: "E2", type: "QCU", settings: { points: 20 }, notion_id: "n1" },
        { id: "eChap", title: "Chapitre", type: "QCU", settings: {}, notion_id: null },
    ];

    it("se calcule par couple sur la meilleure tentative, sans les couples en attente ni les exercices de chapitre", () => {
        const [m] = computeNotionMastery(
            base({
                exercises,
                submissions: [
                    sub("a", "e1", 2), sub("a", "e1", 9), // réussi à la 2e tentative (90 %)
                    sub("a", "e2", 6), // 30 % : échec
                    sub("b", "e1", 5), // 50 % : réussi (seuil inclus)
                    sub("c", "e1", null), // en attente : exclu
                    sub("d", "eChap", 0), // exercice de chapitre : ignoré
                ],
            }),
            [notion("n1")]
        );
        expect(m).toMatchObject({ exercises: 2, evaluated: 3, successRate: 67, avgPercent: 56.7 });
        expect(m.strugglingStudents).toEqual([{ user_id: "a", name: "A X", read: false }]);
    });

    it("compare la réussite des lecteurs à celle des non-lecteurs", () => {
        const [m] = computeNotionMastery(
            base({
                exercises,
                activities: [read("a", "n1", 60), read("b", "n1", 60)],
                submissions: [sub("a", "e1", 8), sub("b", "e1", 7), sub("c", "e1", 2), sub("d", "e1", 1)],
            }),
            [notion("n1")]
        );
        expect(m).toMatchObject({ successRateReaders: 100, successRateNonReaders: 0 });
    });
});

describe("statut et pistes", () => {
    const ex = [{ id: "e1", title: "E", type: "QCU", settings: {}, notion_id: "n1" }];

    it("difficile : peu de réussite malgré la lecture", () => {
        const [m] = computeNotionMastery(
            base({
                exercises: ex,
                activities: ["a", "b", "c"].map((s) => read(s, "n1", 60)),
                submissions: [sub("a", "e1", 2), sub("b", "e1", 3), sub("c", "e1", 9)],
            }),
            [notion("n1")]
        );
        expect(m).toMatchObject({ status: "difficult", problem: true });
        expect(m.hint).toMatch(/même après lecture/);
    });

    it("ne juge pas la réussite sur un seul couple noté", () => {
        const [m] = computeNotionMastery(
            base({ exercises: ex, activities: ["a", "b", "c"].map((s) => read(s, "n1", 60)), submissions: [sub("a", "e1", 0)] }),
            [notion("n1")]
        );
        expect(m.status).toBe("in_progress");
    });

    it("sans données tant que la classe n'a rien lu ni tenté", () => {
        const [m] = computeNotionMastery(base({ exercises: ex }), [notion("n1")]);
        expect(m.status).toBe("no_data");
        expect(computeNotionMastery(base({ enrollments: [] }), [notion("n1")])[0].status).toBe("no_data");
    });

    it("peu lue (même sans lecteur ni exercice) et maîtrisée", () => {
        const result = computeNotionMastery(
            base({
                exercises: ex,
                activities: [
                    read("a", "n1", 60),
                    ...["a", "b", "c", "d"].map((s) => read(s, "n2", 60)),
                ],
            }),
            [notion("n1", 1), notion("n2", 2), notion("n3", 3)]
        );
        expect(result.map((m) => m.status)).toEqual(["unread", "mastered", "unread"]);
        expect(result[1].hint).toMatch(/aucun exercice/);
    });

    it("produit un constat qui cite les notions à revoir, difficiles en premier", () => {
        const result = computeNotionMastery(
            base({
                exercises: [{ id: "e2", title: "E", type: "QCU", settings: {}, notion_id: "n2" }],
                activities: ["a", "b", "c", "d"].map((s) => read(s, "n2", 60)),
                submissions: [sub("a", "e2", 0), sub("b", "e2", 0)],
            }),
            [notion("n1", 1), notion("n2", 2), notion("n3", 3)]
        );
        const insight = notionInsight(result); // n2 difficile ; n1 et n3 non lues
        expect(insight?.title).toBe("3 notions à revoir");
        expect(insight?.description).toMatch(/^« Notion n2 », « Notion n1 », « Notion n3 »\. 1 difficile\(s\), 2 peu lue\(s\)/);
        expect(notionInsight([])).toBeNull();
    });
});
