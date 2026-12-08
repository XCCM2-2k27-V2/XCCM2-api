/**
 * @fileoverview Fiche étudiant : la situation d'UN étudiant dans une classe, comparée à la classe.
 *
 * Réutilise les calculs de la classe (computeClassAnalytics, computeTrends, computeNotionMastery)
 * et les règles de scoring.ts, pour que la fiche et le tableau de bord donnent toujours les mêmes chiffres.
 */

import {
    getAssignmentMaxPoints,
    getExerciseMaxPoints,
    isRepeatedFailure,
    resolvePassThreshold,
    summarizeAttempts,
    toPercent,
} from "./scoring";
import { MIN_NOTION_READ_S } from "./activity";
import { computeClassAnalytics, type ClassAnalyticsInput, type Insight, type StudentAnalytics } from "./class-analytics";
import { computeTrends, type TrendPoint } from "./trends";
import { computeNotionMastery, type NotionInfo } from "./notion-mastery";

/** Au-delà de ce nombre de jours sans activité, la fiche le signale. */
export const INACTIVITY_ALERT_DAYS = 14;

export type StudentNotionStatus = "mastered" | "struggling" | "in_progress" | "unread";

export interface StudentNotion {
    notionId: string;
    name: string;
    position: string;
    partTitle: string;
    chapterTitle: string;
    read: boolean;
    readingTimeS: number;
    exercises: number;
    passed: number;
    failed: number;
    /** Moyenne des meilleures tentatives de l'étudiant sur les exercices de la notion, en %. */
    avgPercent: number | null;
    status: StudentNotionStatus;
    /** Repères de la classe sur la même notion. */
    classReadingRate: number;
    classSuccessRate: number | null;
}

export interface StudentExercise {
    id: string;
    title: string;
    type: string;
    notionName: string | null;
    maxPoints: number;
    passThreshold: number;
    attempts: number;
    bestPercent: number | null;
    latestPercent: number | null;
    /** null : pas encore tenté ou uniquement en attente de correction. */
    passed: boolean | null;
    pending: boolean;
    repeatedFailure: boolean;
    lastAttemptAt: Date | null;
    classSuccessRate: number;
}

export type StudentAssignmentStatus = "graded" | "pending" | "missing" | "todo";

export interface StudentAssignment {
    id: string;
    title: string;
    dueDate: Date | null;
    maxPoints: number;
    submittedAt: Date | null;
    late: boolean;
    percent: number | null;
    passed: boolean | null;
    status: StudentAssignmentStatus;
}

export interface StudentDetail {
    summary: StudentAnalytics;
    passThreshold: number;
    /** Repères de la classe pour comparer. */
    classAverages: {
        avgPercent: number | null;
        completionRate: number;
        readingCoverage: number;
        assignmentsAvgPercent: number | null;
        assignmentsSubmissionRate: number;
    };
    trends: { weeks: string[]; student: TrendPoint[]; class: TrendPoint[] };
    notions: StudentNotion[];
    exercises: StudentExercise[];
    assignments: StudentAssignment[];
    insights: Insight[];
}

export function computeStudentDetail(
    input: ClassAnalyticsInput,
    notionInfos: NotionInfo[],
    studentId: string,
    options: { weeks?: number; now?: Date } = {}
): StudentDetail | null {
    const now = options.now ?? input.now ?? new Date();
    const classAnalytics = computeClassAnalytics({ ...input, now });
    const summary = classAnalytics.students.find((s) => s.student.user_id === studentId);
    if (!summary) return null;

    const trends = computeTrends(input, { weeks: options.weeks, now });
    const classMastery = new Map(computeNotionMastery(input, notionInfos).map((m) => [m.notionId, m]));
    const exerciseStats = new Map(classAnalytics.exercises.map((e) => [e.id, e]));
    const notionNames = new Map(notionInfos.map((n) => [n.notion_id, n.name]));

    // ── Exercices de l'étudiant ──
    const mySubmissions = input.submissions.filter((s) => s.student_id === studentId);
    const exercises: StudentExercise[] = input.exercises.map((ex) => {
        const max = getExerciseMaxPoints(ex.settings);
        const threshold = resolvePassThreshold(ex.settings, input.classPassThreshold);
        const attempts = mySubmissions.filter((s) => s.exercise_id === ex.id);
        const summaryEx = summarizeAttempts(attempts, max, threshold);
        return {
            id: ex.id,
            title: ex.title,
            type: ex.type,
            notionName: ex.notion_id ? notionNames.get(ex.notion_id) ?? null : null,
            maxPoints: max,
            passThreshold: threshold,
            attempts: attempts.length,
            bestPercent: summaryEx.bestPercent,
            latestPercent: summaryEx.latest ? toPercent(summaryEx.latest.score, max) : null,
            passed: summaryEx.passed,
            pending: summaryEx.pending,
            repeatedFailure: isRepeatedFailure(summaryEx),
            lastAttemptAt: summaryEx.latest?.submitted_at ?? null,
            classSuccessRate: exerciseStats.get(ex.id)?.successRate ?? 0,
        };
    });
    const exercisesById = new Map(input.exercises.map((ex, i) => [ex.id, { notion: ex.notion_id ?? null, result: exercises[i] }]));

    // ── Notions ──
    const readingTime = new Map<string, number>();
    for (const a of input.activities ?? []) {
        if (a.student_id !== studentId || a.type !== "NOTION_READ" || !a.notion_id) continue;
        readingTime.set(a.notion_id, (readingTime.get(a.notion_id) ?? 0) + a.duration_s);
    }
    const notions: StudentNotion[] = notionInfos.map((n) => {
        const time = readingTime.get(n.notion_id) ?? 0;
        const read = time >= MIN_NOTION_READ_S;
        const linked = [...exercisesById.values()].filter((e) => e.notion === n.notion_id).map((e) => e.result);
        const graded = linked.filter((e) => e.passed !== null);
        const passed = graded.filter((e) => e.passed).length;
        const failed = graded.length - passed;
        let status: StudentNotionStatus;
        if (failed > 0) status = "struggling";
        else if (read && passed === linked.length) status = "mastered";
        else if (!read && linked.every((e) => e.attempts === 0)) status = "unread";
        else status = "in_progress";
        const cls = classMastery.get(n.notion_id);
        return {
            notionId: n.notion_id,
            name: n.name,
            position: n.position,
            partTitle: n.partTitle,
            chapterTitle: n.chapterTitle,
            read,
            readingTimeS: time,
            exercises: linked.length,
            passed,
            failed,
            avgPercent: graded.length > 0
                ? Math.round((graded.reduce((sum, e) => sum + (e.bestPercent ?? 0), 0) / graded.length) * 10) / 10
                : null,
            status,
            classReadingRate: cls?.readingRate ?? 0,
            classSuccessRate: cls?.successRate ?? null,
        };
    });

    // ── Devoirs ──
    const assignments: StudentAssignment[] = (input.assignments ?? []).map((a) => {
        const max = getAssignmentMaxPoints(a.max_points);
        const sub = (input.assignmentSubmissions ?? []).find((s) => s.assignment_id === a.id && s.student_id === studentId);
        const percent = sub ? toPercent(sub.score, max) : null;
        const threshold = resolvePassThreshold(undefined, input.classPassThreshold);
        let status: StudentAssignmentStatus;
        if (sub) status = sub.score === null ? "pending" : "graded";
        else status = a.due_date && a.due_date < now ? "missing" : "todo";
        return {
            id: a.id,
            title: a.title,
            dueDate: a.due_date,
            maxPoints: max,
            submittedAt: sub?.submitted_at ?? null,
            late: Boolean(sub && a.due_date && sub.submitted_at > a.due_date),
            percent,
            passed: percent === null ? null : percent >= threshold,
            status,
        };
    });

    return {
        summary,
        passThreshold: classAnalytics.overview.passThreshold,
        classAverages: {
            avgPercent: classAnalytics.overview.avgPercent,
            completionRate: classAnalytics.overview.completionRate,
            readingCoverage: classAnalytics.overview.reading.avgCoverage,
            assignmentsAvgPercent: classAnalytics.overview.assignments.avgPercent,
            assignmentsSubmissionRate: classAnalytics.overview.assignments.submissionRate,
        },
        trends: { weeks: trends.weeks, student: trends.students[studentId], class: trends.class },
        notions,
        exercises,
        assignments,
        insights: studentInsights(summary, notions, exercises, assignments, now),
    };
}

const list = (names: string[], max = 3) =>
    names.slice(0, max).map((n) => `« ${n} »`).join(", ") + (names.length > max ? ` et ${names.length - max} autre(s)` : "");

function studentInsights(
    summary: StudentAnalytics,
    notions: StudentNotion[],
    exercises: StudentExercise[],
    assignments: StudentAssignment[],
    now: Date
): Insight[] {
    const insights: Insight[] = [];
    const days = summary.lastActivity ? Math.floor((now.getTime() - summary.lastActivity.getTime()) / 86400000) : null;
    if (days === null) {
        insights.push({ type: "warning", icon: "💤", title: "Aucune activité", description: "Ni lecture, ni exercice, ni devoir depuis l'inscription." });
    } else if (days >= INACTIVITY_ALERT_DAYS) {
        insights.push({ type: "warning", icon: "💤", title: `Inactif depuis ${days} jours`, description: "Dernière activité enregistrée il y a plus de deux semaines." });
    }
    const repeated = exercises.filter((e) => e.repeatedFailure);
    if (repeated.length > 0) {
        insights.push({ type: "warning", icon: "🔁", title: `Échec répété sur ${repeated.length} exercice(s)`, description: `${list(repeated.map((e) => e.title))} : plusieurs tentatives sans réussite.` });
    }
    const struggling = notions.filter((n) => n.status === "struggling");
    if (struggling.length > 0) {
        insights.push({ type: "warning", icon: "🧭", title: `${struggling.length} notion(s) en difficulté`, description: `${list(struggling.map((n) => n.name))}.` });
    }
    const missing = assignments.filter((a) => a.status === "missing");
    if (missing.length > 0) {
        insights.push({ type: "warning", icon: "📭", title: `${missing.length} devoir(s) non rendu(s)`, description: `${list(missing.map((a) => a.title))} : échéance passée.` });
    }
    const unread = notions.filter((n) => n.status === "unread");
    if (unread.length > 0 && unread.length < notions.length) {
        insights.push({ type: "info", icon: "📖", title: `${unread.length} notion(s) jamais ouverte(s)`, description: `${list(unread.map((n) => n.name))}.` });
    }
    const mastered = notions.filter((n) => n.status === "mastered").length;
    if (notions.length > 0 && mastered === notions.length) {
        insights.push({ type: "success", icon: "🏆", title: "Toutes les notions maîtrisées", description: "Lues, et exercices associés réussis." });
    }
    return insights;
}
