/**
 * @fileoverview Évolution dans le temps (séries hebdomadaires) pour une classe et chacun de ses étudiants.
 *
 * Fonction pure, mêmes entrées que computeClassAnalytics et mêmes règles (scoring.ts, MIN_NOTION_READ_S).
 * Semaines : du lundi 00:00 UTC au lundi suivant ; la dernière semaine est la semaine en cours.
 *
 * Deux familles d'indicateurs :
 * - « de la semaine » : ce qui s'est passé pendant la semaine (activité, temps, tentatives, remises) ;
 * - « cumulés » : l'état atteint à la fin de la semaine (exercices réussis, notions lues),
 *   pour voir la progression monter au fil du temps.
 */

import { getExerciseMaxPoints, resolvePassThreshold, toPercent } from "./scoring";
import { MIN_NOTION_READ_S } from "./activity";
import type { ClassAnalyticsInput } from "./class-analytics";

const WEEK_MS = 7 * 24 * 3600 * 1000;
export const DEFAULT_TREND_WEEKS = 12;
export const MIN_TREND_WEEKS = 4;
export const MAX_TREND_WEEKS = 52;

export interface TrendPoint {
    /** Lundi de la semaine, AAAA-MM-JJ (UTC). */
    weekStart: string;
    // ── De la semaine ──
    /** Étudiants ayant eu une activité (pour un étudiant : 0 ou 1). */
    activeStudents: number;
    /** Temps actif passé dans les cours, en secondes. */
    readingTimeS: number;
    /** Tentatives d'exercices. */
    exerciseAttempts: number;
    /** Moyenne des tentatives notées de la semaine, en % du barème ; null si aucune. */
    avgAttemptPercent: number | null;
    /** Devoirs remis. */
    assignmentsSubmitted: number;
    // ── Cumulés en fin de semaine ──
    /** Exercices réussis / exercices possibles, en %. */
    completionRate: number;
    /** Notions lues / notions des cours, en %. */
    readingCoverage: number;
}

export interface ClassTrends {
    weeks: string[];
    class: TrendPoint[];
    /** Séries par étudiant, indexées par user_id. */
    students: Record<string, TrendPoint[]>;
}

/** Ramène le nombre de semaines demandé dans [MIN, MAX]. */
export function clampTrendWeeks(value: unknown): number {
    const n = typeof value === "string" ? Number.parseInt(value, 10) : typeof value === "number" ? value : NaN;
    if (!Number.isFinite(n)) return DEFAULT_TREND_WEEKS;
    return Math.min(MAX_TREND_WEEKS, Math.max(MIN_TREND_WEEKS, Math.trunc(n)));
}

/** Lundi 00:00 UTC de la semaine contenant `date`. */
export function weekStartUTC(date: Date): Date {
    const dayFromMonday = (date.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - dayFromMonday));
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const pct = (part: number, total: number) => (total > 0 ? Math.min(100, Math.round((part / total) * 100)) : 0);

export function computeTrends(input: ClassAnalyticsInput, options: { weeks?: number; now?: Date } = {}): ClassTrends {
    const now = options.now ?? input.now ?? new Date();
    const weekCount = clampTrendWeeks(options.weeks ?? DEFAULT_TREND_WEEKS);
    const firstStart = weekStartUTC(now).getTime() - (weekCount - 1) * WEEK_MS;
    const starts = Array.from({ length: weekCount }, (_, i) => firstStart + i * WEEK_MS);
    const weeks = starts.map((t) => new Date(t).toISOString().slice(0, 10));
    const bucket = (d: Date) => {
        const i = Math.floor((d.getTime() - firstStart) / WEEK_MS);
        return i >= 0 && i < weekCount ? i : -1;
    };

    const studentIds = input.enrollments.map((e) => e.student.user_id);
    const enrolled = new Set(studentIds);
    const notionSet = new Set(input.notionIds ?? []);
    const totalNotions = notionSet.size;
    const totalExercises = input.exercises.length;

    // ── Instants clés par étudiant ──
    type Series = {
        active: boolean[]; // par semaine
        readingTimeS: number[];
        attempts: number[];
        attemptPercents: number[][];
        assignments: number[];
        passedAt: number[]; // un instant par exercice réussi
        readAt: number[]; // un instant par notion lue
    };
    const empty = (): Series => ({
        active: new Array(weekCount).fill(false),
        readingTimeS: new Array(weekCount).fill(0),
        attempts: new Array(weekCount).fill(0),
        attemptPercents: Array.from({ length: weekCount }, () => []),
        assignments: new Array(weekCount).fill(0),
        passedAt: [],
        readAt: [],
    });
    const series = new Map(studentIds.map((id) => [id, empty()]));
    const markActive = (id: string, i: number) => {
        if (i < 0) return;
        series.get(id)!.active[i] = true;
    };

    // Exercices : tentatives de la semaine et instant de la première réussite
    const rules = new Map(
        input.exercises.map((ex) => [
            ex.id,
            { max: getExerciseMaxPoints(ex.settings), threshold: resolvePassThreshold(ex.settings, input.classPassThreshold) },
        ])
    );
    const firstPass = new Map<string, number>(); // "étudiant::exercice" → instant
    for (const sub of [...input.submissions].sort((a, b) => a.submitted_at.getTime() - b.submitted_at.getTime())) {
        const rule = rules.get(sub.exercise_id);
        if (!rule || !enrolled.has(sub.student_id)) continue;
        const s = series.get(sub.student_id)!;
        const i = bucket(sub.submitted_at);
        const percent = toPercent(sub.score, rule.max);
        if (i >= 0) {
            s.attempts[i]++;
            if (percent !== null) s.attemptPercents[i].push(percent);
            markActive(sub.student_id, i);
        }
        const key = `${sub.student_id}::${sub.exercise_id}`;
        if (percent !== null && percent >= rule.threshold && !firstPass.has(key)) {
            firstPass.set(key, sub.submitted_at.getTime());
            s.passedAt.push(sub.submitted_at.getTime());
        }
    }

    // Lecture : temps de la semaine et instant où chaque notion devient « lue »
    const cumulated = new Map<string, number>(); // "étudiant::notion" → secondes
    const activities = [...(input.activities ?? [])].sort(
        (a, b) => (a.started_at ?? a.last_seen).getTime() - (b.started_at ?? b.last_seen).getTime()
    );
    for (const a of activities) {
        if (!enrolled.has(a.student_id)) continue;
        const s = series.get(a.student_id)!;
        const i = bucket(a.started_at ?? a.last_seen);
        if (i >= 0 && a.duration_s > 0) markActive(a.student_id, i);
        if (a.type === "DOCUMENT_OPEN") {
            if (i >= 0) s.readingTimeS[i] += a.duration_s;
        } else if (a.notion_id && notionSet.has(a.notion_id)) {
            const key = `${a.student_id}::${a.notion_id}`;
            const before = cumulated.get(key) ?? 0;
            const after = before + a.duration_s;
            cumulated.set(key, after);
            if (before < MIN_NOTION_READ_S && after >= MIN_NOTION_READ_S) s.readAt.push(a.last_seen.getTime());
        }
    }

    // Devoirs : remises de la semaine
    const assignmentIds = new Set((input.assignments ?? []).map((a) => a.id));
    for (const sub of input.assignmentSubmissions ?? []) {
        if (!enrolled.has(sub.student_id) || !assignmentIds.has(sub.assignment_id)) continue;
        const i = bucket(sub.submitted_at);
        if (i < 0) continue;
        series.get(sub.student_id)!.assignments[i]++;
        markActive(sub.student_id, i);
    }

    // ── Points ──
    const pointsFor = (list: Series[], exercisesPossible: number, notionsPossible: number): TrendPoint[] =>
        starts.map((start, i) => {
            const end = start + WEEK_MS;
            const percents = list.flatMap((s) => s.attemptPercents[i]);
            const passed = list.reduce((n, s) => n + s.passedAt.filter((t) => t < end).length, 0);
            const read = list.reduce((n, s) => n + s.readAt.filter((t) => t < end).length, 0);
            return {
                weekStart: weeks[i],
                activeStudents: list.filter((s) => s.active[i]).length,
                readingTimeS: list.reduce((n, s) => n + s.readingTimeS[i], 0),
                exerciseAttempts: list.reduce((n, s) => n + s.attempts[i], 0),
                avgAttemptPercent: percents.length > 0 ? round1(percents.reduce((a, b) => a + b, 0) / percents.length) : null,
                assignmentsSubmitted: list.reduce((n, s) => n + s.assignments[i], 0),
                completionRate: pct(passed, exercisesPossible),
                readingCoverage: pct(read, notionsPossible),
            };
        });

    const all = studentIds.map((id) => series.get(id)!);
    return {
        weeks,
        class: pointsFor(all, studentIds.length * totalExercises, studentIds.length * totalNotions),
        students: Object.fromEntries(studentIds.map((id) => [id, pointsFor([series.get(id)!], totalExercises, totalNotions)])),
    };
}
