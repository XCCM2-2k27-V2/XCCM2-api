/**
 * @fileoverview Parcours étudiant (P6) : état de correction des soumissions, points d'étape
 * et recommandations de révision.
 *
 * Aucune règle de notation n'est redéfinie ici : pourcentage, réussite et échecs répétés
 * viennent tous de `@/lib/analytics/scoring` (source unique partagée avec le suivi).
 */

import {
    getExerciseMaxPoints,
    isNotionRepeatedFailure,
    isRepeatedFailure,
    resolvePassThreshold,
    summarizeAttempts,
    toPercent,
    isPassed,
    type ScoredAttempt,
} from "@/lib/analytics/scoring";

export type SubmissionStatusValue = "AUTO_GRADED" | "PENDING_REVIEW" | "GRADED";

/**
 * État de correction d'une soumission. Les soumissions antérieures au champ `status`
 * n'en ont pas : on le déduit de la note (null = en attente).
 */
export function resolveSubmissionStatus(submission: {
    status?: SubmissionStatusValue | null;
    score: number | null;
}): SubmissionStatusValue {
    if (submission.status) return submission.status;
    return submission.score === null ? "PENDING_REVIEW" : "AUTO_GRADED";
}

/** Champs de notation ajoutés à chaque soumission renvoyée par l'API. */
export interface GradingFields {
    status: SubmissionStatusValue;
    maxPoints: number;
    passThreshold: number;
    /** Score en % du barème ; null si en attente de correction. */
    percent: number | null;
    /** Réussi selon isPassed ; null si en attente de correction. */
    passed: boolean | null;
}

/**
 * Calcule percent et passed d'une soumission avec les règles partagées.
 * @param exerciseSettings - `Exercise.settings` (barème `points`, seuil `passThreshold`)
 * @param classroomThreshold - `Classroom.pass_threshold` de la classe de la tentative, s'il y en a une
 */
export function gradingFields(
    submission: { status?: SubmissionStatusValue | null; score: number | null },
    exerciseSettings: unknown,
    classroomThreshold: number | null | undefined
): GradingFields {
    const maxPoints = getExerciseMaxPoints(exerciseSettings);
    const passThreshold = resolvePassThreshold(exerciseSettings, classroomThreshold);
    return {
        status: resolveSubmissionStatus(submission),
        maxPoints,
        passThreshold,
        percent: toPercent(submission.score, maxPoints),
        passed: isPassed(submission.score, maxPoints, passThreshold),
    };
}

/** Un exercice est un point d'étape s'il est marqué « Bloquant pour la suite ». */
export function isCheckpoint(settings: unknown): boolean {
    return !!settings && typeof settings === "object" && (settings as Record<string, unknown>).isBlocking === true;
}

/** Identifiants des objectifs évalués par un exercice (`settings.objectiveIds`). */
export function getObjectiveIds(settings: unknown): string[] {
    if (!settings || typeof settings !== "object") return [];
    const ids = (settings as Record<string, unknown>).objectiveIds;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

export interface PathExercise {
    id: string;
    title: string;
    type: string;
    settings: unknown;
    notion_id: string | null;
    para_id?: string | null;
    chapter_id?: string | null;
    part_id?: string | null;
    project_id?: string | null;
}

export interface ExerciseProgress {
    exercise_id: string;
    title: string;
    type: string;
    notion_id: string | null;
    para_id: string | null;
    chapter_id: string | null;
    part_id: string | null;
    objectiveIds: string[];
    isCheckpoint: boolean;
    maxPoints: number;
    passThreshold: number;
    attempts: number;
    failedAttempts: number;
    bestPercent: number | null;
    /** Réussi selon la meilleure tentative ; null si rien de noté. */
    passed: boolean | null;
    /** Une tentative attend la validation de l'enseignant. */
    pending: boolean;
    repeatedFailure: boolean;
    /**
     * Point d'étape franchi : réussi. Un point d'étape en attente de correction
     * ne débloque pas la suite (la note n'est pas encore connue).
     */
    checkpointCleared: boolean;
}

export interface NotionToReview {
    notion_id: string;
    /** Exercices de la notion échoués (meilleure tentative sous le seuil). */
    failedExerciseIds: string[];
}

export interface LearningPathProgress {
    exercises: ExerciseProgress[];
    /** Notions en échec répété : à proposer en révision. */
    notionsToReview: NotionToReview[];
    /** Exercices (rattachés à un autre granule qu'une notion) en échec répété. */
    exercisesToReview: string[];
}

/**
 * Progression d'UN étudiant sur un ensemble d'exercices.
 * @param attempts - toutes ses soumissions sur ces exercices
 * @param classroomThreshold - seuil de la classe (null hors classe)
 */
export function computeLearningPathProgress(
    exercises: PathExercise[],
    attempts: (ScoredAttempt & { exercise_id: string })[],
    classroomThreshold: number | null | undefined
): LearningPathProgress {
    const byExercise = new Map<string, ScoredAttempt[]>();
    for (const a of attempts) {
        const list = byExercise.get(a.exercise_id);
        if (list) list.push(a);
        else byExercise.set(a.exercise_id, [a]);
    }

    const progress: ExerciseProgress[] = [];
    const summariesByNotion = new Map<string, { exerciseId: string; summary: ReturnType<typeof summarizeAttempts> }[]>();
    const exercisesToReview: string[] = [];

    for (const ex of exercises) {
        const maxPoints = getExerciseMaxPoints(ex.settings);
        const passThreshold = resolvePassThreshold(ex.settings, classroomThreshold);
        const summary = summarizeAttempts(byExercise.get(ex.id) ?? [], maxPoints, passThreshold);
        const repeatedFailure = isRepeatedFailure(summary);
        const checkpoint = isCheckpoint(ex.settings);

        progress.push({
            exercise_id: ex.id,
            title: ex.title,
            type: ex.type,
            notion_id: ex.notion_id ?? null,
            para_id: ex.para_id ?? null,
            chapter_id: ex.chapter_id ?? null,
            part_id: ex.part_id ?? null,
            objectiveIds: getObjectiveIds(ex.settings),
            isCheckpoint: checkpoint,
            maxPoints,
            passThreshold,
            attempts: summary.attempts,
            failedAttempts: summary.failedAttempts,
            bestPercent: summary.bestPercent,
            passed: summary.passed,
            pending: summary.pending,
            repeatedFailure,
            checkpointCleared: summary.passed === true,
        });

        if (ex.notion_id) {
            const list = summariesByNotion.get(ex.notion_id) ?? [];
            list.push({ exerciseId: ex.id, summary });
            summariesByNotion.set(ex.notion_id, list);
        } else if (repeatedFailure) {
            exercisesToReview.push(ex.id);
        }
    }

    const notionsToReview: NotionToReview[] = [];
    for (const [notion_id, list] of summariesByNotion) {
        if (isNotionRepeatedFailure(list.map((l) => l.summary))) {
            notionsToReview.push({
                notion_id,
                failedExerciseIds: list.filter((l) => l.summary.passed === false).map((l) => l.exerciseId),
            });
        }
    }

    return { exercises: progress, notionsToReview, exercisesToReview };
}

/** Identifiants des granules d'un projet (pour retrouver ses exercices). */
export interface ProjectGranuleIds {
    project: string[];
    part: string[];
    chapter: string[];
    para: string[];
    notion: string[];
}

type ProjectTree = {
    pr_id: string;
    parts: {
        part_id: string;
        chapters: {
            chapter_id: string;
            paragraphs: { para_id: string; notions: { notion_id: string }[] }[];
        }[];
    }[];
};

export function collectGranuleIds(projects: ProjectTree[]): ProjectGranuleIds {
    const ids: ProjectGranuleIds = { project: [], part: [], chapter: [], para: [], notion: [] };
    for (const project of projects) {
        ids.project.push(project.pr_id);
        for (const part of project.parts) {
            ids.part.push(part.part_id);
            for (const chapter of part.chapters) {
                ids.chapter.push(chapter.chapter_id);
                for (const para of chapter.paragraphs) {
                    ids.para.push(para.para_id);
                    for (const notion of para.notions) ids.notion.push(notion.notion_id);
                }
            }
        }
    }
    return ids;
}

/** Filtre Prisma : exercices rattachés à l'un de ces granules. */
export function exercisesInGranulesWhere(ids: ProjectGranuleIds) {
    return {
        OR: [
            { project_id: { in: ids.project } },
            { part_id: { in: ids.part } },
            { chapter_id: { in: ids.chapter } },
            { para_id: { in: ids.para } },
            { notion_id: { in: ids.notion } },
        ],
    };
}

/** Sélection Prisma de l'arbre des identifiants d'un projet (sans contenu). */
export const projectIdTreeSelect = {
    pr_id: true,
    parts: {
        select: {
            part_id: true,
            chapters: {
                select: {
                    chapter_id: true,
                    paragraphs: { select: { para_id: true, notions: { select: { notion_id: true } } } },
                },
            },
        },
    },
} as const;
