import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
    project: { findFirst: vi.fn() },
    document: { findUnique: vi.fn() },
}));
const mockSearchPassages = vi.hoisted(() => vi.fn());
const mockEnsureIndexed = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/lib/ai/retrieval", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/ai/retrieval")>();
    return { ...actual, searchPassages: mockSearchPassages, ensureProjectIndexed: mockEnsureIndexed };
});

import { lastUserQuestions, lookupCourse, shouldRefuse, type CourseLookup } from "@/lib/ai/course-access";

const USER_ID = "507f1f77bcf86cd799439011";
const authorContext = { projectName: "MonCours" };
const PASSAGE = { notionName: "Récursivité", paraName: "Algo", text: "…", score: 1 };

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.project.findFirst.mockResolvedValue({ pr_id: "p1" });
    mockEnsureIndexed.mockResolvedValue(true);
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
    it("cherche avec la question seule quand elle a des mots-clés", async () => {
        mockSearchPassages.mockResolvedValue([PASSAGE]);
        const out = await lookupCourse(USER_ID, authorContext, "Explique la récursivité", "Bonjour");
        expect(out.passages).toEqual([PASSAGE]);
        expect(mockSearchPassages).toHaveBeenCalledTimes(1);
        expect(mockSearchPassages).toHaveBeenCalledWith("p1", "Explique la récursivité", 4);
    });

    it("hors-sujet après une vraie question : n'hérite pas des passages de la question précédente", async () => {
        mockSearchPassages.mockResolvedValue([]);
        const out = await lookupCourse(
            USER_ID,
            authorContext,
            "Donne-moi une recette de gâteau",
            "Explique la récursivité"
        );
        expect(out.passages).toEqual([]);
        expect(out.hasKeywords).toBe(true);
        expect(mockSearchPassages).toHaveBeenCalledTimes(1);
        expect(mockSearchPassages).toHaveBeenCalledWith("p1", "Donne-moi une recette de gâteau", 4);
    });

    it("relance sans mot-clé (« je ne comprends pas ») : cherche avec la question précédente", async () => {
        mockSearchPassages.mockResolvedValue([PASSAGE]);
        const out = await lookupCourse(USER_ID, authorContext, "Je ne comprends pas", "Explique la récursivité");
        expect(out.hasKeywords).toBe(false);
        expect(out.passages).toEqual([PASSAGE]);
        expect(mockSearchPassages).toHaveBeenCalledWith("p1", "Explique la récursivité", 4);
    });

    it("ne cherche pas un message sans mot-clé ni question précédente", async () => {
        const out = await lookupCourse(USER_ID, authorContext, "merci");
        expect(out.passages).toEqual([]);
        expect(mockSearchPassages).not.toHaveBeenCalled();
    });
});

describe("lookupCourse — indexation et accès", () => {
    it("indexe le cours à la volée avant de chercher", async () => {
        mockSearchPassages.mockResolvedValue([]);
        const out = await lookupCourse(USER_ID, authorContext, "Explique la récursivité");
        expect(mockEnsureIndexed).toHaveBeenCalledWith("p1");
        expect(out.courseHasContent).toBe(true);
    });

    it("cours vide : courseHasContent=false et pas de recherche", async () => {
        mockEnsureIndexed.mockResolvedValue(false);
        const out = await lookupCourse(USER_ID, authorContext, "Explique la récursivité");
        expect(out.courseHasContent).toBe(false);
        expect(mockSearchPassages).not.toHaveBeenCalled();
    });

    it("sans docId ni projectName : aucun accès", async () => {
        const out = await lookupCourse(USER_ID, {}, "Explique la récursivité");
        expect(out.scope).toBeNull();
        expect(out.failed).toBe(false);
        expect(mockSearchPassages).not.toHaveBeenCalled();
    });

    it("projet dont l'utilisateur n'est ni auteur ni collaborateur : aucun accès", async () => {
        mockPrisma.project.findFirst.mockResolvedValue(null);
        const out = await lookupCourse(USER_ID, authorContext, "Explique la récursivité");
        expect(out.scope).toBeNull();
    });

    it("document figé : cherche dans le snapshot publié, pas dans l'index", async () => {
        mockPrisma.document.findUnique.mockResolvedValue({
            url_content: JSON.stringify([
                { chapters: [{ paragraphs: [{ para_name: "Algo", notions: [
                    { notion_name: "Récursivité", notion_content: "<p>Une fonction qui s'appelle.</p>" },
                ] }] }] },
            ]),
            project: { pr_id: "p1", owner_id: "x", is_published: true, invitations: [], classroom_links: [] },
        });
        const out = await lookupCourse(
            USER_ID,
            { docId: "507f1f77bcf86cd799439012" },
            "Explique la récursivité"
        );
        expect(out.scope?.mode).toBe("reader");
        expect(out.passages.map((p) => p.notionName)).toEqual(["Récursivité"]);
        expect(mockSearchPassages).not.toHaveBeenCalled();
        expect(mockEnsureIndexed).not.toHaveBeenCalled();
    });
});

describe("shouldRefuse", () => {
    const base: CourseLookup = {
        scope: { projectId: "p1", mode: "reader" },
        hasKeywords: true,
        passages: [],
        courseHasContent: true,
        failed: false,
    };

    it("refuse une question sans passage dans un cours indexé", () => {
        expect(shouldRefuse(base, "Qui a gagné la coupe du monde ?")).toBe(true);
    });

    it("ne refuse pas un cours pas encore indexé ou vide", () => {
        expect(shouldRefuse({ ...base, courseHasContent: false }, "Explique la pile")).toBe(false);
    });

    it("ne refuse pas quand la recherche a échoué", () => {
        expect(shouldRefuse({ ...base, failed: true }, "Explique la pile")).toBe(false);
    });

    it("ne refuse pas une relance sans mot-clé ni une question avec passage", () => {
        expect(shouldRefuse({ ...base, hasKeywords: false }, "merci")).toBe(false);
        expect(shouldRefuse({ ...base, passages: [PASSAGE] }, "Explique la récursivité")).toBe(false);
    });

    it("auteur : ne refuse pas une question sur la notion en cours d'édition", () => {
        const author = { ...base, scope: { projectId: "p1", mode: "author" as const } };
        expect(shouldRefuse(author, "Explique les tas binaires", "Tas\nUn tas binaire est…")).toBe(false);
        expect(shouldRefuse(author, "Qui a gagné la coupe du monde ?", "Tas\nUn tas binaire est…")).toBe(true);
    });
});
