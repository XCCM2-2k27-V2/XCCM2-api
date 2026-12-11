import { describe, it, expect } from "vitest";
import {
    computeLearningPathProgress,
    gradingFields,
    resolveSubmissionStatus,
    collectGranuleIds,
    getObjectiveIds,
    isCheckpoint,
} from "@/lib/learning-path";
import { isNotionRepeatedFailure, summarizeAttempts } from "@/lib/analytics/scoring";
import { learningObjectivesSchema, exerciseSettingsSchema } from "@/utils/validation";

const day = (n: number) => new Date(2026, 11, n);
const attempt = (exercise_id: string, score: number | null, n: number) =>
    ({ student_id: "s1", exercise_id, score, submitted_at: day(n) });

describe("état de correction", () => {
    it("garde le statut enregistré, sinon le déduit de la note", () => {
        expect(resolveSubmissionStatus({ status: "GRADED", score: 4 })).toBe("GRADED");
        expect(resolveSubmissionStatus({ score: null })).toBe("PENDING_REVIEW");
        expect(resolveSubmissionStatus({ status: null, score: 0 })).toBe("AUTO_GRADED");
    });

    it("percent et passed viennent des règles partagées (barème et seuils)", () => {
        // 6/10 = 60 %, seuil par défaut 50 %
        expect(gradingFields({ score: 6 }, { points: 10 }, null)).toMatchObject({ percent: 60, passed: true, passThreshold: 50 });
        // seuil de la classe 70 %
        expect(gradingFields({ score: 6 }, { points: 10 }, 70)).toMatchObject({ percent: 60, passed: false });
        // seuil propre à l'exercice prioritaire sur la classe
        expect(gradingFields({ score: 6 }, { points: 10, passThreshold: 60 }, 70).passed).toBe(true);
        // barème réel, pas « score > 0 »
        expect(gradingFields({ score: 1 }, { points: 20 }, null)).toMatchObject({ percent: 5, passed: false, maxPoints: 20 });
        // en attente : ni pourcentage ni réussite
        expect(gradingFields({ score: null, status: "PENDING_REVIEW" }, {}, null)).toMatchObject({ percent: null, passed: null, status: "PENDING_REVIEW" });
    });
});

describe("échec répété sur une notion", () => {
    const sum = (scores: (number | null)[]) =>
        summarizeAttempts(scores.map((s, i) => ({ student_id: "s1", score: s, submitted_at: day(i + 1) })), 10, 50);

    it("3 tentatives sous le seuil sur un même exercice", () => {
        expect(isNotionRepeatedFailure([sum([1, 2, 3])])).toBe(true);
        expect(isNotionRepeatedFailure([sum([1, 2])])).toBe(false);
    });

    it("ou au moins 2 exercices échoués de la notion", () => {
        expect(isNotionRepeatedFailure([sum([2]), sum([3])])).toBe(true);
        expect(isNotionRepeatedFailure([sum([2]), sum([8])])).toBe(false);
    });

    it("un exercice réussi après des échecs, ou en attente, ne compte pas", () => {
        expect(isNotionRepeatedFailure([sum([1, 2, 3, 9])])).toBe(false);
        expect(isNotionRepeatedFailure([sum([2]), sum([null])])).toBe(false);
    });
});

describe("progression du parcours", () => {
    const exercises = [
        { id: "e1", title: "Bloquant", type: "QCU", settings: { isBlocking: true, points: 10, objectiveIds: ["o1"] }, notion_id: "n1" },
        { id: "e2", title: "Libre", type: "QRO", settings: {}, notion_id: "n1" },
        { id: "e3", title: "Chapitre", type: "QCM", settings: {}, notion_id: null, chapter_id: "c1" },
        { id: "e4", title: "Bloquant en attente", type: "QROA", settings: { isBlocking: true }, notion_id: "n2" },
    ];

    it("points d'étape : franchis seulement s'ils sont réussis", () => {
        const p = computeLearningPathProgress(exercises, [attempt("e1", 9, 1), attempt("e4", null, 2)], null);
        const e1 = p.exercises.find((e) => e.exercise_id === "e1")!;
        const e4 = p.exercises.find((e) => e.exercise_id === "e4")!;
        expect(e1).toMatchObject({ isCheckpoint: true, checkpointCleared: true, passed: true, objectiveIds: ["o1"] });
        expect(e4).toMatchObject({ isCheckpoint: true, checkpointCleared: false, pending: true, passed: null });
    });

    it("recommande les notions et exercices en échec répété", () => {
        const p = computeLearningPathProgress(
            exercises,
            [attempt("e1", 2, 1), attempt("e2", 1, 2), attempt("e3", 0, 3), attempt("e3", 1, 4), attempt("e3", 2, 5)],
            null
        );
        expect(p.notionsToReview).toEqual([{ notion_id: "n1", failedExerciseIds: ["e1", "e2"] }]);
        expect(p.exercisesToReview).toEqual(["e3"]);
    });

    it("le seuil de la classe change la réussite", () => {
        const p = computeLearningPathProgress(exercises, [attempt("e1", 6, 1)], 70);
        expect(p.exercises[0]).toMatchObject({ bestPercent: 60, passed: false, checkpointCleared: false });
    });
});

describe("outils", () => {
    it("lit les réglages libres sans planter", () => {
        expect(isCheckpoint(null)).toBe(false);
        expect(isCheckpoint({ isBlocking: "true" })).toBe(false);
        expect(getObjectiveIds({ objectiveIds: ["a", 3, "b"] })).toEqual(["a", "b"]);
        expect(getObjectiveIds(undefined)).toEqual([]);
    });

    it("collecte les granules d'un projet", () => {
        const ids = collectGranuleIds([{
            pr_id: "p", parts: [{ part_id: "pa", chapters: [{ chapter_id: "c", paragraphs: [{ para_id: "pr", notions: [{ notion_id: "n" }] }] }] }],
        }]);
        expect(ids).toEqual({ project: ["p"], part: ["pa"], chapter: ["c"], para: ["pr"], notion: ["n"] });
    });
});

describe("validation des objectifs", () => {
    it("accepte une liste d'objectifs et nettoie les libellés", () => {
        expect(learningObjectivesSchema.parse([{ id: "o1", label: "  Définir une variable " }])).toEqual([{ id: "o1", label: "Définir une variable" }]);
        expect(learningObjectivesSchema.parse([])).toEqual([]);
    });

    it("refuse identifiants en double, libellé vide ou trop d'objectifs", () => {
        expect(learningObjectivesSchema.safeParse([{ id: "o1", label: "a" }, { id: "o1", label: "b" }]).success).toBe(false);
        expect(learningObjectivesSchema.safeParse([{ id: "o1", label: "  " }]).success).toBe(false);
        expect(learningObjectivesSchema.safeParse(Array.from({ length: 21 }, (_, i) => ({ id: `o${i}`, label: "x" }))).success).toBe(false);
    });

    it("réglages d'exercice : objectiveIds dédoublonnés, isBlocking booléen", () => {
        expect(exerciseSettingsSchema.parse({ objectiveIds: ["o1", "o1", "o2"], isBlocking: true, maxAttempts: 3 }))
            .toEqual({ objectiveIds: ["o1", "o2"], isBlocking: true, maxAttempts: 3 });
        expect(exerciseSettingsSchema.safeParse({ isBlocking: "oui" }).success).toBe(false);
        expect(exerciseSettingsSchema.safeParse({ objectiveIds: "o1" }).success).toBe(false);
    });
});
