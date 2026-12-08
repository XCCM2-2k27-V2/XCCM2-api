/**
 * @fileoverview Calcul des statistiques d'une classe (suivi des apprentissages).
 *
 * Fonction pure : aucune requête en base, pour être testable isolément.
 * Toutes les règles de notation viennent de `scoring.ts` :
 * - chaque score est ramené en % du barème de son exercice ;
 * - un couple (étudiant, exercice) est jugé sur sa MEILLEURE tentative ;
 * - « réussi » signifie meilleur % ≥ seuil de réussite (exercice, sinon classe, sinon 50 %) ;
 * - les taux se calculent sur des couples (étudiant, exercice) distincts, jamais sur les soumissions.
 *
 * Lecture : une notion est « lue » quand son temps de lecture actif cumulé atteint MIN_NOTION_READ_S ;
 * le temps passé dans le cours est celui des visites DOCUMENT_OPEN.
 * Devoirs : une seule remise par étudiant ; note ramenée en % de Assignment.max_points (20 par défaut),
 * réussie si ≥ seuil de la classe ; « non rendu » = échéance passée sans remise.
 */

import {
    getExerciseMaxPoints,
    resolvePassThreshold,
    summarizeAttempts,
    groupAttempts,
    isRepeatedFailure,
    getAssignmentMaxPoints,
    toPercent,
    type AttemptSummary,
} from "./scoring";
import { MIN_NOTION_READ_S } from "./activity";

// ─────────────────────────── Entrées ───────────────────────────

export interface AnalyticsStudent {
    user_id: string;
    firstname: string;
    lastname: string;
    email: string;
}

export interface AnalyticsEnrollment {
    enrolled_at: Date;
    student: AnalyticsStudent;
}

export interface AnalyticsExercise {
    id: string;
    title: string;
    type: string;
    settings: unknown;
    /** Notion de rattachement direct (maîtrise par notion), le cas échéant. */
    notion_id?: string | null;
}

export interface AnalyticsSubmission {
    student_id: string;
    exercise_id: string;
    score: number | null;
    submitted_at: Date;
}

/** Activité de lecture, éventuellement déjà agrégée par (étudiant, type, notion). */
export interface AnalyticsActivity {
    student_id: string;
    type: "DOCUMENT_OPEN" | "NOTION_READ";
    notion_id: string | null;
    duration_s: number;
    /** Début de la visite (séries hebdomadaires) ; à défaut, last_seen. */
    started_at?: Date;
    last_seen: Date;
}

export interface AnalyticsAssignment {
    id: string;
    title: string;
    due_date: Date | null;
    max_points: number | null;
}

export interface AnalyticsAssignmentSubmission {
    student_id: string;
    assignment_id: string;
    score: number | null;
    submitted_at: Date;
}

export interface ClassAnalyticsInput {
    enrollments: AnalyticsEnrollment[];
    exercises: AnalyticsExercise[];
    submissions: AnalyticsSubmission[];
    /** Classroom.pass_threshold (null = 50 %). */
    classPassThreshold: number | null;
    /** Identifiants des notions des cours de la classe (couverture de lecture). */
    notionIds?: string[];
    activities?: AnalyticsActivity[];
    assignments?: AnalyticsAssignment[];
    assignmentSubmissions?: AnalyticsAssignmentSubmission[];
    /** Date de référence pour les échéances (par défaut : maintenant). */
    now?: Date;
}

// ─────────────────────────── Sorties ───────────────────────────

export interface ScoreDistribution {
    /** Meilleur % ≥ 80. */
    excellent: number;
    /** Seuil ≤ meilleur % < 80. */
    good: number;
    /** Seuil / 2 ≤ meilleur % < seuil. */
    struggling: number;
    /** Meilleur % < seuil / 2. */
    failing: number;
}

export interface StudentAnalytics {
    student: AnalyticsStudent;
    enrolled_at: Date;
    /** Exercices tentés (au moins une soumission). */
    exercisesAttempted: number;
    /** Exercices réussis (meilleure tentative ≥ seuil). */
    exercisesCompleted: number;
    totalExercises: number;
    /** Moyenne des meilleurs %, sur les exercices notés ; null si aucun. */
    avgPercent: number | null;
    /** Exercices réussis / total des exercices, en %. */
    progress: number;
    totalSubmissions: number;
    /** Exercices dont une réponse attend la correction. */
    pendingReviews: number;
    /** Exercices en échec répété. */
    repeatedFailures: number;
    reading: StudentReading;
    assignments: StudentAssignments;
    /** Dernière activité : lecture, exercice ou devoir. */
    lastActivity: Date | null;
}

export interface StudentReading {
    /** Notions distinctes lues (≥ MIN_NOTION_READ_S cumulées). */
    notionsRead: number;
    totalNotions: number;
    /** Notions lues / notions des cours, en %. */
    coverage: number;
    /** Temps actif passé dans les cours, en secondes. */
    timeSpentS: number;
    lastReadAt: Date | null;
}

export interface StudentAssignments {
    total: number;
    submitted: number;
    /** Remis et notés. */
    graded: number;
    /** Remis, en attente de note. */
    pending: number;
    /** Échéance passée sans remise. */
    missing: number;
    /** Note ≥ seuil de la classe. */
    passed: number;
    /** Moyenne des notes en %, null si aucun devoir noté. */
    avgPercent: number | null;
}

export interface AssignmentAnalytics {
    id: string;
    title: string;
    dueDate: Date | null;
    maxPoints: number;
    submitted: number;
    totalStudents: number;
    graded: number;
    pending: number;
    missing: number;
    /** Notes ≥ seuil / devoirs notés, en %. */
    successRate: number;
    avgPercent: number | null;
}

export interface ExerciseAnalytics {
    id: string;
    title: string;
    type: string;
    maxPoints: number;
    passThreshold: number;
    /** Étudiants ayant réussi / étudiants ayant une tentative notée, en %. */
    successRate: number;
    /** Moyenne des meilleurs %, null si aucune tentative notée. */
    avgPercent: number | null;
    studentsAttempted: number;
    totalStudents: number;
    avgAttempts: number;
    totalSubmissions: number;
    pendingReviews: number;
}

export interface Insight {
    type: "warning" | "success" | "info" | "suggestion";
    icon: string;
    title: string;
    description: string;
}

export interface ClassAnalytics {
    overview: {
        totalStudents: number;
        totalExercises: number;
        totalSubmissions: number;
        /** Seuil de réussite de la classe, en %. */
        passThreshold: number;
        /** Moyenne des meilleurs %, sur les couples notés ; null si aucun. */
        avgPercent: number | null;
        /** Couples réussis / (étudiants × exercices), en %, borné à 100. */
        completionRate: number;
        /** Couples (étudiant, exercice) dont une réponse attend la correction. */
        pendingReviews: number;
        scoreDistribution: ScoreDistribution;
        reading: {
            totalNotions: number;
            /** Moyenne des couvertures de lecture des étudiants, en %. */
            avgCoverage: number;
            /** Temps actif moyen par étudiant, en secondes. */
            avgTimeSpentS: number;
            totalTimeSpentS: number;
            /** Étudiants ayant lu au moins une notion. */
            activeReaders: number;
        };
        assignments: {
            total: number;
            /** Remises / (étudiants × devoirs), en %. */
            submissionRate: number;
            avgPercent: number | null;
            pending: number;
            missing: number;
        };
    };
    students: StudentAnalytics[];
    exercises: ExerciseAnalytics[];
    assignments: AssignmentAnalytics[];
    insights: Insight[];
}

// ─────────────────────────── Outils ───────────────────────────

const round1 = (n: number) => Math.round(n * 10) / 10;
const pct = (part: number, total: number) => (total > 0 ? Math.min(100, Math.round((part / total) * 100)) : 0);
/** Pourcentage au format français : 52,5 %. */
const fmtPct = (n: number | null) => `${(n ?? 0).toLocaleString("fr-FR")} %`;
/** Accord singulier / pluriel. */
const plural = (count: number, singular: string, pluralForm: string) => (count > 1 ? pluralForm : singular);
const mean = (values: number[]) => (values.length > 0 ? round1(values.reduce((s, v) => s + v, 0) / values.length) : null);

/** Seuils fixes des messages, en %. */
const HARD_EXERCISE_RATE = 40;
const EASY_EXERCISE_RATE = 90;
const TOP_STUDENT_PCT = 80;
const HIGH_COMPLETION = 70;
const LOW_COMPLETION = 30;
const MIN_STUDENTS_FOR_EXERCISE_INSIGHT = 2;
const MIN_ATTEMPTS_FOR_STRUGGLING = 3;

// ─────────────────────────── Calcul ───────────────────────────

export function computeClassAnalytics(input: ClassAnalyticsInput): ClassAnalytics {
    const { enrollments, exercises, submissions } = input;
    const now = input.now ?? new Date();
    const classThreshold = resolvePassThreshold(null, input.classPassThreshold);

    const totalStudents = enrollments.length;
    const totalExercises = exercises.length;

    // Barème et seuil de chaque exercice
    const rules = new Map(
        exercises.map((ex) => [
            ex.id,
            {
                maxPoints: getExerciseMaxPoints(ex.settings),
                threshold: resolvePassThreshold(ex.settings, input.classPassThreshold),
            },
        ])
    );

    // On ne garde que les soumissions d'étudiants inscrits sur des exercices connus
    const studentIds = new Set(enrollments.map((e) => e.student.user_id));
    const relevant = submissions.filter((s) => studentIds.has(s.student_id) && rules.has(s.exercise_id));

    // Un résumé par couple (étudiant, exercice)
    const summaries = new Map<string, { studentId: string; exerciseId: string; summary: AttemptSummary<AnalyticsSubmission> }>();
    for (const [key, attempts] of groupAttempts(relevant, (s) => s.exercise_id)) {
        const { student_id, exercise_id } = attempts[0];
        const rule = rules.get(exercise_id)!;
        summaries.set(key, {
            studentId: student_id,
            exerciseId: exercise_id,
            summary: summarizeAttempts(attempts, rule.maxPoints, rule.threshold),
        });
    }
    const pairs = [...summaries.values()];

    // ═══════ VUE D'ENSEMBLE ═══════
    const gradedPairs = pairs.filter((p) => p.summary.bestPercent !== null);
    const passedPairs = pairs.filter((p) => p.summary.passed === true);

    const distribution: ScoreDistribution = { excellent: 0, good: 0, struggling: 0, failing: 0 };
    for (const { exerciseId, summary } of gradedPairs) {
        const value = summary.bestPercent as number;
        const threshold = rules.get(exerciseId)!.threshold;
        if (value >= 80) distribution.excellent++;
        else if (value >= threshold) distribution.good++;
        else if (value >= threshold / 2) distribution.struggling++;
        else distribution.failing++;
    }

    // ═══════ LECTURE ═══════
    const notionSet = new Set(input.notionIds ?? []);
    const totalNotions = notionSet.size;
    const readTime = new Map<string, Map<string, number>>(); // étudiant → notion → secondes
    const courseTime = new Map<string, number>(); // étudiant → secondes dans les cours
    const lastRead = new Map<string, number>(); // étudiant → horodatage
    for (const a of input.activities ?? []) {
        if (!studentIds.has(a.student_id)) continue;
        lastRead.set(a.student_id, Math.max(lastRead.get(a.student_id) ?? 0, a.last_seen.getTime()));
        if (a.type === "DOCUMENT_OPEN") {
            courseTime.set(a.student_id, (courseTime.get(a.student_id) ?? 0) + a.duration_s);
        } else if (a.notion_id && notionSet.has(a.notion_id)) {
            const perNotion = readTime.get(a.student_id) ?? new Map<string, number>();
            perNotion.set(a.notion_id, (perNotion.get(a.notion_id) ?? 0) + a.duration_s);
            readTime.set(a.student_id, perNotion);
        }
    }
    const readingOf = (id: string): StudentReading => {
        const perNotion = readTime.get(id);
        const notionsRead = perNotion ? [...perNotion.values()].filter((sec) => sec >= MIN_NOTION_READ_S).length : 0;
        const last = lastRead.get(id);
        return {
            notionsRead,
            totalNotions,
            coverage: pct(notionsRead, totalNotions),
            timeSpentS: courseTime.get(id) ?? 0,
            lastReadAt: last ? new Date(last) : null,
        };
    };

    // ═══════ DEVOIRS ═══════
    const assignmentList = input.assignments ?? [];
    const assignmentById = new Map(assignmentList.map((a) => [a.id, a]));
    const assignmentSubs = (input.assignmentSubmissions ?? []).filter(
        (s) => studentIds.has(s.student_id) && assignmentById.has(s.assignment_id)
    );
    const assignmentPercent = (s: AnalyticsAssignmentSubmission) =>
        toPercent(s.score, getAssignmentMaxPoints(assignmentById.get(s.assignment_id)!.max_points));
    const isOverdue = (a: AnalyticsAssignment) => a.due_date !== null && a.due_date.getTime() < now.getTime();

    const assignmentsOf = (id: string): StudentAssignments => {
        const mine = assignmentSubs.filter((s) => s.student_id === id);
        const submittedIds = new Set(mine.map((s) => s.assignment_id));
        const percents = mine.map(assignmentPercent).filter((v): v is number => v !== null);
        return {
            total: assignmentList.length,
            submitted: submittedIds.size,
            graded: percents.length,
            pending: mine.filter((s) => s.score === null).length,
            missing: assignmentList.filter((a) => isOverdue(a) && !submittedIds.has(a.id)).length,
            passed: percents.filter((v) => v >= classThreshold).length,
            avgPercent: mean(percents),
        };
    };

    // ═══════ PAR ÉTUDIANT ═══════
    const students: StudentAnalytics[] = enrollments.map((enrollment) => {
        const id = enrollment.student.user_id;
        const mine = pairs.filter((p) => p.studentId === id);
        const myBest = mine.map((p) => p.summary.bestPercent).filter((v): v is number => v !== null);
        const completed = mine.filter((p) => p.summary.passed === true).length;
        const reading = readingOf(id);
        const latestDates = [
            ...mine.map((p) => p.summary.latest?.submitted_at),
            ...assignmentSubs.filter((s) => s.student_id === id).map((s) => s.submitted_at),
            reading.lastReadAt,
        ].filter((d): d is Date => d instanceof Date);

        return {
            student: enrollment.student,
            enrolled_at: enrollment.enrolled_at,
            exercisesAttempted: mine.length,
            exercisesCompleted: completed,
            totalExercises,
            avgPercent: mean(myBest),
            progress: pct(completed, totalExercises),
            totalSubmissions: mine.reduce((s, p) => s + p.summary.attempts, 0),
            pendingReviews: mine.filter((p) => p.summary.pending).length,
            repeatedFailures: mine.filter((p) => isRepeatedFailure(p.summary)).length,
            reading,
            assignments: assignmentsOf(id),
            lastActivity: latestDates.length > 0 ? new Date(Math.max(...latestDates.map((d) => d.getTime()))) : null,
        };
    });

    // ═══════ PAR EXERCICE ═══════
    const exerciseStats: ExerciseAnalytics[] = exercises.map((exercise) => {
        const rule = rules.get(exercise.id)!;
        const mine = pairs.filter((p) => p.exerciseId === exercise.id);
        const graded = mine.filter((p) => p.summary.bestPercent !== null);
        const totalSubs = mine.reduce((s, p) => s + p.summary.attempts, 0);

        return {
            id: exercise.id,
            title: exercise.title,
            type: exercise.type,
            maxPoints: rule.maxPoints,
            passThreshold: rule.threshold,
            successRate: pct(graded.filter((p) => p.summary.passed === true).length, graded.length),
            avgPercent: mean(graded.map((p) => p.summary.bestPercent as number)),
            studentsAttempted: mine.length,
            totalStudents,
            avgAttempts: mine.length > 0 ? round1(totalSubs / mine.length) : 0,
            totalSubmissions: totalSubs,
            pendingReviews: mine.filter((p) => p.summary.pending).length,
        };
    });

    // ═══════ PAR DEVOIR ═══════
    const assignmentStats: AssignmentAnalytics[] = assignmentList.map((a) => {
        const subs = assignmentSubs.filter((s) => s.assignment_id === a.id);
        const percents = subs.map(assignmentPercent).filter((v): v is number => v !== null);
        const submittedStudents = new Set(subs.map((s) => s.student_id));
        return {
            id: a.id,
            title: a.title,
            dueDate: a.due_date,
            maxPoints: getAssignmentMaxPoints(a.max_points),
            submitted: submittedStudents.size,
            totalStudents,
            graded: percents.length,
            pending: subs.filter((s) => s.score === null).length,
            missing: isOverdue(a) ? totalStudents - submittedStudents.size : 0,
            successRate: pct(percents.filter((v) => v >= classThreshold).length, percents.length),
            avgPercent: mean(percents),
        };
    });

    const completionRate = pct(passedPairs.length, totalStudents * totalExercises);
    const allAssignmentPercents = assignmentSubs.map(assignmentPercent).filter((v): v is number => v !== null);
    const totalTimeSpentS = students.reduce((s, st) => s + st.reading.timeSpentS, 0);

    return {
        overview: {
            totalStudents,
            totalExercises,
            totalSubmissions: relevant.length,
            passThreshold: classThreshold,
            avgPercent: mean(gradedPairs.map((p) => p.summary.bestPercent as number)),
            completionRate,
            pendingReviews: pairs.filter((p) => p.summary.pending).length,
            scoreDistribution: distribution,
            reading: {
                totalNotions,
                avgCoverage: totalStudents > 0 ? Math.round(students.reduce((s, st) => s + st.reading.coverage, 0) / totalStudents) : 0,
                avgTimeSpentS: totalStudents > 0 ? Math.round(totalTimeSpentS / totalStudents) : 0,
                totalTimeSpentS,
                activeReaders: students.filter((st) => st.reading.notionsRead > 0).length,
            },
            assignments: {
                total: assignmentList.length,
                submissionRate: pct(assignmentStats.reduce((s, a) => s + a.submitted, 0), totalStudents * assignmentList.length),
                avgPercent: mean(allAssignmentPercents),
                pending: assignmentStats.reduce((s, a) => s + a.pending, 0),
                missing: assignmentStats.reduce((s, a) => s + a.missing, 0),
            },
        },
        students: [...students].sort((a, b) => b.progress - a.progress),
        exercises: [...exerciseStats].sort((a, b) => a.successRate - b.successRate),
        assignments: assignmentStats,
        insights: buildInsights(students, exerciseStats, completionRate, totalStudents, totalExercises, classThreshold, assignmentStats),
    };
}

// ─────────────────────────── Alertes et constats ───────────────────────────

function buildInsights(
    students: StudentAnalytics[],
    exercises: ExerciseAnalytics[],
    completionRate: number,
    totalStudents: number,
    totalExercises: number,
    classThreshold: number,
    assignments: AssignmentAnalytics[] = []
): Insight[] {
    const insights: Insight[] = [];
    const evaluated = exercises.filter(
        (e) => e.studentsAttempted - e.pendingReviews >= MIN_STUDENTS_FOR_EXERCISE_INSIGHT && e.avgPercent !== null
    );

    const hardest = [...evaluated].sort((a, b) => a.successRate - b.successRate)[0];
    if (hardest && hardest.successRate < HARD_EXERCISE_RATE) {
        insights.push({
            type: "warning",
            icon: "⚠️",
            title: `Exercice difficile : "${hardest.title}"`,
            description: `Seulement ${hardest.successRate} % des étudiants l'ont réussi (seuil ${hardest.passThreshold} %). Envisagez de le simplifier ou d'ajouter des explications.`,
        });
    }

    const easiest = [...evaluated].sort((a, b) => b.successRate - a.successRate)[0];
    if (easiest && easiest !== hardest && easiest.successRate > EASY_EXERCISE_RATE) {
        insights.push({
            type: "success",
            icon: "🌟",
            title: `Bien maîtrisé : "${easiest.title}"`,
            description: `${easiest.successRate} % des étudiants l'ont réussi.`,
        });
    }

    // Aucune activité du tout : ni lecture, ni exercice, ni devoir remis
    const inactive = students.filter(
        (s) => s.exercisesAttempted === 0 && s.reading.notionsRead === 0 && s.reading.timeSpentS === 0 && s.assignments.submitted === 0
    );
    if (inactive.length > 0) {
        insights.push({
            type: "warning",
            icon: "😴",
            title: `${inactive.length} ${plural(inactive.length, "étudiant", "étudiants")} sans aucune activité`,
            description: `${inactive.map((s) => s.student.firstname).join(", ")} ${plural(inactive.length, "n'a", "n'ont")} encore ni lu le cours, ni tenté d'exercice, ni remis de devoir.`,
        });
    }

    const missingStudents = students.filter((s) => s.assignments.missing > 0);
    if (missingStudents.length > 0) {
        const missingTotal = missingStudents.reduce((n, s) => n + s.assignments.missing, 0);
        insights.push({
            type: "warning",
            icon: "📭",
            title: `${missingTotal} ${plural(missingTotal, "devoir non rendu", "devoirs non rendus")} après l'échéance`,
            description: `${missingStudents.map((s) => `${s.student.firstname} (${s.assignments.missing})`).join(", ")}.`,
        });
    }

    const assignmentsToGrade = assignments.reduce((n, a) => n + a.pending, 0);
    if (assignmentsToGrade > 0) {
        insights.push({
            type: "info",
            icon: "🗂️",
            title: `${assignmentsToGrade} ${plural(assignmentsToGrade, "devoir à corriger", "devoirs à corriger")}`,
            description: "Ces devoirs sont remis mais pas encore notés ; ils ne comptent pas dans les moyennes.",
        });
    }

    const top = students
        .filter((s) => s.progress >= TOP_STUDENT_PCT && (s.avgPercent ?? 0) >= TOP_STUDENT_PCT)
        .sort((a, b) => (b.avgPercent ?? 0) - (a.avgPercent ?? 0))
        .slice(0, 3);
    if (top.length > 0) {
        insights.push({
            type: "success",
            icon: "🏆",
            title: "Meilleurs résultats",
            description: top.map((s) => `${s.student.firstname} (${fmtPct(s.avgPercent)})`).join(", "),
        });
    }

    const struggling = students
        .filter((s) => s.exercisesAttempted >= MIN_ATTEMPTS_FOR_STRUGGLING && s.avgPercent !== null && s.avgPercent < classThreshold)
        .sort((a, b) => (a.avgPercent ?? 0) - (b.avgPercent ?? 0));
    if (struggling.length > 0) {
        insights.push({
            type: "warning",
            icon: "📉",
            title: `${struggling.length} ${plural(struggling.length, "étudiant", "étudiants")} sous le seuil de réussite`,
            description: `${struggling.map((s) => `${s.student.firstname} (${fmtPct(s.avgPercent)})`).join(", ")} ${plural(struggling.length, "a", "ont")} une moyenne inférieure à ${fmtPct(classThreshold)}.`,
        });
    }

    const repeated = students.filter((s) => s.repeatedFailures > 0);
    if (repeated.length > 0) {
        insights.push({
            type: "warning",
            icon: "🔁",
            title: `${repeated.length} ${plural(repeated.length, "étudiant", "étudiants")} en échec répété`,
            description: `${repeated.map((s) => s.student.firstname).join(", ")} ${plural(repeated.length, "échoue", "échouent")} plusieurs fois à un même exercice sans le réussir.`,
        });
    }

    const pending = students.reduce((s, st) => s + st.pendingReviews, 0);
    if (pending > 0) {
        insights.push({
            type: "info",
            icon: "📝",
            title: `${pending} ${plural(pending, "réponse", "réponses")} en attente de correction`,
            description: "Ces réponses ne sont pas encore notées et ne comptent pas dans les moyennes.",
        });
    }

    if (totalExercises > 0 && totalStudents > 0) {
        if (completionRate > HIGH_COMPLETION) {
            insights.push({
                type: "success",
                icon: "📊",
                title: "Bonne progression globale",
                description: `${completionRate} % des exercices sont réussis par la classe.`,
            });
        } else if (completionRate < LOW_COMPLETION) {
            insights.push({
                type: "suggestion",
                icon: "💡",
                title: "Progression faible",
                description: `Seulement ${completionRate} % des exercices sont réussis. Encouragez les étudiants ou vérifiez la difficulté des exercices.`,
            });
        }
    }

    if (totalExercises === 0 && totalStudents > 0) {
        insights.push({
            type: "suggestion",
            icon: "✏️",
            title: "Pas encore d'exercices",
            description: "Ajoutez des exercices à vos cours pour suivre la progression de vos étudiants.",
        });
    }

    return insights;
}
