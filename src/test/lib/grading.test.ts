import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGenerateText = vi.hoisted(() => vi.fn());
vi.mock("ai", async (importOriginal) => {
    const actual = await importOriginal<typeof import("ai")>();
    return { ...actual, generateText: mockGenerateText };
});
vi.mock("@ai-sdk/mistral", () => ({ mistral: vi.fn(() => "mistral-mock-model") }));

import { gradeWithModel, parseGrade } from "@/lib/ai/grading";

beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.MISTRAL_API_KEY;
});

describe("parseGrade", () => {
    it("lit le JSON même entouré de texte", () => {
        expect(parseGrade('Voici : {"score": 3, "feedback": "Bien"} fin', 5)).toEqual({ score: 3, feedback: "Bien" });
    });

    it("borne le score entre 0 et le barème", () => {
        expect(parseGrade('{"score": 12, "feedback": ""}', 5).score).toBe(5);
        expect(parseGrade('{"score": -2, "feedback": ""}', 5).score).toBe(0);
        expect(parseGrade('{"score": 3.456}', 5)).toEqual({ score: 3.46, feedback: "" });
    });

    it("lève une erreur si la note est absente ou illisible, au lieu de mettre zéro", () => {
        expect(() => parseGrade('{"score": "abc"}', 5)).toThrow();
        expect(() => parseGrade('{"score": null}', 5)).toThrow();
        expect(() => parseGrade("{}", 5)).toThrow();
    });

    it("lève une erreur si la réponse n'est pas du JSON", () => {
        expect(() => parseGrade("pas de json", 5)).toThrow();
    });
});

describe("gradeWithModel", () => {
    it("renvoie null sans modèle configuré, sans appel", async () => {
        expect(await gradeWithModel("prompt", 5)).toBeNull();
        expect(mockGenerateText).not.toHaveBeenCalled();
    });

    it("passe par le point d'accès unique et lit la note", async () => {
        process.env.MISTRAL_API_KEY = "test-key";
        mockGenerateText.mockResolvedValue({ text: '{"score": 4, "feedback": "Correct"}' });
        expect(await gradeWithModel("prompt", 5)).toEqual({ score: 4, feedback: "Correct" });
        expect(mockGenerateText.mock.calls[0][0].model).toBe("mistral-mock-model");
    });
});
