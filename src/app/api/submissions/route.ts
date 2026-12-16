import { NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import {
    successResponse,
    errorResponse,
    forbiddenResponse,
    notFoundResponse,
    serverErrorResponse,
    unauthorizedResponse,
} from "@/utils/api-response";
import { gradeWithModel, type AiGrade } from "@/lib/ai/grading";
import { isAiConfigured } from "@/lib/ai/provider";
import { enforceAiRateLimit } from "@/lib/rateLimit";
import { getExerciseMaxPoints } from "@/lib/analytics/scoring";
import {
    collectGranuleIds,
    computeLearningPathProgress,
    exercisesInGranulesWhere,
    gradingFields,
    projectIdTreeSelect,
    type SubmissionStatusValue,
} from "@/lib/learning-path";
import { FRONT_PAGES } from "@/lib/routes";

/**
 * @openapi
 * components:
 *   schemas:
 *     SubmissionGrading:
 *       type: object
 *       description: Champs de notation calculés avec les règles partagées (src/lib/analytics/scoring.ts)
 *       properties:
 *         status: { type: string, enum: [AUTO_GRADED, PENDING_REVIEW, GRADED] }
 *         maxPoints: { type: number, description: "Barème de l'exercice" }
 *         passThreshold: { type: number, description: "Seuil de réussite appliqué, en %" }
 *         percent: { type: number, nullable: true, description: "Score en % du barème ; null si en attente de correction" }
 *         passed: { type: boolean, nullable: true, description: "Réussi (isPassed) ; null si en attente de correction" }
 * /api/submissions:
 *   get:
 *     tags:
 *       - Exercises
 *     summary: Récupérer les soumissions
 *     description: >
 *       Sans `review` : historique des tentatives de l'utilisateur, pour un exercice ou un projet.
 *       Chaque soumission porte `status`, `percent` et `passed`. Avec `project_id`, la réponse contient
 *       aussi `progress` (points d'étape, échecs répétés, notions à réviser).
 *       Avec `review` (enseignant de la classe uniquement) : soumissions des inscrits de la classe
 *       à corriger (`pending`), déjà notées (`graded`) ou toutes (`all`), avec la proposition de l'IA.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: exercise_id
 *         schema: { type: string }
 *       - in: query
 *         name: project_id
 *         schema: { type: string }
 *       - in: query
 *         name: classroom_id
 *         schema: { type: string }
 *         description: "Classe de lecture : applique son seuil de réussite. Obligatoire avec review."
 *       - in: query
 *         name: review
 *         schema: { type: string, enum: [pending, graded, all] }
 *     responses:
 *       200:
 *         description: Liste des soumissions
 *       403:
 *         description: Classe non accessible (review réservé à l'enseignant)
 *   post:
 *     tags:
 *       - Exercises
 *     summary: Soumettre un exercice
 *     description: >
 *       Corrige automatiquement QCU, QCM, textes à trous et QRO exactes. En classe (`classroom_id`),
 *       une QRO non exacte ou une QROA reçoit une proposition de note de l'IA et reste en attente
 *       de validation par l'enseignant (`status = PENDING_REVIEW`, `score = null`). Sans `classroom_id`, la classe
 *       est déduite des inscriptions de l'étudiant : passer par le lecteur public ne contourne pas la validation.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [exercise_id, answers]
 *             properties:
 *               exercise_id: { type: string }
 *               answers: { type: object, description: "Réponses formatées selon le type d'exercice" }
 *               classroom_id: { type: string, description: "Classe dans laquelle l'exercice est fait. Absent : la classe est déduite si l'étudiant est inscrit à une classe dont un cours contient l'exercice" }
 *     responses:
 *       201:
 *         description: Soumission enregistrée (score, feedback, status, percent, passed)
 *   patch:
 *     tags:
 *       - Exercises
 *     summary: Valider ou réviser la note d'une soumission (enseignant)
 *     description: >
 *       Valide la proposition de l'IA (`accept_ai`) ou fixe une note (`score`), puis passe la soumission
 *       en `GRADED`. Sur une soumission déjà notée, c'est une révision : l'ancienne note est conservée
 *       dans `grade_history` (modèle SubmissionReview). Réservé à l'enseignant de la classe de la soumission.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [submission_id]
 *             properties:
 *               submission_id: { type: string }
 *               classroom_id: { type: string, description: "Obligatoire si la soumission n'a pas encore de correction (classe inconnue)" }
 *               accept_ai: { type: boolean, description: "Retenir la note proposée par l'IA (exclusif avec score)" }
 *               score: { type: number, minimum: 0, description: "Note dans le barème de l'exercice" }
 *               feedback: { type: string, nullable: true }
 *               reason: { type: string, description: "Motif d'une révision" }
 *     responses:
 *       200:
 *         description: Note enregistrée
 *       400:
 *         description: Note absente ou hors barème, ou pas de proposition IA à valider
 *       403:
 *         description: Réservé à l'enseignant de la classe
 *       404:
 *         description: Soumission introuvable dans cette classe
 */

const objectId = z.string().regex(/^[a-f0-9]{24}$/i, "Identifiant invalide");

type ClassroomContext = { id: string; teacher_id: string; pass_threshold: number | null };

/** Exercices des cours de la classe (identifiants). */
async function classroomExerciseIds(classroomId: string): Promise<string[]> {
    const links = await prisma.classroomProject.findMany({
        where: { classroom_id: classroomId },
        select: { project: { select: projectIdTreeSelect } },
    });
    const projects = links.map((l) => l.project).filter(Boolean);
    if (projects.length === 0) return [];
    const exercises = await prisma.exercise.findMany({
        where: exercisesInGranulesWhere(collectGranuleIds(projects)),
        select: { id: true },
    });
    return exercises.map((e) => e.id);
}

type ExerciseLocation = {
    project_id: string | null;
    part_id: string | null;
    chapter_id: string | null;
    para_id: string | null;
    notion_id: string | null;
};

const CLASSROOM_SELECT = { id: true, teacher_id: true, pass_threshold: true } as const;

/**
 * Cours (projet) d'un exercice : `project_id` quand il est renseigné (cas de l'éditeur),
 * sinon remonté depuis son granule en une requête.
 */
async function exerciseProjectId(ex: ExerciseLocation): Promise<string | null> {
    if (ex.project_id) return ex.project_id;
    if (ex.part_id) {
        return (await prisma.part.findUnique({ where: { part_id: ex.part_id }, select: { parent_pr: true } }))?.parent_pr ?? null;
    }
    if (ex.chapter_id) {
        return (await prisma.chapter.findUnique({ where: { chapter_id: ex.chapter_id }, select: { part: { select: { parent_pr: true } } } }))?.part?.parent_pr ?? null;
    }
    if (ex.para_id) {
        return (await prisma.paragraph.findUnique({ where: { para_id: ex.para_id }, select: { chapter: { select: { part: { select: { parent_pr: true } } } } } }))?.chapter?.part?.parent_pr ?? null;
    }
    if (ex.notion_id) {
        return (await prisma.notion.findUnique({ where: { notion_id: ex.notion_id }, select: { paragraph: { select: { chapter: { select: { part: { select: { parent_pr: true } } } } } } } }))?.paragraph?.chapter?.part?.parent_pr ?? null;
    }
    return null;
}

/**
 * Classes de l'étudiant qui contiennent ce cours, la plus récemment rejointe d'abord :
 * une seule requête (liens classe ↔ cours dont la classe compte l'étudiant parmi ses inscrits).
 */
async function studentClassroomsForProject(studentId: string, projectId: string): Promise<ClassroomContext[]> {
    const links = await prisma.classroomProject.findMany({
        where: { project_id: projectId, classroom: { enrollments: { some: { student_id: studentId } } } },
        select: { classroom: { select: { ...CLASSROOM_SELECT, enrollments: { where: { student_id: studentId }, select: { enrolled_at: true } } } } },
    });
    return links
        .map((l) => l.classroom)
        .filter((c) => c && c.teacher_id !== studentId)
        .sort((a, b) => (b.enrollments[0]?.enrolled_at?.getTime() ?? 0) - (a.enrollments[0]?.enrolled_at?.getTime() ?? 0))
        .map(({ enrollments, ...c }) => { void enrollments; return c; });
}

/**
 * Classe dans laquelle l'étudiant fait cet exercice quand le client ne l'indique pas
 * (lecteur public, bibliothèque…). Sans cela, une QRO/QROA d'un élève inscrit serait notée
 * directement par l'IA et compterait dans les statistiques sans validation de l'enseignant.
 * Plusieurs classes partagent le cours : la plus récemment rejointe. La copie y est ensuite
 * rattachée explicitement (SubmissionReview) : elle n'apparaît que dans cette classe.
 */
async function inferClassroom(studentId: string, exercise: ExerciseLocation): Promise<ClassroomContext | null> {
    const projectId = await exerciseProjectId(exercise);
    return projectId ? (await studentClassroomsForProject(studentId, projectId))[0] ?? null : null;
}

/** Classe de lecture d'un cours quand le client ne l'indique pas (même seuil dans les deux lecteurs). */
async function inferClassroomForProject(studentId: string, projectId: string): Promise<ClassroomContext | null> {
    return (await studentClassroomsForProject(studentId, projectId))[0] ?? null;
}

/** L'exercice fait-il partie d'un cours de la classe ? (une requête, au lieu de relire l'arbre de la classe) */
async function classroomContainsExercise(classroomId: string, exercise: ExerciseLocation): Promise<boolean> {
    const projectId = await exerciseProjectId(exercise);
    if (!projectId) return false;
    return !!(await prisma.classroomProject.findFirst({ where: { classroom_id: classroomId, project_id: projectId }, select: { id: true } }));
}

async function isEnrolled(studentId: string, classroomId: string): Promise<boolean> {
    const enrollment = await prisma.enrollment.findUnique({
        where: { student_id_classroom_id: { student_id: studentId, classroom_id: classroomId } },
        select: { id: true },
    });
    return !!enrollment;
}

/** Correction d'une soumission (modèle SubmissionReview, propre au parcours étudiant). */
type ReviewInfo = {
    submission_id: string;
    classroom_id: string;
    ai_score: number | null;
    ai_feedback: string | null;
    reviewed_by: string | null;
    reviewed_at: Date | null;
    grade_history: unknown[];
};

/** Corrections des soumissions données, par identifiant de soumission. */
async function reviewsBySubmission(submissionIds: string[]): Promise<Map<string, ReviewInfo>> {
    if (submissionIds.length === 0) return new Map();
    const reviews = await prisma.submissionReview.findMany({
        where: { submission_id: { in: submissionIds } },
        select: {
            submission_id: true, classroom_id: true, ai_score: true, ai_feedback: true,
            reviewed_by: true, reviewed_at: true, grade_history: true,
        },
    });
    return new Map(reviews.map((r) => [r.submission_id, r]));
}

/** Vue enseignant : la soumission et le détail de sa correction, à plat. */
function withReview<T extends Record<string, unknown>>(submission: T, review: ReviewInfo | null | undefined) {
    return {
        ...submission,
        classroom_id: review?.classroom_id ?? null,
        ai_score: review?.ai_score ?? null,
        ai_feedback: review?.ai_feedback ?? null,
        reviewed_by: review?.reviewed_by ?? null,
        reviewed_at: review?.reviewed_at ?? null,
        grade_history: review?.grade_history ?? [],
    };
}

/**
 * Vue étudiant : la proposition de l'IA n'est pas montrée avant validation. `revised` indique
 * qu'une note déjà donnée a été remplacée (une simple validation d'une copie en attente ne compte pas).
 */
function forStudent<T extends Record<string, unknown>>(submission: T, review: ReviewInfo | null | undefined) {
    const history = (review?.grade_history ?? []) as { status?: string | null }[];
    return { ...submission, revised: history.some((h) => h.status && h.status !== "PENDING_REVIEW") };
}

export async function GET(request: NextRequest) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const { searchParams } = new URL(request.url);
        const exerciseId = searchParams.get("exercise_id");
        const projectId = searchParams.get("project_id");
        const classroomId = searchParams.get("classroom_id");
        const review = searchParams.get("review");

        // Classe éventuelle : son seuil s'applique ; elle doit être accessible à l'utilisateur.
        let classroom: ClassroomContext | null = null;
        if (classroomId) {
            if (!objectId.safeParse(classroomId).success) return notFoundResponse("Classe non trouvée");
            classroom = await prisma.classroom.findUnique({
                where: { id: classroomId },
                select: { id: true, teacher_id: true, pass_threshold: true },
            });
            if (!classroom) return notFoundResponse("Classe non trouvée");
            if (classroom.teacher_id !== userId && !(await isEnrolled(userId, classroom.id))) {
                return forbiddenResponse("Vous n'êtes pas inscrit à cette classe");
            }
        }

        // ═══════ FILE DE CORRECTION (enseignant) ═══════
        if (review) {
            if (!["pending", "graded", "all"].includes(review)) {
                return errorResponse("review doit valoir pending, graded ou all", undefined, 400);
            }
            if (!classroom) return errorResponse("classroom_id est requis avec review", undefined, 400);
            if (classroom.teacher_id !== userId) return forbiddenResponse("Réservé à l'enseignant de la classe");

            const enrollments = await prisma.enrollment.findMany({
                where: { classroom_id: classroom.id },
                select: { student_id: true },
            });
            let exerciseIds = await classroomExerciseIds(classroom.id);
            if (exerciseId) exerciseIds = exerciseIds.filter((id) => id === exerciseId);

            const submissions = await prisma.submission.findMany({
                where: {
                    student_id: { in: enrollments.map((e) => e.student_id) },
                    exercise_id: { in: exerciseIds },
                    ...(review === "pending" && { score: null }),
                    ...(review === "graded" && { score: { not: null } }),
                },
                orderBy: { submitted_at: review === "pending" ? "asc" : "desc" },
                include: {
                    exercise: { select: { id: true, type: true, title: true, description: true, parameters: true, settings: true } },
                    student: { select: { user_id: true, firstname: true, lastname: true, email: true } },
                },
            });

            const reviews = await reviewsBySubmission(submissions.map((s) => s.id));
            return successResponse("Soumissions de la classe récupérées", {
                submissions: submissions
                    // Une tentative corrigée dans une autre classe ne concerne pas cet enseignant
                    .filter((s) => { const r = reviews.get(s.id); return !r || r.classroom_id === classroom!.id; })
                    .map((s) => ({
                        ...withReview(s, reviews.get(s.id)),
                        ...gradingFields(s, s.exercise.settings, classroom!.pass_threshold),
                    })),
            });
        }

        // ═══════ HISTORIQUE DE L'ÉTUDIANT ═══════
        const filter: Record<string, unknown> = { student_id: userId };
        if (exerciseId) filter.exercise_id = exerciseId;

        // Exercices du projet : pour filtrer les soumissions et calculer la progression
        let projectExercises: {
            id: string; title: string; type: string; settings: unknown;
            notion_id: string | null; para_id: string | null; chapter_id: string | null;
            part_id: string | null; project_id: string | null;
        }[] | null = null;

        if (projectId) {
            const project = await prisma.project.findUnique({
                where: { pr_id: projectId },
                select: projectIdTreeSelect,
            });

            if (project) {
                projectExercises = await prisma.exercise.findMany({
                    where: exercisesInGranulesWhere(collectGranuleIds([project])),
                    orderBy: { order: "asc" },
                    select: {
                        id: true, title: true, type: true, settings: true,
                        notion_id: true, para_id: true, chapter_id: true, part_id: true, project_id: true,
                    },
                });
                filter.exercise_id = exerciseId
                    ? (projectExercises.some((e) => e.id === exerciseId) ? exerciseId : { in: [] })
                    : { in: projectExercises.map((e) => e.id) };
            }
        }

        const submissions = await prisma.submission.findMany({
            where: filter,
            orderBy: { submitted_at: "desc" },
            include: {
                exercise: {
                    select: { id: true, type: true, title: true, settings: true }
                }
            }
        });

        // Sans classe indiquée : celle de l'étudiant qui contient ce cours (ou cet exercice), pour que
        // « réussi » et le déblocage de la suite soient les mêmes dans les deux lecteurs
        if (!classroom && projectId && projectExercises) classroom = await inferClassroomForProject(userId, projectId);
        else if (!classroom && exerciseId) {
            const location = await prisma.exercise.findUnique({
                where: { id: exerciseId },
                select: { project_id: true, part_id: true, chapter_id: true, para_id: true, notion_id: true },
            });
            if (location) classroom = await inferClassroom(userId, location);
        }
        const threshold = classroom?.pass_threshold ?? null;
        const reviews = await reviewsBySubmission(submissions.map((s) => s.id));
        const data: Record<string, unknown> = {
            submissions: submissions.map((s) => ({
                ...forStudent(s, reviews.get(s.id)),
                ...gradingFields(s, s.exercise.settings, threshold),
            })),
        };
        if (projectExercises) {
            data.progress = computeLearningPathProgress(projectExercises, submissions, threshold);
        }

        return successResponse("Soumissions récupérées", data);

    } catch (error) {
        console.error("Erreur récupération soumissions:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}

/** Vrai si la correction par l'IA est configurée (sinon aucun appel au modèle, donc pas de limite). */
function hasAiGradingKey(): boolean {
    return isAiConfigured();
}

/**
 * Proposition de note par l'IA, via le point d'accès unique au modèle (src/lib/ai/provider.ts).
 * @returns null si l'IA n'est pas configurée ou a échoué
 */
async function proposeAiGrade(input: {
    question: string;
    expected: string;
    answer: string;
    maxPoints: number;
}): Promise<AiGrade | null> {
    try {
        const prompt = `Évalue la réponse de l'étudiant par rapport à la réponse attendue pour la question donnée.
Donne un score sur ${input.maxPoints} et un feedback constructif en français.

QUESTION : ${input.question}
RÉPONSE ATTENDUE (CONCEPTS CLÉS) : ${input.expected}
RÉPONSE ÉTUDIANT : ${input.answer}

FORMAT JSON STRICT :
{
  "score": number,
  "feedback": "string"
}`;
        const grade = await gradeWithModel(prompt, input.maxPoints);
        return grade && { ...grade, feedback: grade.feedback || "Évaluation terminée." };
    } catch (e) {
        console.error("Erreur proposition de note IA:", e);
        return null;
    }
}

const PENDING_FEEDBACK = "📝 Réponse enregistrée. Votre enseignant validera la note.";

/**
 * POST: Soumettre une réponse à un exercice
 * Body: { exercise_id, answers, classroom_id? }
 */
export async function POST(request: NextRequest) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);

        const body = await request.json();
        const { exercise_id, answers, classroom_id } = body;

        if (!exercise_id || answers === undefined) {
            return errorResponse("exercise_id et answers sont requis", undefined, 400);
        }

        // Récupérer l'exercice avec les réponses
        const exercise = await prisma.exercise.findUnique({
            where: { id: exercise_id }
        });

        if (!exercise) return errorResponse("Exercice non trouvé", undefined, 404);

        // Classe de la tentative : seul un inscrit y soumet ; l'enseignant qui teste reste hors classe.
        let classroom: ClassroomContext | null = null;
        if (classroom_id !== undefined && classroom_id !== null) {
            if (typeof classroom_id !== "string" || !objectId.safeParse(classroom_id).success) {
                return notFoundResponse("Classe non trouvée");
            }
            const found = await prisma.classroom.findUnique({
                where: { id: classroom_id },
                select: { id: true, teacher_id: true, pass_threshold: true },
            });
            if (!found) return notFoundResponse("Classe non trouvée");
            if (found.teacher_id !== userId) {
                if (!(await isEnrolled(userId, found.id))) return forbiddenResponse("Vous n'êtes pas inscrit à cette classe");
                if (!(await classroomContainsExercise(found.id, exercise))) {
                    return notFoundResponse("Cet exercice ne fait pas partie des cours de la classe");
                }
                classroom = found;
            }
        } else {
            classroom = await inferClassroom(userId, exercise);
        }
        const inClassroom = classroom !== null;

        // Nombre de tentatives déjà effectuées
        const existingCount = await prisma.submission.count({
            where: { student_id: userId, exercise_id }
        });

        // Vérifier les tentatives max
        const settings = exercise.settings as any;
        if (settings?.maxAttempts) {
            if (existingCount >= settings.maxAttempts) {
                return errorResponse(`Nombre maximum de tentatives atteint (${settings.maxAttempts})`, undefined, 403);
            }
        }

        // ═══════ CORRECTION ═══════
        let score: number | null = null;
        let feedback: string | null = null;
        let aiScore: number | null = null;
        let aiFeedback: string | null = null;
        let forcePending = false;
        const params = exercise.parameters as any;
        const maxPoints = getExerciseMaxPoints(settings);
        const isLastAttempt = settings?.maxAttempts ? (existingCount + 1 >= settings.maxAttempts) : true;

        switch (exercise.type) {
            case 'QCU': {
                const selectedId = answers.selectedOptionId;
                const correctOption = params.options?.find((o: any) => o.isCorrect);
                const isCorrect = selectedId === correctOption?.id;

                score = isCorrect ? maxPoints : 0;
                feedback = isCorrect
                    ? "✅ Bonne réponse !"
                    : isLastAttempt
                        ? `❌ Incorrect. La bonne réponse était : "${correctOption?.text}"`
                        : "❌ Incorrect. Réessayez !";
                break;
            }

            case 'QCM': {
                const selectedIds: string[] = answers.selectedOptionIds || [];
                const correctIds = (params.options || []).filter((o: any) => o.isCorrect).map((o: any) => o.id);
                const correctSelected = selectedIds.filter((id: string) => correctIds.includes(id)).length;
                const wrongSelected = selectedIds.filter((id: string) => !correctIds.includes(id)).length;
                const totalCorrect = correctIds.length;
                // Score partiel : chaque bonne réponse vaut des points, chaque mauvaise en retire
                const rawScore = totalCorrect > 0 ? Math.max(0, (correctSelected - wrongSelected) / totalCorrect) : 0;
                score = Math.round(rawScore * maxPoints * 100) / 100;
                feedback = score === maxPoints
                    ? "✅ Toutes les bonnes réponses !"
                    : `${correctSelected}/${totalCorrect} bonnes réponses sélectionnées.`;
                break;
            }

            case 'QRO': {
                const studentAnswer = (answers.text || '').trim();
                const expected = (params.expectedAnswer || '').trim();
                const caseSensitive = params.caseSensitive || false;
                const isExact = caseSensitive
                    ? studentAnswer === expected
                    : studentAnswer.toLowerCase() === expected.toLowerCase();

                // Réponse exacte ou vide : notée tout de suite, sans IA
                if (isExact || !studentAnswer) {
                    score = isExact ? maxPoints : 0;
                    feedback = isExact ? "✅ Bonne réponse !" : "❌ Aucune réponse fournie.";
                    break;
                }

                // Sinon : l'IA évalue le sens, pas les mots (appel au modèle : limite de débit)
                const limitedQro = hasAiGradingKey() ? await enforceAiRateLimit(userId, "grading") : null;
                if (limitedQro) return limitedQro;
                const proposal = await proposeAiGrade({ question: params.question || exercise.title, expected, answer: studentAnswer, maxPoints });
                if (inClassroom) {
                    forcePending = true;
                    aiScore = proposal?.score ?? null;
                    aiFeedback = proposal?.feedback ?? null;
                    feedback = PENDING_FEEDBACK;
                } else if (proposal) {
                    score = proposal.score;
                    feedback = `🤖 (IA) ${proposal.feedback}`;
                } else {
                    // Hors classe et sans IA : comparaison exacte, comme avant
                    score = 0;
                    feedback = isLastAttempt
                        ? `❌ Incorrect. La réponse attendue était : "${expected}"`
                        : "❌ Incorrect. Réessayez !";
                }
                break;
            }

            case 'FILL_BLANKS': {
                const blanks = params.blanks || [];
                const studentBlanks = answers.blanks || {};
                let correctCount = 0;
                blanks.forEach((blank: any) => {
                    const studentVal = (studentBlanks[blank.id] || '').trim().toLowerCase();
                    const expected = (blank.answer || '').trim().toLowerCase();
                    const alternatives = (blank.alternatives || []).map((a: string) => a.trim().toLowerCase());
                    if (studentVal === expected || alternatives.includes(studentVal)) {
                        correctCount++;
                    }
                });
                score = blanks.length > 0 ? Math.round((correctCount / blanks.length) * maxPoints * 100) / 100 : 0;
                feedback = `${correctCount}/${blanks.length} trous correctement remplis.`;
                break;
            }

            case 'QROA': {
                const studentAnswer = (answers.text || '').trim();
                // L'éditeur enregistre les critères d'une QROA dans evaluationPrompt
                const expectedContext = (params.expectedAnswer || params.evaluationPrompt || '').trim();

                if (!studentAnswer) {
                    score = 0;
                    feedback = "❌ Aucune réponse fournie.";
                    break;
                }

                const limitedQroa = hasAiGradingKey() ? await enforceAiRateLimit(userId, "grading") : null;
                if (limitedQroa) return limitedQroa;
                const proposal = await proposeAiGrade({ question: params.question || exercise.title, expected: expectedContext, answer: studentAnswer, maxPoints });
                if (inClassroom) {
                    forcePending = true;
                    aiScore = proposal?.score ?? null;
                    aiFeedback = proposal?.feedback ?? null;
                    feedback = PENDING_FEEDBACK;
                } else if (proposal) {
                    score = proposal.score;
                    feedback = `🤖 (IA) ${proposal.feedback}`;
                } else {
                    score = null;
                    feedback = "📝 Votre réponse a été soumise. La correction automatique n'est pas disponible.";
                }
                break;
            }

            case 'CODE': {
                const studentCode = (answers.code || '').trim();
                const language = answers.language || params.language;
                const testCases = params.testCases || [];
                const questionText = exercise.title;

                if (!studentCode) {
                    score = 0;
                    feedback = "❌ Aucun code fourni.";
                    break;
                }

                if (!hasAiGradingKey()) {
                    score = null;
                    feedback = "💻 Mode Démo : Votre code a été soumis. L'évaluation IA n'est pas configurée.";
                    break;
                }

                const limitedCode = await enforceAiRateLimit(userId, "grading");
                if (limitedCode) return limitedCode;

                try {
                    const prompt = `Tu es un expert en programmation et un correcteur automatique.
Évalue le code fourni par l'étudiant pour l'exercice suivant.
Langage : ${language}
Énoncé : ${questionText}
Test cases (si fournis) : ${JSON.stringify(testCases)}

CODE ÉTUDIANT :
\`\`\`${language}
${studentCode}
\`\`\`

Analyse la syntaxe, la logique et si le code répond à l'énoncé.
Donne un score sur ${maxPoints} et un feedback constructif en français.

FORMAT JSON STRICT :
{
  "score": number,
  "feedback": "string"
}`;

                    const grade = await gradeWithModel(prompt, maxPoints);
                    if (!grade) {
                        score = null;
                        feedback = "💻 Mode Démo : Votre code a été soumis. L'évaluation IA n'est pas configurée.";
                        break;
                    }
                    score = grade.score;
                    feedback = `🤖 (IA) ${grade.feedback || "Code évalué."}`;
                } catch (e) {
                    console.error("Erreur correction IA CODE:", e);
                    score = null;
                    feedback = "💻 Erreur technique lors de la correction IA de votre code. Le professeur le validera manuellement.";
                }
                break;
            }
        }

        // Invariant partagé avec le suivi : score = null <=> en attente de correction
        if (forcePending) score = null;
        const status: SubmissionStatusValue = score === null ? "PENDING_REVIEW" : "AUTO_GRADED";

        // Soumission et correction en attente écrites ensemble : jamais l'une sans l'autre
        const submission = await prisma.$transaction(async (tx) => {
            const created = await tx.submission.create({
                data: {
                    student_id: userId,
                    exercise_id,
                    answers,
                    score,
                    feedback,
                    status,
                }
            });

            // En classe, toute copie est rattachée explicitement à SA classe (indiquée ou déduite),
            // qu'elle soit notée automatiquement ou en attente : la file de correction, la révision
            // et la validation ne dépendent plus des inscriptions de l'élève au moment de la lecture.
            if (classroom) {
                await tx.submissionReview.create({
                    data: {
                        submission_id: created.id,
                        classroom_id: classroom.id,
                        ai_score: aiScore,
                        ai_feedback: aiFeedback,
                        grade_history: [],
                    },
                });
            }
            return created;
        });

        // Prévenir l'enseignant qu'une copie attend sa validation (sans bloquer la réponse)
        if (status === "PENDING_REVIEW" && classroom) {
            try {
                await prisma.notification.create({
                    data: {
                        user_id: classroom.teacher_id,
                        type: "SUBMISSION_TO_REVIEW",
                        message: `Une réponse à « ${exercise.title} » attend votre validation.`,
                        link: FRONT_PAGES.classroomSubmissions(classroom.id),
                    },
                });
            } catch (e) {
                console.error("Notification de correction non envoyée:", e);
            }
        }

        const grading = gradingFields(submission, exercise.settings, classroom?.pass_threshold ?? null);
        return successResponse("Réponse soumise", {
            submission: { ...forStudent(submission, null), ...grading },
            result: {
                score,
                maxPoints,
                feedback,
                status,
                percent: grading.percent,
                passed: grading.passed,
                passThreshold: grading.passThreshold,
                pendingReview: status === "PENDING_REVIEW",
                isAutoGraded: status === "AUTO_GRADED",
                isPerfect: score === maxPoints,
            }
        }, 201);

    } catch (error) {
        console.error("Erreur soumission:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}

const reviewSchema = z.object({
    submission_id: objectId,
    classroom_id: objectId.optional(),
    accept_ai: z.boolean().optional(),
    score: z.number().min(0, "La note ne peut pas être négative").optional(),
    feedback: z.string().trim().max(5000).nullable().optional(),
    reason: z.string().trim().max(500).optional(),
    // État de la copie vu par l'enseignant (facultatif) : refus 409 s'il a changé entre-temps
    // (autre onglet, autre enseignant, double clic)
    expected_status: z.enum(["AUTO_GRADED", "PENDING_REVIEW", "GRADED"]).optional(),
    expected_score: z.number().nullable().optional(),
}).refine((d) => d.accept_ai === true || d.score !== undefined, {
    message: "Indiquez une note (score) ou validez la proposition de l'IA (accept_ai)",
    path: ["score"],
}).refine((d) => !(d.accept_ai === true && d.score !== undefined), {
    // Sinon la note de l'enseignant serait présentée comme la proposition de l'IA validée
    message: "Choisissez : valider la proposition de l'IA (accept_ai) ou donner votre note (score), pas les deux",
    path: ["accept_ai"],
});

/**
 * PATCH: Valider ou réviser la note d'une soumission (enseignant de la classe)
 * Body: { submission_id, classroom_id?, accept_ai?, score?, feedback?, reason? }
 */
export async function PATCH(request: NextRequest) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return unauthorizedResponse("Utilisateur non authentifié");

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return errorResponse("Corps JSON invalide", undefined, 400);
        }
        const parsed = reviewSchema.safeParse(body);
        if (!parsed.success) {
            return errorResponse(parsed.error.issues[0]?.message ?? "Données invalides", undefined, 400);
        }
        const input = parsed.data;

        const submission = await prisma.submission.findUnique({
            where: { id: input.submission_id },
            include: { exercise: { select: { id: true, title: true, type: true, settings: true, project_id: true, part_id: true, chapter_id: true, para_id: true, notion_id: true } } },
        });
        if (!submission) return notFoundResponse("Soumission non trouvée");
        const review = await prisma.submissionReview.findUnique({ where: { submission_id: submission.id } });

        // Classe de la correction ; une soumission sans correction se rattache à la classe indiquée
        if (review && input.classroom_id && review.classroom_id !== input.classroom_id) {
            return notFoundResponse("Soumission non trouvée dans cette classe");
        }
        const classId = review?.classroom_id ?? input.classroom_id;
        if (!classId) return errorResponse("classroom_id est requis pour cette soumission", undefined, 400);

        const classroom = await prisma.classroom.findUnique({
            where: { id: classId },
            select: { id: true, teacher_id: true, pass_threshold: true },
        });
        if (!classroom) return notFoundResponse("Classe non trouvée");
        if (classroom.teacher_id !== userId) return forbiddenResponse("Réservé à l'enseignant de la classe");

        if (!review) {
            const belongs = (await isEnrolled(submission.student_id, classroom.id))
                && (await classroomContainsExercise(classroom.id, submission.exercise));
            if (!belongs) return notFoundResponse("Soumission non trouvée dans cette classe");
        }

        // Note retenue
        const maxPoints = getExerciseMaxPoints(submission.exercise.settings);
        let score: number;
        if (input.score !== undefined) {
            score = input.score;
        } else {
            if (review?.ai_score === null || review?.ai_score === undefined) {
                return errorResponse("Aucune proposition de l'IA à valider : indiquez une note", undefined, 400);
            }
            score = review.ai_score;
        }
        if (score > maxPoints) {
            return errorResponse(`La note doit être comprise entre 0 et ${maxPoints}`, undefined, 400);
        }
        score = Math.round(score * 100) / 100;

        // Commentaire affiché à l'étudiant :
        // - celui de l'enseignant s'il en donne un ;
        // - celui de l'IA, présenté comme validé, UNIQUEMENT quand la note retenue est la sienne ;
        // - sinon l'ancien commentaire, sauf s'il venait de l'IA ou de l'attente de correction :
        //   il décrirait une autre note.
        const MACHINE_FEEDBACK = /^(🤖|📝|💻)/u;
        let feedback: string | null;
        if (input.feedback !== undefined) feedback = input.feedback || null;
        else if (input.accept_ai && review?.ai_feedback) feedback = `🤖 Note proposée par l'IA et validée par l'enseignant. ${review.ai_feedback}`;
        else if (submission.score === null || submission.status === "PENDING_REVIEW") feedback = null;
        else feedback = submission.feedback && !MACHINE_FEEDBACK.test(submission.feedback) ? submission.feedback : null;

        const previousStatus = submission.status ?? (submission.score === null ? "PENDING_REVIEW" : "AUTO_GRADED");
        const isRevision = previousStatus !== "PENDING_REVIEW";
        const now = new Date();

        const CONFLICT_MESSAGE = "Cette copie vient d'être corrigée ou modifiée : rechargez-la avant de la noter";
        if ((input.expected_status !== undefined && input.expected_status !== previousStatus)
            || (input.expected_score !== undefined && input.expected_score !== submission.score)) {
            return errorResponse(CONFLICT_MESSAGE, undefined, 409);
        }


        // Historique : la note remplacée est conservée dans la correction
        const previous = {
            score: submission.score,
            feedback: submission.feedback,
            status: previousStatus,
            changed_by: userId,
            changed_at: now,
            reason: input.reason ?? null,
        };
        // Note et historique écrits ensemble, à partir de l'état relu DANS la transaction :
        // une double validation (double clic, deux onglets) ne crée ni doublon d'historique,
        // ni seconde notification, ni erreur 500.
        class ConflictError extends Error {}
        let outcome: { updated: typeof submission; savedReview: ReviewInfo | null; changed: boolean };
        try {
            outcome = await prisma.$transaction(async (tx) => {
                const fresh = await tx.submission.findUnique({
                    where: { id: submission.id },
                    select: { score: true, feedback: true, status: true },
                });
                if (!fresh) throw new ConflictError();
                const freshStatus = fresh.status ?? (fresh.score === null ? "PENDING_REVIEW" : "AUTO_GRADED");
                // La copie a changé depuis sa lecture par cette requête : une autre requête l'a notée
                if (fresh.score !== submission.score || freshStatus !== previousStatus) throw new ConflictError();

                // Même note, même commentaire, déjà validée : rien à enregistrer (requête répétée)
                if (freshStatus === "GRADED" && fresh.score === score && (fresh.feedback ?? null) === feedback) {
                    const current = await tx.submissionReview.findUnique({ where: { submission_id: submission.id } });
                    return { updated: submission, savedReview: current, changed: false };
                }

                // Écriture conditionnelle : seulement si la note est toujours celle relue
                const written = await tx.submission.updateMany({
                    where: { id: submission.id, score: fresh.score },
                    data: { score, feedback, status: "GRADED" },
                });
                if (written.count !== 1) throw new ConflictError();

                const savedReview = await tx.submissionReview.upsert({
                    where: { submission_id: submission.id },
                    create: {
                        submission_id: submission.id,
                        classroom_id: classroom.id,
                        reviewed_by: userId,
                        reviewed_at: now,
                        grade_history: [previous],
                    },
                    update: {
                        reviewed_by: userId,
                        reviewed_at: now,
                        grade_history: { push: previous },
                    },
                });
                const updated = await tx.submission.findUnique({
                    where: { id: submission.id },
                    include: { exercise: { select: { id: true, title: true, type: true, settings: true, project_id: true, part_id: true, chapter_id: true, para_id: true, notion_id: true } } },
                });
                if (!updated) throw new ConflictError();
                return { updated, savedReview, changed: true };
            });
        } catch (error) {
            // Conflit d'écriture entre deux transactions simultanées (P2034) ou création
            // concurrente de la même correction (P2002) : même réponse que le conflit détecté
            const code = (error as { code?: string })?.code;
            if (error instanceof ConflictError || code === "P2034" || code === "P2002") {
                return errorResponse(CONFLICT_MESSAGE, undefined, 409);
            }
            throw error;
        }
        const { updated, savedReview, changed } = outcome;

        if (changed) try {
            await prisma.notification.create({
                data: {
                    user_id: submission.student_id,
                    type: isRevision ? "GRADE_REVISED" : "SUBMISSION_GRADED",
                    message: isRevision
                        ? `Votre note à « ${submission.exercise.title} » a été révisée : ${score}/${maxPoints}.`
                        : `Votre réponse à « ${submission.exercise.title} » a été corrigée : ${score}/${maxPoints}.`,
                    link: FRONT_PAGES.classroom(classroom.id),
                },
            });
        } catch (e) {
            console.error("Notification de note non envoyée:", e);
        }

        return successResponse(!changed ? "Note inchangée" : isRevision ? "Note révisée" : "Note validée", {
            submission: {
                ...withReview(updated, savedReview),
                ...gradingFields(updated, submission.exercise.settings, classroom.pass_threshold),
            },
            revision: isRevision,
            // Requête répétée sans changement : ni historique ni notification
            unchanged: !changed,
        });
    } catch (error) {
        console.error("Erreur validation de note:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}
