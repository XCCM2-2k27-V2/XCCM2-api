/**
 * Service de chatbot pédagogique pour reformuler des Notions.
 * Utilise le SDK Mistral AI pour produire des reformulations adaptées aux apprenants.
 */

import { generateText } from 'ai';
import { getModel } from '@/lib/ai/provider';

/**
 * Styles supportés par le service de reformulation.
 */
export type RephraseStyle =
    | "simple"
    | "formal"
    | "french"
    | "english"
    | "summary"
    | "detailed"
    | "correct"
    | "example"
    | (string & {});

/** Le modèle a atteint sa limite de sortie : la reformulation serait tronquée. */
export class RephraseTooLongError extends Error {
    constructor() {
        super("Texte trop long pour être reformulé en une fois : sélectionnez un passage plus court");
        this.name = "RephraseTooLongError";
    }
}

export interface RephraseOptions {
    style: RephraseStyle;
}

/**
 * Construit un prompt pédagogique détaillé pour la reformulation.
 */
function buildPedagogicalPrompt(content: string, style: RephraseStyle): {
    system: string;
    user: string;
} {
    const baseSystemPrompt = [
        "Tu es un expert en pédagogie et en vulgarisation.",
        "Tu aides à reformuler des contenus éducatifs pour les rendre clairs, précis et engageants.",
        "Tu respectes toujours le sens exact du contenu d'origine et tu évites d'inventer des informations.",
        "Tu écris dans un style adapté au niveau d'un étudiant de premier cycle universitaire.",
    ].join(" ");

    let styleInstruction: string;

    switch (style) {
        case "simple":
            styleInstruction =
                "Reformule le contenu dans un langage simple, accessible et concret. " +
                "Utilise des phrases courtes, des exemples parlants et évite le jargon technique.";
            break;

        case "formal":
            styleInstruction =
                "Reformule le contenu dans un style formel et académique, en conservant une structure claire et rigoureuse.";
            break;

        case "french":
            styleInstruction =
                "Reformule le contenu en français clair et naturel, en veillant à la correction grammaticale et à la fluidité.";
            break;

        case "english":
            styleInstruction =
                "Rewrite the content in clear and natural English, suitable for higher education students.";
            break;

        case "summary":
            styleInstruction =
                "Produis une version résumée du contenu, en gardant uniquement les idées clés, sous forme de texte continu.";
            break;

        case "detailed":
            styleInstruction =
                "Développe le contenu avec davantage de détails, d'explications et, si utile, de petites analogies simples.";
            break;

        case "correct":
            styleInstruction =
                "Corrige uniquement l'orthographe, la grammaire, la ponctuation et la typographie. " +
                "Ne change ni le sens, ni le vocabulaire technique, ni la structure.";
            break;

        case "example":
            styleInstruction =
                "Reprends le contenu tel quel, puis ajoute à la fin un court exemple concret qui l'illustre, " +
                "introduit par « Exemple : ». L'exemple doit découler du contenu, sans fait nouveau contestable.";
            break;

        default:
            styleInstruction =
                `Adapte la reformulation au style suivant : "${style}". ` +
                "Garde un ton pédagogique, clair et structuré.";
            break;
    }

    const userPrompt = [
        styleInstruction,
        "",
        "Rappels importants :",
        "- Ne perds pas les nuances importantes pour la compréhension du concept.",
        "- Ne rajoute pas de faits nouveaux qui ne sont pas présents dans le texte.",
        "- Si le texte contient des termes techniques, explique-les brièvement si nécessaire.",
        "- Écris en texte simple : aucune mise en forme Markdown (pas d'astérisques, de dièses, de puces ni de tableaux).",
        "- Garde le même découpage en paragraphes que le contenu d'origine.",
        "- Réponds uniquement avec le texte final, sans phrase d'introduction ni guillemets autour.",
        "",
        "Contenu à reformuler :",
        "```",
        content,
        "```",
    ].join("\n");

    return {
        system: baseSystemPrompt,
        user: userPrompt,
    };
}

/**
 * Jetons de sortie accordés selon la longueur du texte (≈ 3 caractères par jeton en
 * français ; marge ×2, ×3 pour « detailed » qui développe). Bornés à [1000, 16000].
 */
export function rephraseTokenBudget(content: string, style: RephraseStyle): number {
    const inputTokens = Math.ceil(content.length / 3);
    const factor = style === "detailed" || style === "example" ? 3 : 2;
    return Math.min(16000, Math.max(1000, inputTokens * factor));
}

/**
 * Retire la mise en forme Markdown d'une réponse : elle est insérée en texte brut dans
 * l'éditeur, où « **LIFO** » s'afficherait avec ses astérisques.
 * Un symbole déjà présent dans le texte d'origine est conservé (ex. `2 ** 3` dans un cours
 * de Python), et un texte d'origine d'un seul paragraphe donne un seul paragraphe.
 */
export function toPlainText(answer: string, source: string): string {
    let text = answer.replace(/\r\n/g, "\n");
    if (!source.includes("`")) {
        text = text.replace(/^[ \t]*```.*$/gm, "").replace(/`([^`\n]+)`/g, "$1");
    }
    if (!/^\s*#{1,6}\s/m.test(source)) text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, "");
    if (!source.includes("*")) {
        text = text
            .replace(/^([ \t]*)\*[ \t]+/gm, "$1- ")
            // Paires collées à un mot des deux côtés (2**3) : calcul, pas mise en forme
            .replace(/(?<![\p{L}\p{N}*])(\*{1,3})(?=[^\s*])([^*\n]+?)(?<=\S)\1(?![\p{L}\p{N}*])/gu, "$2");
    }
    text = text.replace(/\n{3,}/g, "\n\n").trim();

    const singleParagraph = !/\n|<(p|div|li|br|h[1-6])\b/i.test(source.trim());
    return singleParagraph ? text.replace(/\s*\n\s*/g, " ") : text;
}

/**
 * Reformule le contenu d'une Notion via Mistral AI.
 *
 * @param content - Texte brut de la Notion (notion_content)
 * @param options - Options de reformulation (style, langue, niveau, etc.)
 * @returns Texte reformulé
 */
export async function rephraseNotion(
    content: string,
    options: RephraseOptions
): Promise<string> {
    if (!content || !content.trim()) {
        throw new Error("Content is empty");
    }

    const { system, user } = buildPedagogicalPrompt(content, options.style);

    try {
        console.log("[chatbot] RephraseNotion called with style:", options.style);

        const { text, finishReason } = await generateText({
            model: getModel('fast'), // Small is fast and sufficient for rephrasing
            system: system,
            prompt: user,
            temperature: 0.4,
            maxOutputTokens: rephraseTokenBudget(content, options.style),
        });

        // Texte coupé par la limite : on ne le propose pas, il remplacerait un texte complet
        if (finishReason === "length") throw new RephraseTooLongError();

        const trimmedText = toPlainText(text, content);

        if (!trimmedText) {
            throw new Error("Empty response from the model");
        }

        return trimmedText;

    } catch (error: any) {
        if (error instanceof RephraseTooLongError) throw error;
        console.error("[chatbot] Erreur lors de la reformulation de la Notion :", error);
        throw new Error(`Failed to rephrase notion content: ${error.message}`);
    }
}