/**
 * @fileoverview Position de lecture de l'étudiant (parcours étudiant, P6).
 *
 * Aucune donnée n'est stockée ici : la position est lue dans le journal de lecture
 * (LearningActivity) que le module de suivi enregistre depuis le lecteur de classe.
 */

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

type RouteParams = {
    params: Promise<{ classId: string }>;
};

const objectId = z.string().regex(/^[a-f0-9]{24}$/i, "Identifiant invalide");

/**
 * @openapi
 * /api/classrooms/{classId}/reading-position:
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
