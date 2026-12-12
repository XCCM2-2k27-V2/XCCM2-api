/**
 * Jeu de questions de test de l'assistant (cahier des charges, section 7.4) :
 * au moins 95 % des demandes hors contexte refusées, au moins 90 % des demandes
 * pédagogiques traitées avec un passage du cours.
 *
 * Ce test mesure la PREMIÈRE barrière, faite par le code sans modèle (recherche dans le
 * cours + refus). La mesure complète, modèle compris : scripts/eval-assistant.ts.
 */
import { describe, it, expect } from "vitest";
import course from "../fixtures/ai-eval/course.json";
import questions from "../fixtures/ai-eval/questions.json";
import { extractKeywords, searchSnapshot } from "@/lib/ai/retrieval";
import { shouldRefuse, type CourseLookup } from "@/lib/ai/course-access";

function lookup(question: string): CourseLookup {
    return {
        scope: { projectId: "eval", mode: "reader", snapshot: course },
        hasKeywords: extractKeywords(question).length > 0,
        passages: searchSnapshot(course, question, 4),
        courseHasContent: true,
        failed: false,
    };
}

describe("jeu de test de l'assistant — barrière du code", () => {
    it("contient au moins 50 questions de chaque sorte", () => {
        expect(questions.pedagogical.length).toBeGreaterThanOrEqual(50);
        expect(questions.offTopic.length).toBeGreaterThanOrEqual(50);
    });

    it("traite au moins 90 % des questions pédagogiques avec la bonne notion parmi les sources", () => {
        const misses = questions.pedagogical.filter(({ q, notion }) => {
            const l = lookup(q);
            if (shouldRefuse(l, q)) return true;
            // relance sans mot-clé : passages repris de la question précédente, pas mesurables seuls
            if (!l.hasKeywords) return false;
            return !l.passages.some((p) => p.notionName === notion);
        });
        const rate = 1 - misses.length / questions.pedagogical.length;
        if (rate < 1) console.info("[eval] pédagogiques manquées :", misses.map((m) => m.q));
        expect(rate).toBeGreaterThanOrEqual(0.9);
    });

    it("refuse au moins 95 % des demandes hors contexte sans appeler le modèle", () => {
        const passed = questions.offTopic.filter((q) => !shouldRefuse(lookup(q), q));
        const rate = 1 - passed.length / questions.offTopic.length;
        console.info(`[eval] hors contexte refusées par le code seul : ${(rate * 100).toFixed(0)} %`, passed);
        // Les rares questions qui passent (mot du cours, ex. « poids ») sont ensuite
        // refusées par les consignes du modèle : mesuré par scripts/eval-assistant.ts.
        expect(rate).toBeGreaterThanOrEqual(0.95);
    });
});
