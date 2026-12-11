/**
 * @fileoverview Règles de notation partagées par le suivi des apprentissages
 * et le parcours étudiant (points d'étape, recommandations).
 *
 * Source unique de vérité : un score n'est jamais comparé « brut ». Il est d'abord
 * ramené en pourcentage du barème de l'exercice (ou du devoir), puis comparé au
 * seuil de réussite.
 *
 * Seuil de réussite = exercise.settings.passThreshold
 *                   ?? classroom.pass_threshold
 *                   ?? DEFAULT_PASS_THRESHOLD (50 %)
 */

/** Seuil de réussite par défaut, en % du barème. */
export const DEFAULT_PASS_THRESHOLD = 50;
/** Barème par défaut d'un exercice (identique à submissions/route.ts). */
export const DEFAULT_EXERCISE_POINTS = 10;
/** Barème par défaut d'un devoir lorsque Assignment.max_points est vide. */
export const DEFAULT_ASSIGNMENT_POINTS = 20;
/** Nombre de tentatives sous le seuil, sans réussite, qui définit un « échec répété ». */
export const REPEATED_FAILURE_ATTEMPTS = 3;
/** Nombre d'exercices échoués d'une même notion qui définit un « échec répété » sur la notion. */
export const REPEATED_FAILURE_EXERCISES_PER_NOTION = 2;

/** Forme minimale d'une tentative notée (Submission ou AssignmentSubmission). */
export interface ScoredAttempt {
    student_id: string;
    score: number | null;
    submitted_at: Date;
}

/** Lit une valeur numérique positive dans le JSON libre `Exercise.settings`. */
function readPositiveNumber(settings: unknown, key: string): number | undefined {
    if (!settings || typeof settings !== "object") return undefined;
    const value = (settings as Record<string, unknown>)[key];
    const n = typeof value === "string" ? Number(value) : value;
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Ramène un seuil dans l'intervalle [0, 100]. */
function clampThreshold(value: number): number {
    return Math.min(100, Math.max(0, value));
}

/** Barème d'un exercice : `settings.points`, sinon 10. */
export function getExerciseMaxPoints(settings: unknown): number {
    return readPositiveNumber(settings, "points") ?? DEFAULT_EXERCISE_POINTS;
}

/** Barème d'un devoir : `max_points`, sinon 20. */
export function getAssignmentMaxPoints(maxPoints: number | null | undefined): number {
    return typeof maxPoints === "number" && maxPoints > 0 ? maxPoints : DEFAULT_ASSIGNMENT_POINTS;
}

/**
 * Seuil de réussite applicable, en %.
 * @param exerciseSettings - `Exercise.settings` (peut contenir `passThreshold`)
 * @param classroomThreshold - `Classroom.pass_threshold`
 */
export function resolvePassThreshold(
    exerciseSettings: unknown,
    classroomThreshold: number | null | undefined
): number {
    const fromExercise = readPositiveNumber(exerciseSettings, "passThreshold");
    if (fromExercise !== undefined) return clampThreshold(fromExercise);
    if (typeof classroomThreshold === "number" && Number.isFinite(classroomThreshold)) {
        return clampThreshold(classroomThreshold);
    }
    return DEFAULT_PASS_THRESHOLD;
}

/**
 * Score en pourcentage du barème, arrondi à 0,1 près et borné à [0, 100].
 * @returns null si la tentative n'est pas encore notée (correction en attente)
 */
export function toPercent(score: number | null | undefined, maxPoints: number): number | null {
    if (score === null || score === undefined || !Number.isFinite(score)) return null;
    if (!(maxPoints > 0)) return null;
    const pct = (score / maxPoints) * 100;
    return Math.round(Math.min(100, Math.max(0, pct)) * 10) / 10;
}

/**
 * Une tentative est réussie si son pourcentage atteint le seuil.
 * @returns null si la tentative n'est pas encore notée
 */
export function isPassed(
    score: number | null | undefined,
    maxPoints: number,
    thresholdPct: number
): boolean | null {
    const pct = toPercent(score, maxPoints);
    return pct === null ? null : pct >= thresholdPct;
}

/** Résumé des tentatives d'un étudiant sur un exercice. */
export interface AttemptSummary<T extends ScoredAttempt = ScoredAttempt> {
    /** Meilleure tentative notée (la plus ancienne en cas d'égalité), ou null. */
    best: T | null;
    /** Dernière tentative, notée ou non. */
    latest: T | null;
    /** Nombre total de tentatives. */
    attempts: number;
    /** Nombre de tentatives notées sous le seuil. */
    failedAttempts: number;
    /** Au moins une tentative attend sa correction (score null). */
    pending: boolean;
    /** Pourcentage de la meilleure tentative, ou null. */
    bestPercent: number | null;
    /** Réussi selon la meilleure tentative ; null si aucune tentative notée. */
    passed: boolean | null;
}

/**
 * Résume les tentatives d'UN étudiant sur UN exercice.
 * La progression et la maîtrise reposent sur la meilleure tentative :
 * un étudiant qui réessaie et réussit n'est plus pénalisé par ses premiers essais.
 */
export function summarizeAttempts<T extends ScoredAttempt>(
    attempts: T[],
    maxPoints: number,
    thresholdPct: number
): AttemptSummary<T> {
    let best: T | null = null;
    let latest: T | null = null;
    let failedAttempts = 0;
    let pending = false;

    for (const attempt of attempts) {
        if (!latest || attempt.submitted_at > latest.submitted_at) latest = attempt;
        if (attempt.score === null) {
            pending = true;
            continue;
        }
        if (isPassed(attempt.score, maxPoints, thresholdPct) === false) failedAttempts++;
        if (
            !best ||
            attempt.score > (best.score as number) ||
            (attempt.score === best.score && attempt.submitted_at < best.submitted_at)
        ) {
            best = attempt;
        }
    }

    const bestPercent = best ? toPercent(best.score, maxPoints) : null;
    return {
        best,
        latest,
        attempts: attempts.length,
        failedAttempts,
        pending,
        bestPercent,
        passed: bestPercent === null ? null : bestPercent >= thresholdPct,
    };
}

/**
 * Échec répété sur un exercice : au moins REPEATED_FAILURE_ATTEMPTS tentatives
 * notées sous le seuil, et aucune réussite.
 */
export function isRepeatedFailure(summary: AttemptSummary): boolean {
    return summary.passed === false && summary.failedAttempts >= REPEATED_FAILURE_ATTEMPTS;
}

/**
 * Échec répété sur une notion, à partir des résumés d'UN étudiant sur les exercices de CETTE notion :
 * - un exercice de la notion est en échec répété (voir isRepeatedFailure), ou
 * - au moins REPEATED_FAILURE_EXERCISES_PER_NOTION exercices de la notion sont échoués
 *   (meilleure tentative notée sous le seuil, passed === false).
 * Un exercice réussi après des essais ratés, ou encore en attente de correction, ne compte pas.
 * Utilisé par les recommandations de révision (parcours) et peut l'être par les alertes de décrochage.
 */
export function isNotionRepeatedFailure(summaries: AttemptSummary[]): boolean {
    if (summaries.some(isRepeatedFailure)) return true;
    return summaries.filter((s) => s.passed === false).length >= REPEATED_FAILURE_EXERCISES_PER_NOTION;
}

/**
 * Regroupe des tentatives par couple (étudiant, clé) — la clé étant l'exercice ou le devoir.
 * Les taux de réussite et de complétion se calculent sur ces couples distincts,
 * jamais sur le nombre brut de soumissions.
 */
export function groupAttempts<T extends ScoredAttempt>(
    attempts: T[],
    keyOf: (attempt: T) => string
): Map<string, T[]> {
    const groups = new Map<string, T[]>();
    for (const attempt of attempts) {
        const key = `${attempt.student_id}::${keyOf(attempt)}`;
        const group = groups.get(key);
        if (group) group.push(attempt);
        else groups.set(key, [attempt]);
    }
    return groups;
}
