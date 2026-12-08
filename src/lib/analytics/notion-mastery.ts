/**
 * @fileoverview Maîtrise par notion : pour chaque notion du cours, taux de lecture et taux de réussite
 * aux exercices qui y sont rattachés, avec un statut pour repérer les notions qui posent problème.
 *
 * Règles (mêmes que le reste du tableau de bord) :
 * - lue = au moins MIN_NOTION_READ_S secondes actives cumulées par l'étudiant sur la notion ;
 * - seuls les exercices rattachés DIRECTEMENT à la notion comptent (un exercice de chapitre ne dit rien
 *   de précis sur une notion donnée) ;
 * - réussite calculée par couple (étudiant, exercice) sur la meilleure tentative notée ;
 *   les couples uniquement en attente de correction sont exclus.
 */

import { getExerciseMaxPoints, groupAttempts, resolvePassThreshold, summarizeAttempts } from "./scoring";
import { MIN_NOTION_READ_S } from "./activity";
import type { ClassAnalyticsInput, Insight } from "./class-analytics";

/** En dessous de ce nombre de couples notés, le taux de réussite n'est pas jugé (trop peu de données). */
export const MIN_EVALUATED_FOR_STATUS = 2;
/** Sous ce taux (%), la notion est « difficile » (réussite) ou « peu lue » (lecture). */
export const PROBLEM_RATE = 50;
/** À partir de ce taux (%) en lecture ET en réussite, la notion est « maîtrisée ». */
export const MASTERED_RATE = 80;

/** no_data : aucun inscrit, ou classe sans aucune lecture ni tentative (début de cours). */
export type NotionStatus = "difficult" | "unread" | "in_progress" | "mastered" | "no_data";

export interface NotionInfo {
    notion_id: string;
    name: string;
    /** Position dans le cours, ex. « 1.2.1.3 » (partie.chapitre.paragraphe.notion). */
    position: string;
    partTitle: string;
    chapterTitle: string;
}

export interface NotionMastery {
    notionId: string;
    name: string;
    position: string;
    partTitle: string;
    chapterTitle: string;
    totalStudents: number;
    // ── Lecture ──
    readers: number;
    /** Lecteurs / inscrits, en %. */
    readingRate: number;
    /** Temps moyen passé par lecteur, en secondes. */
    avgReadingTimeS: number;
    // ── Exercices rattachés ──
    exercises: number;
    /** Couples (étudiant, exercice) notés. */
    evaluated: number;
    /** Couples réussis / couples notés, en % ; null si aucun couple noté. */
    successRate: number | null;
    /** Moyenne des meilleures tentatives, en % ; null si aucune. */
    avgPercent: number | null;
    /** Réussite des étudiants qui ont lu la notion / de ceux qui ne l'ont pas lue. */
    successRateReaders: number | null;
    successRateNonReaders: number | null;
    /** Étudiants ayant au moins un exercice de la notion non réussi (meilleure tentative sous le seuil). */
    strugglingStudents: { user_id: string; name: string; read: boolean }[];
    // ── Diagnostic ──
    status: NotionStatus;
    /** Notion à surveiller (difficile ou peu lue). */
    problem: boolean;
    /** Piste d'action pour l'enseignant, ou null. */
    hint: string | null;
}

const rate = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0);
const rateOrNull = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : null);

export function computeNotionMastery(input: ClassAnalyticsInput, notions: NotionInfo[]): NotionMastery[] {
    const studentIds = input.enrollments.map((e) => e.student.user_id);
    const enrolled = new Set(studentIds);
    const names = new Map(input.enrollments.map((e) => [e.student.user_id, `${e.student.firstname} ${e.student.lastname}`.trim()]));
    const totalStudents = studentIds.length;

    // Temps cumulé par (étudiant, notion)
    const readingTime = new Map<string, number>();
    for (const a of input.activities ?? []) {
        if (a.type !== "NOTION_READ" || !a.notion_id || !enrolled.has(a.student_id)) continue;
        const key = `${a.student_id}::${a.notion_id}`;
        readingTime.set(key, (readingTime.get(key) ?? 0) + a.duration_s);
    }

    // Exercices par notion, avec leur barème et leur seuil
    const exercisesByNotion = new Map<string, { id: string; max: number; threshold: number }[]>();
    for (const ex of input.exercises) {
        if (!ex.notion_id) continue;
        const list = exercisesByNotion.get(ex.notion_id) ?? [];
        list.push({ id: ex.id, max: getExerciseMaxPoints(ex.settings), threshold: resolvePassThreshold(ex.settings, input.classPassThreshold) });
        exercisesByNotion.set(ex.notion_id, list);
    }
    // La classe a-t-elle commencé ? Sans aucune lecture ni tentative, rien n'est encore signalé.
    const classStarted =
        readingTime.size > 0 || input.submissions.some((s) => enrolled.has(s.student_id));

    const groups = groupAttempts(
        input.submissions.filter((s) => enrolled.has(s.student_id)),
        (s) => s.exercise_id
    );

    return notions.map((notion) => {
        const isReader = (id: string) => (readingTime.get(`${id}::${notion.notion_id}`) ?? 0) >= MIN_NOTION_READ_S;
        const readerIds = studentIds.filter(isReader);
        const readingTotal = readerIds.reduce((n, id) => n + (readingTime.get(`${id}::${notion.notion_id}`) ?? 0), 0);

        const exercises = exercisesByNotion.get(notion.notion_id) ?? [];
        let evaluated = 0, passed = 0, percentSum = 0;
        const byReading = { readers: { evaluated: 0, passed: 0 }, others: { evaluated: 0, passed: 0 } };
        const struggling = new Set<string>();
        for (const id of studentIds) {
            for (const ex of exercises) {
                const attempts = groups.get(`${id}::${ex.id}`);
                if (!attempts) continue;
                const summary = summarizeAttempts(attempts, ex.max, ex.threshold);
                if (summary.passed === null) continue; // seulement en attente de correction
                evaluated++;
                percentSum += summary.bestPercent ?? 0;
                const bucket = isReader(id) ? byReading.readers : byReading.others;
                bucket.evaluated++;
                if (summary.passed) {
                    passed++;
                    bucket.passed++;
                } else {
                    struggling.add(id);
                }
            }
        }

        const readingRate = rate(readerIds.length, totalStudents);
        const successRate = rateOrNull(passed, evaluated);
        const successRateReaders = rateOrNull(byReading.readers.passed, byReading.readers.evaluated);
        const successRateNonReaders = rateOrNull(byReading.others.passed, byReading.others.evaluated);

        const judged = successRate !== null && evaluated >= MIN_EVALUATED_FOR_STATUS;
        let status: NotionStatus;
        if (totalStudents === 0 || (!classStarted && evaluated === 0)) status = "no_data";
        else if (judged && successRate < PROBLEM_RATE) status = "difficult";
        else if (totalStudents > 0 && readingRate < PROBLEM_RATE) status = "unread";
        else if (readingRate >= MASTERED_RATE && (exercises.length === 0 || (judged && successRate >= MASTERED_RATE))) status = "mastered";
        else status = "in_progress";

        return {
            notionId: notion.notion_id,
            name: notion.name,
            position: notion.position,
            partTitle: notion.partTitle,
            chapterTitle: notion.chapterTitle,
            totalStudents,
            readers: readerIds.length,
            readingRate,
            avgReadingTimeS: readerIds.length > 0 ? Math.round(readingTotal / readerIds.length) : 0,
            exercises: exercises.length,
            evaluated,
            successRate,
            avgPercent: evaluated > 0 ? Math.round((percentSum / evaluated) * 10) / 10 : null,
            successRateReaders,
            successRateNonReaders,
            strugglingStudents: [...struggling]
                .map((id) => ({ user_id: id, name: names.get(id) ?? id, read: isReader(id) }))
                .sort((a, b) => a.name.localeCompare(b.name, "fr")),
            status,
            problem: status === "difficult" || status === "unread",
            hint: hintFor(status, readingRate, successRateReaders, successRateNonReaders, exercises.length),
        };
    });
}

function hintFor(
    status: NotionStatus,
    readingRate: number,
    successReaders: number | null,
    successNonReaders: number | null,
    exercises: number
): string | null {
    if (status === "difficult") {
        if (readingRate < PROBLEM_RATE) return "Peu lue et peu réussie : inciter les étudiants à lire la notion avant les exercices.";
        if (successReaders !== null && successReaders < PROBLEM_RATE)
            return "Échecs même après lecture : revoir l'explication ou la difficulté des exercices.";
        return "Taux de réussite faible : prévoir une remédiation sur cette notion.";
    }
    if (status === "unread") {
        if (successReaders !== null && successNonReaders !== null && successReaders > successNonReaders)
            return `Ceux qui l'ont lue réussissent mieux (${successReaders} % contre ${successNonReaders} %) : la lecture est à encourager.`;
        return "Notion peu lue : la mettre en avant auprès de la classe.";
    }
    if (status === "mastered" && exercises === 0) return "Lue par la classe, mais aucun exercice ne permet d'en vérifier la maîtrise.";
    return null;
}

/** Constat pour le bloc « Analyses & Suggestions ». */
export function notionInsight(mastery: NotionMastery[]): Insight | null {
    const problems = mastery.filter((n) => n.problem);
    if (problems.length === 0) return null;
    const difficult = problems.filter((n) => n.status === "difficult");
    const listed = [...difficult, ...problems.filter((n) => n.status === "unread")].slice(0, 3).map((n) => `« ${n.name} »`);
    const more = problems.length > listed.length ? ` et ${problems.length - listed.length} autre(s)` : "";
    return {
        type: "warning",
        icon: "🧭",
        title: `${problems.length} notion${problems.length > 1 ? "s" : ""} à revoir`,
        description: `${listed.join(", ")}${more}. ${difficult.length} difficile(s), ${problems.length - difficult.length} peu lue(s) — voir l'onglet Notions.`,
    };
}
