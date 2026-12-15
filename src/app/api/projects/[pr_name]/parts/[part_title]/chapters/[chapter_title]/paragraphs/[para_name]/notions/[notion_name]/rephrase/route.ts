import { enforceAiRateLimit } from "@/lib/rateLimit";
/**
 * @fileoverview Route API pour reformuler le contenu d'une Notion
 * Endpoint : POST /api/projects/{pr_name}/parts/{part_title}/chapters/{chapter_title}/paragraphs/{para_name}/notions/{notion_name}/rephrase
 *
 * - Authentification : protégée par le middleware JWT (x-user-id requis)
 * - Rôle : appeler le service de chatbot pour reformuler notion_content
 * - Validation : Zod sur le body (style, mode de sauvegarde, etc.)
 *
 * L'implémentation est préparée pour utiliser `rephraseNotion` depuis `src/lib/chatbot.ts`.
 *
 * @swagger
 * /api/projects/{pr_name}/parts/{part_title}/chapters/{chapter_title}/paragraphs/{para_name}/notions/{notion_name}/rephrase:
 *   post:
 *     tags:
 *       - Notions
 *     summary: Reformuler une notion spécifique
 *     description: Reformuler le contenu d'une Notion via chatbot IA
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema:
 *           type: string
 *         description: Nom du projet
 *       - in: path
 *         name: part_title
 *         required: true
 *         schema:
 *           type: string
 *         description: Titre de la partie
 *       - in: path
 *         name: chapter_title
 *         required: true
 *         schema:
 *           type: string
 *         description: Titre du chapitre
 *       - in: path
 *         name: para_name
 *         required: true
 *         schema:
 *           type: string
 *         description: Nom du paragraphe
 *       - in: path
 *         name: notion_name
 *         required: true
 *         schema:
 *           type: string
 *         description: Nom de la notion
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - style
 *             properties:
 *               style:
 *                 type: string
 *                 enum: [simple, formal, french, english, summary, detailed, correct, example]
 *                 description: Action IA (english = traduire, correct = corriger, example = illustrer par un exemple)
 *                 example: simple
 *               previewOnly:
 *                 type: boolean
 *                 description: Si true, ne sauvegarde pas en base (mode preview)
 *                 default: true
 *     responses:
 *       200:
 *         description: Notion reformulée avec succès
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: Notion reformulée avec succès
 *                 data:
 *                   type: object
 *                   properties:
 *                     original_content:
 *                       type: string
 *                       description: Contenu original de la notion
 *                     rephrased_content:
 *                       type: string
 *                       description: Contenu reformulé par le chatbot
 *                     preview_only:
 *                       type: boolean
 *                       description: Indique si la reformulation a été seulement prévisualisée
 *       422:
 *         description: Texte trop long, la reformulation serait tronquée
 *       401:
 *         description: Non autorisé
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiError'
 *       404:
 *         description: Ressource non trouvée (projet/partie/chapitre/paragraphe/notion)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiError'
 *       500:
 *         description: Erreur serveur
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiError'
 */

import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import {
    successResponse,
    errorResponse,
    notFoundResponse,
    serverErrorResponse,
    validationErrorResponse,
} from "@/utils/api-response";
import { z, ZodError } from "zod";
import { rephraseNotion, RephraseTooLongError } from "@/lib/chatbot";

/**
 * Type des paramètres de route (Next.js 15+ avec App Router)
 * On reprend le même pattern que la route Notion principale.
 */
type RouteParams = {
    params: Promise<{
        pr_name: string;
        part_title: string;
        chapter_title: string;
        para_name: string;
        notion_name: string;
    }>;
};

/**
 * Schéma Zod pour la requête de reformulation de Notion.
 *
 * Exemple de body :
 * {
 *   "style": "simple",
 *   "previewOnly": true
 * }
 */
const rephraseNotionSchema = z.object({
    // Styles fermés : un style libre servait de consigne arbitraire envoyée au modèle
    style: z.enum(["simple", "formal", "french", "english", "summary", "detailed", "correct", "example"], {
        message: "Style de reformulation inconnu",
    }),
    previewOnly: z
        .boolean()
        .default(true)
        .describe(
            "Si true, ne sauvegarde pas le texte reformulé en base, ne fait que le retourner."
        ),
    content: z
        .string()
        .max(50000, "Contenu trop long pour être reformulé")
        .optional()
        .describe("Contenu optionnel à reformuler (si différent de celui en base)"),
});

/**
 * Handler POST pour reformuler le contenu d'une Notion.
 * ...
 */
export async function POST(request: NextRequest, context: RouteParams) {
    try {
        // ... (Authentification et récupération params - inchangé)
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Utilisateur non authentifié", undefined, 401);
        const limited = await enforceAiRateLimit(userId, "rephrase");
        if (limited) return limited;

        const {
            pr_name: encodedPrName,
            part_title: encodedPartTitle,
            chapter_title: encodedChapterTitle,
            para_name: encodedParaName,
            notion_name: encodedNotionName,
        } = await context.params;

        const pr_name = decodeURIComponent(encodedPrName);
        const part_title = decodeURIComponent(encodedPartTitle);
        const chapter_title = decodeURIComponent(encodedChapterTitle);
        const para_name = decodeURIComponent(encodedParaName);
        const notion_name = decodeURIComponent(encodedNotionName);

        // 4️⃣ Validation du body avec Zod
        const body = await request.json().catch(() => ({}));
        const validated = rephraseNotionSchema.parse(body);

        // Contrôle d'accès TOUJOURS fait, même quand le contenu vient du body :
        // sans lui, n'importe quel compte pouvait utiliser le modèle sur un texte libre.
        // Propriétaire ou collaborateur ayant accepté l'invitation (comme les autres routes de notion).
        const project = await prisma.project.findFirst({
            where: {
                pr_name,
                OR: [
                    { owner_id: userId },
                    { invitations: { some: { guest_id: userId, invitation_state: "Accepted" } } },
                ],
            },
        });
        if (!project) return notFoundResponse("Projet non trouvé");

        const part = await prisma.part.findUnique({
            where: { part_title_parent_pr: { part_title, parent_pr: project.pr_id } },
        });
        if (!part) return notFoundResponse("Partie non trouvée");

        const chapter = await prisma.chapter.findUnique({
            where: { parent_part_chapter_title: { chapter_title, parent_part: part.part_id } },
        });
        if (!chapter) return notFoundResponse("Chapitre non trouvé");

        const paragraph = await prisma.paragraph.findUnique({
            where: { parent_chapter_para_name: { para_name, parent_chapter: chapter.chapter_id } },
        });
        if (!paragraph) return notFoundResponse("Paragraphe non trouvé");

        const notion = await prisma.notion.findUnique({
            where: { parent_para_notion_name: { notion_name, parent_para: paragraph.para_id } },
        });
        if (!notion) return notFoundResponse("Notion non trouvée");

        // Contenu à reformuler : la sélection ou le contenu local envoyés, sinon celui en base
        const contentToRephrase = validated.content || notion.notion_content;

        if (!contentToRephrase || !contentToRephrase.trim()) {
            return errorResponse(
                "Aucun contenu à reformuler trouvé",
                undefined,
                400
            );
        }

        // 5️⃣ Appel du service de chatbot (modèle configuré via lib/ai/provider)
        console.log(
            "[notion-rephrase] Reformulation demandée pour:",
            notion_name,
            "style=",
            validated.style
        );

        const rephrasedText = await rephraseNotion(contentToRephrase, {
            style: validated.style,
        });

        return successResponse("Notion reformulée avec succès", {
            original_content: contentToRephrase,
            rephrased_content: rephrasedText,
            preview_only: validated.previewOnly,
        });
    } catch (error) {
        if (error instanceof ZodError) {
            const errors: Record<string, string[]> = {};
            error.issues.forEach((err) => {
                const field = err.path.join(".");
                if (!errors[field]) {
                    errors[field] = [];
                }
                errors[field].push(err.message);
            });
            return validationErrorResponse(errors);
        }

        if (error instanceof RephraseTooLongError) {
            return errorResponse(error.message, undefined, 422);
        }

        console.error(
            "Erreur lors de la reformulation de la notion :",
            error
        );

        return serverErrorResponse(
            "Une erreur est survenue lors de la reformulation de la notion",
            error instanceof Error ? error.message : undefined
        );
    }
}

