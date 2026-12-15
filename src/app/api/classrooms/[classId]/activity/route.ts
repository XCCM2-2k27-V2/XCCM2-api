/**
 * @openapi
 * /api/classrooms/{classId}/activity:
 *   post:
 *     tags:
 *       - Classrooms
 *     summary: Enregistrer l'activité de lecture d'un étudiant (suivi des apprentissages)
 *     description: >
 *       Appelée par le lecteur de classe à l'ouverture d'un cours, à l'arrivée sur une notion,
 *       puis périodiquement (heartbeat) et au départ de la notion. Chaque visite est identifiée
 *       par un `visit_id` généré par le client : le premier appel crée la visite, les suivants
 *       ajoutent le temps actif écoulé. Le temps ajouté est plafonné côté serveur.
 *       Les appels de l'enseignant de la classe sont acceptés mais non enregistrés.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: classId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [visit_id, type, doc_id]
 *             properties:
 *               visit_id: { type: string, description: "Identifiant de visite (UUID) généré par le lecteur" }
 *               type: { type: string, enum: [DOCUMENT_OPEN, NOTION_READ] }
 *               doc_id: { type: string, description: "Document publié lu par la classe" }
 *               notion_id: { type: string, description: "Obligatoire pour NOTION_READ" }
 *               duration_delta_s: { type: integer, minimum: 0, description: "Secondes actives depuis le dernier envoi" }
 *     responses:
 *       200:
 *         description: Visite enregistrée ou mise à jour (ou ignorée pour l'enseignant)
 *       401:
 *         description: Utilisateur non authentifié
 *       403:
 *         description: L'utilisateur n'est pas inscrit à la classe, ou la visite appartient à un autre utilisateur
 *       404:
 *         description: Classe, document ou notion introuvable dans cette classe
 *       409:
 *         description: La visite existe déjà avec un autre document, une autre notion ou une autre classe
 *       422:
 *         description: Corps de requête invalide
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import {
    successResponse,
    errorResponse,
    forbiddenResponse,
    notFoundResponse,
    serverErrorResponse,
    unauthorizedResponse,
    validationErrorResponse,
} from "@/utils/api-response";
import { MAX_DELTA_S, ELAPSED_MARGIN_S } from "@/lib/analytics/activity";

type RouteParams = {
    params: Promise<{ classId: string }>;
};


const objectId = z.string().regex(/^[a-f0-9]{24}$/i, "Identifiant invalide");

const activitySchema = z
    .object({
        visit_id: z.string().min(8).max(64).regex(/^[A-Za-z0-9-]+$/, "visit_id invalide"),
        type: z.enum(["DOCUMENT_OPEN", "NOTION_READ"]),
        doc_id: objectId,
        notion_id: objectId.optional(),
        duration_delta_s: z.number().int().min(0).max(3600).default(0),
    })
    .refine((d) => (d.type === "NOTION_READ") === Boolean(d.notion_id), {
        message: "notion_id est obligatoire pour NOTION_READ et interdit pour DOCUMENT_OPEN",
        path: ["notion_id"],
    });

/** Regroupe les erreurs zod par champ, au format de validationErrorResponse. */
function toFieldErrors(error: z.ZodError): Record<string, string[]> {
    const errors: Record<string, string[]> = {};
    for (const issue of error.issues) {
        const key = issue.path.join(".") || "body";
        (errors[key] ??= []).push(issue.message);
    }
    return errors;
}

/**
 * POST : crée ou prolonge une visite de lecture.
 */
export async function POST(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return unauthorizedResponse("Utilisateur non authentifié");

        const { classId } = await context.params;
        if (!objectId.safeParse(classId).success) return notFoundResponse("Classe non trouvée");

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return errorResponse("Corps JSON invalide", undefined, 400);
        }
        const parsed = activitySchema.safeParse(body);
        if (!parsed.success) return validationErrorResponse(toFieldErrors(parsed.error));
        const input = parsed.data;

        // 1. La classe existe ; l'enseignant n'est pas suivi, seul un inscrit peut écrire.
        const classroom = await prisma.classroom.findUnique({
            where: { id: classId },
            select: { id: true, teacher_id: true },
        });
        if (!classroom) return notFoundResponse("Classe non trouvée");
        if (classroom.teacher_id === userId) {
            return successResponse("Activité de l'enseignant non enregistrée", { recorded: false });
        }

        const enrollment = await prisma.enrollment.findUnique({
            where: { student_id_classroom_id: { student_id: userId, classroom_id: classId } },
            select: { id: true },
        });
        if (!enrollment) return forbiddenResponse("Vous n'êtes pas inscrit à cette classe");

        // 2. Le document est bien un cours publié dans cette classe : on en déduit le projet.
        const classroomProject = await prisma.classroomProject.findFirst({
            where: { classroom_id: classId, doc_id: input.doc_id },
            select: { project_id: true },
        });
        if (!classroomProject) return notFoundResponse("Ce document n'est pas un cours de la classe");
        const projectId = classroomProject.project_id;

        // 3. La notion appartient au projet : partie et chapitre sont lus en base, pas fournis par le client.
        let partId: string | null = null;
        let chapterId: string | null = null;
        if (input.notion_id) {
            const notion = await prisma.notion.findUnique({
                where: { notion_id: input.notion_id },
                select: {
                    paragraph: {
                        select: {
                            chapter: {
                                select: {
                                    chapter_id: true,
                                    part: { select: { part_id: true, parent_pr: true } },
                                },
                            },
                        },
                    },
                },
            });
            const chapter = notion?.paragraph.chapter;
            if (!chapter || chapter.part.parent_pr !== projectId) {
                return notFoundResponse("Notion introuvable dans ce cours");
            }
            chapterId = chapter.chapter_id;
            partId = chapter.part.part_id;
        }

        // 4. Création ou prolongation de la visite.
        const now = new Date();
        const existing = await prisma.learningActivity.findUnique({ where: { visit_id: input.visit_id } });

        if (!existing) {
            try {
                const created = await prisma.learningActivity.create({
                    data: {
                        visit_id: input.visit_id,
                        type: input.type,
                        started_at: now,
                        last_seen: now,
                        duration_s: Math.min(input.duration_delta_s, MAX_DELTA_S),
                        student_id: userId,
                        classroom_id: classId,
                        doc_id: input.doc_id,
                        project_id: projectId,
                        part_id: partId,
                        chapter_id: chapterId,
                        notion_id: input.notion_id ?? null,
                    },
                    select: { visit_id: true, duration_s: true },
                });
                return successResponse("Visite enregistrée", { recorded: true, ...created });
            } catch (error) {
                // Deux envois simultanés pour une même nouvelle visite : le second redemande au client de réessayer.
                if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
                    return errorResponse("Visite en cours de création, réessayez", undefined, 409);
                }
                throw error;
            }
        }

        if (existing.student_id !== userId) return forbiddenResponse("Cette visite appartient à un autre utilisateur");
        if (
            existing.classroom_id !== classId ||
            existing.doc_id !== input.doc_id ||
            existing.type !== input.type ||
            (existing.notion_id ?? undefined) !== input.notion_id
        ) {
            return errorResponse("Cette visite concerne une autre lecture", undefined, 409);
        }

        // Le temps ajouté ne peut dépasser ni le plafond ni le temps réellement écoulé depuis le dernier envoi.
        const elapsedS = Math.max(0, (now.getTime() - existing.last_seen.getTime()) / 1000);
        const allowedS = Math.min(MAX_DELTA_S, Math.floor(elapsedS) + ELAPSED_MARGIN_S);
        const addedS = Math.min(input.duration_delta_s, allowedS);

        const updated = await prisma.learningActivity.update({
            where: { visit_id: input.visit_id },
            data: { last_seen: now, duration_s: { increment: addedS } },
            select: { visit_id: true, duration_s: true },
        });
        return successResponse("Visite mise à jour", { recorded: true, ...updated });
    } catch (error) {
        console.error("Erreur enregistrement activité:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}

/**
 * @openapi
 * /api/classrooms/{classId}/activity:
 *   get:
 *     tags:
 *       - Classrooms
 *     summary: Position de lecture de l'étudiant (parcours étudiant)
 *     description: >
 *       Dernière notion lue par l'étudiant connecté dans un cours de la classe, d'après le journal
 *       d'activité (aucune donnée supplémentaire n'est stockée). Sert à « reprendre là où on s'est arrêté ».
 *       Les visites encore sans temps de lecture (duration_s = 0) sont ignorées.
 *       Renvoie `position: null` si rien n'a été lu, ou pour l'enseignant (non suivi).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: classId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: doc_id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: "{ position: { notion_id, last_seen } | null }"
 *       403:
 *         description: L'utilisateur n'est pas inscrit à la classe
 */
export async function GET(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return unauthorizedResponse("Utilisateur non authentifié");

        const { classId } = await context.params;
        if (!objectId.safeParse(classId).success) return notFoundResponse("Classe non trouvée");
        const docId = new URL(request.url).searchParams.get("doc_id");
        if (!docId || !objectId.safeParse(docId).success) {
            return errorResponse("doc_id est requis", undefined, 400);
        }

        const classroom = await prisma.classroom.findUnique({
            where: { id: classId },
            select: { teacher_id: true },
        });
        if (!classroom) return notFoundResponse("Classe non trouvée");
        if (classroom.teacher_id === userId) return successResponse("Position de lecture", { position: null });

        const enrollment = await prisma.enrollment.findUnique({
            where: { student_id_classroom_id: { student_id: userId, classroom_id: classId } },
            select: { id: true },
        });
        if (!enrollment) return forbiddenResponse("Vous n'êtes pas inscrit à cette classe");

        // duration_s > 0 : le lecteur ouvre une visite de la première notion dès l'ouverture du cours
        // (useActivityTracker) ; sans ce filtre, cette visite toute neuve masquerait la vraie position.
        const last = await prisma.learningActivity.findFirst({
            where: { student_id: userId, classroom_id: classId, doc_id: docId, type: "NOTION_READ", duration_s: { gt: 0 } },
            orderBy: { last_seen: "desc" },
            select: { notion_id: true, last_seen: true },
        });
        return successResponse("Position de lecture", {
            position: last?.notion_id ? { notion_id: last.notion_id, last_seen: last.last_seen } : null,
        });
    } catch (error) {
        console.error("Erreur lecture de la position:", error);
        return serverErrorResponse("Erreur serveur", error instanceof Error ? error.message : undefined);
    }
}
