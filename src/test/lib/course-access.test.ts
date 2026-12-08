import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
    project: { findFirst: vi.fn() },
    document: { findUnique: vi.fn() },
}));
const mockSearchPassages = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/lib/ai/retrieval", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/ai/retrieval")>();
    return { ...actual, searchPassages: mockSearchPassages };
});

import { lastUserQuestions, lookupCourse } from "@/lib/ai/course-access";

const USER_ID = "507f1f77bcf86cd799439011";
const authorContext = { projectName: "MonCours" };
const PASSAGE = { notionName: "Récursivité", paraName: "Algo", text: "…", score: 1 };

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.project.findFirst.mockResolvedValue({ pr_id: "p1" });
});

describe("lastUserQuestions", () => {
    it("renvoie la dernière question de l'utilisateur et la précédente", () => {
        expect(
            lastUserQuestions([
                { role: "user", content: "Q1" },
                { role: "assistant", content: "R1" },
                { role: "user", content: "Q2" },
                { role: "assistant", content: "R2" },
                { role: "user", content: "Q3" },
            ])
        ).toEqual({ question: "Q3", previous: "Q2" });
    });

    it("renvoie des chaînes vides quand il n'y a pas de question", () => {
        expect(lastUserQuestions([])).toEqual({ question: "", previous: "" });
        expect(lastUserQuestions([{ role: "user", content: "Seule" }])).toEqual({
            question: "Seule",
            previous: "",
        });
    });
});

describe("lookupCourse — relances", () => {
    it("ne relance pas la recherche quand la question trouve des passages", async () => {
        mockSearchPassages.mockResolvedValue([PASSAGE]);
        const out = await lookupCourse(USER_ID, authorContext, "Explique la récursivité", "Bonjour");
        expect(out.passages).toEqual([PASSAGE]);
        expect(mockSearchPassages).toHaveBeenCalledTimes(1);
    });

    it("relit une relance sans passage avec la question précédente", async () => {
        mockSearchPassages.mockResolvedValueOnce([]).mockResolvedValueOnce([PASSAGE]);
        const out = await lookupCourse(
            USER_ID,
            authorContext,
            "Et sa complexité ?",
            "Explique la récursivité"
        );
        expect(out.passages).toEqual([PASSAGE]);
        expect(mockSearchPassages).toHaveBeenNthCalledWith(
            2,
            "p1",
            "Et sa complexité ?\nExplique la récursivité",
            4
        );
    });

    it("ne fait qu'une recherche quand il n'y a pas de question précédente", async () => {
        mockSearchPassages.mockResolvedValue([]);
        const out = await lookupCourse(USER_ID, authorContext, "Qui a gagné la coupe du monde ?");
        expect(out.passages).toEqual([]);
        expect(out.hasKeywords).toBe(true);
        expect(mockSearchPassages).toHaveBeenCalledTimes(1);
    });

    it("ne cherche pas pour un message sans mot-clé (« je ne comprends pas »)", async () => {
        const out = await lookupCourse(USER_ID, authorContext, "Je ne comprends pas", "Explique la récursivité");
        expect(out.hasKeywords).toBe(false);
        expect(mockSearchPassages).not.toHaveBeenCalled();
    });
});
