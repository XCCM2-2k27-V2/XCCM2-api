/**
 * @fileoverview Chargement des données d'analyse d'une classe (une seule fois, sans contenu de cours
 * ni de réponses), partagé par la route de la classe et la fiche étudiant.
 */

import prisma from "@/lib/prisma";
import type { ClassAnalyticsInput } from "./class-analytics";
import type { NotionInfo } from "./notion-mastery";

export interface ClassAnalyticsData {
    teacherId: string;
    /** passThreshold : valeur réglée sur la classe (null = 50 % par défaut). */
    classroom: { name: string; passThreshold: number | null };
    input: ClassAnalyticsInput;
    /** Notions des cours de la classe, dans l'ordre du cours. */
    notionInfos: NotionInfo[];
}

/** Renvoie null si la classe n'existe pas. Le contrôle d'accès reste à la charge de l'appelant. */
export async function loadClassAnalyticsData(classId: string): Promise<ClassAnalyticsData | null> {
    // 1. Classe, inscrits et identifiants des granules uniquement (pas le contenu des notions)
    const classroom = await prisma.classroom.findUnique({
        where: { id: classId },
        select: {
            name: true,
            teacher_id: true,
            pass_threshold: true,
            enrollments: {
                select: {
                    enrolled_at: true,
                    student: { select: { user_id: true, firstname: true, lastname: true, email: true } },
                },
            },
            projects: {
                select: {
                    project: {
                        select: {
                            pr_id: true,
                            parts: {
                                orderBy: { part_number: "asc" },
                                select: {
                                    part_id: true,
                                    part_title: true,
                                    part_number: true,
                                    chapters: {
                                        orderBy: { chapter_number: "asc" },
                                        select: {
                                            chapter_id: true,
                                            chapter_title: true,
                                            chapter_number: true,
                                            paragraphs: {
                                                orderBy: { para_number: "asc" },
                                                select: {
                                                    para_id: true,
                                                    para_number: true,
                                                    notions: {
                                                        orderBy: { notion_number: "asc" },
                                                        select: { notion_id: true, notion_name: true, notion_number: true },
                                                    },
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        },
    });

    if (!classroom) return null;

    // 2. Identifiants de tous les granules des cours de la classe, et notions dans l'ordre du cours
    const ids = { project: [] as string[], part: [] as string[], chapter: [] as string[], para: [] as string[], notion: [] as string[] };
    const notionInfos: NotionInfo[] = [];
    const seenNotions = new Set<string>();
    for (const { project } of classroom.projects) {
        ids.project.push(project.pr_id);
        for (const part of project.parts) {
            ids.part.push(part.part_id);
            for (const chapter of part.chapters) {
                ids.chapter.push(chapter.chapter_id);
                for (const para of chapter.paragraphs) {
                    ids.para.push(para.para_id);
                    for (const notion of para.notions) {
                        ids.notion.push(notion.notion_id);
                        if (seenNotions.has(notion.notion_id)) continue;
                        seenNotions.add(notion.notion_id);
                        notionInfos.push({
                            notion_id: notion.notion_id,
                            name: notion.notion_name,
                            position: [part.part_number, chapter.chapter_number, para.para_number, notion.notion_number].join("."),
                            partTitle: part.part_title,
                            chapterTitle: chapter.chapter_title,
                        });
                    }
                }
            }
        }
    }

    // 3. Exercices rattachés à ces granules
    const exercises = await prisma.exercise.findMany({
        where: {
            OR: [
                { project_id: { in: ids.project } },
                { part_id: { in: ids.part } },
                { chapter_id: { in: ids.chapter } },
                { para_id: { in: ids.para } },
                { notion_id: { in: ids.notion } },
            ],
        },
        select: { id: true, title: true, type: true, settings: true, notion_id: true },
    });

    // 4. Soumissions des inscrits (sans le contenu des réponses)
    const studentIds = classroom.enrollments.map((e) => e.student.user_id);
    const submissions = await prisma.submission.findMany({
        where: {
            student_id: { in: studentIds },
            exercise_id: { in: exercises.map((e) => e.id) },
        },
        select: { student_id: true, exercise_id: true, score: true, submitted_at: true },
    });

    // 5. Lecture : visites du journal (sans agrégation, pour pouvoir les situer dans le temps)
    const activities = await prisma.learningActivity.findMany({
        where: { classroom_id: classId, student_id: { in: studentIds } },
        select: { student_id: true, type: true, notion_id: true, duration_s: true, started_at: true, last_seen: true },
    });

    // 6. Devoirs de la classe et remises (sans le contenu remis)
    const assignmentRows = await prisma.assignment.findMany({
        where: { classroom_id: classId },
        select: {
            id: true,
            title: true,
            due_date: true,
            max_points: true,
            submissions: { select: { student_id: true, score: true, submitted_at: true } },
        },
        orderBy: { created_at: "asc" },
    });
    const assignments = assignmentRows.map(({ id, title, due_date, max_points }) => ({ id, title, due_date, max_points }));
    const assignmentSubmissions = assignmentRows.flatMap((a) =>
        a.submissions.map((sub) => ({ ...sub, assignment_id: a.id }))
    );

    return {
        teacherId: classroom.teacher_id,
        classroom: { name: classroom.name, passThreshold: classroom.pass_threshold },
        input: {
            enrollments: classroom.enrollments,
            exercises,
            submissions,
            classPassThreshold: classroom.pass_threshold,
            notionIds: [...new Set(ids.notion)],
            activities,
            assignments,
            assignmentSubmissions,
        },
        notionInfos,
    };
}
