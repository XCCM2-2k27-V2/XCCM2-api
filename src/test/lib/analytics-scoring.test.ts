import { describe, it, expect } from "vitest";
import {
    DEFAULT_PASS_THRESHOLD,
    getExerciseMaxPoints,
    getAssignmentMaxPoints,
    resolvePassThreshold,
    toPercent,
    isPassed,
    summarizeAttempts,
    isRepeatedFailure,
    groupAttempts,
} from "@/lib/analytics/scoring";

const at = (score: number | null, minutes: number, student_id = "s1", exercise_id = "e1") => ({
    student_id,
    exercise_id,
    score,
    submitted_at: new Date(2026, 11, 1, 10, minutes),
});

describe("barèmes", () => {
    it("lit settings.points, sinon 10", () => {
        expect(getExerciseMaxPoints({ points: 20 })).toBe(20);
        expect(getExerciseMaxPoints({ points: "5" })).toBe(5);
        expect(getExerciseMaxPoints({ points: 0 })).toBe(10);
        expect(getExerciseMaxPoints(null)).toBe(10);
    });

    it("barème d'un devoir : max_points, sinon 20", () => {
        expect(getAssignmentMaxPoints(40)).toBe(40);
        expect(getAssignmentMaxPoints(null)).toBe(20);
    });
});

describe("seuil de réussite", () => {
    it("exercice > classe > 50 %", () => {
        expect(resolvePassThreshold({ passThreshold: 70 }, 60)).toBe(70);
        expect(resolvePassThreshold({}, 60)).toBe(60);
        expect(resolvePassThreshold(null, null)).toBe(DEFAULT_PASS_THRESHOLD);
    });

    it("borne le seuil à [0, 100]", () => {
        expect(resolvePassThreshold({ passThreshold: 150 }, null)).toBe(100);
        expect(resolvePassThreshold({}, -5)).toBe(0);
    });
});

describe("pourcentage et réussite", () => {
    it("ramène le score au barème", () => {
        expect(toPercent(15, 20)).toBe(75);
        expect(toPercent(1, 3)).toBe(33.3);
        expect(toPercent(25, 20)).toBe(100);
        expect(toPercent(null, 10)).toBeNull();
    });

    it("1/10 n'est plus une réussite", () => {
        expect(isPassed(1, 10, 50)).toBe(false);
        expect(isPassed(5, 10, 50)).toBe(true);
        expect(isPassed(10, 20, 50)).toBe(true);
        expect(isPassed(null, 10, 50)).toBeNull();
    });
});

describe("résumé des tentatives", () => {
    it("retient la meilleure tentative, pas la moyenne", () => {
        const s = summarizeAttempts([at(2, 0), at(3, 5), at(9, 10)], 10, 50);
        expect(s.best?.score).toBe(9);
        expect(s.bestPercent).toBe(90);
        expect(s.passed).toBe(true);
        expect(s.attempts).toBe(3);
        expect(s.failedAttempts).toBe(2);
        expect(isRepeatedFailure(s)).toBe(false);
    });

    it("signale une correction en attente", () => {
        const s = summarizeAttempts([at(null, 0)], 10, 50);
        expect(s.pending).toBe(true);
        expect(s.passed).toBeNull();
        expect(s.best).toBeNull();
        expect(s.latest?.score).toBeNull();
    });

    it("détecte un échec répété (3 échecs, aucune réussite)", () => {
        const s = summarizeAttempts([at(1, 0), at(2, 1), at(4, 2)], 10, 50);
        expect(s.passed).toBe(false);
        expect(isRepeatedFailure(s)).toBe(true);
        expect(isRepeatedFailure(summarizeAttempts([at(1, 0), at(2, 1)], 10, 50))).toBe(false);
    });
});

describe("regroupement", () => {
    it("regroupe par couple (étudiant, exercice)", () => {
        const groups = groupAttempts(
            [at(1, 0, "s1", "e1"), at(5, 1, "s1", "e1"), at(5, 2, "s2", "e1"), at(5, 3, "s1", "e2")],
            (a) => a.exercise_id
        );
        expect(groups.size).toBe(3);
        expect(groups.get("s1::e1")).toHaveLength(2);
    });
});
