import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockGenerateText = vi.hoisted(() => vi.fn());

vi.mock("ai", async (importOriginal) => {
    const actual = await importOriginal<typeof import("ai")>();
    return {
        ...actual,
        generateText: mockGenerateText,
        tool: vi.fn((config) => config),
    };
});
vi.mock("@ai-sdk/mistral", () => ({
    mistral: vi.fn(() => "mistral-mock-model"),
}));
const mockLookupCourse = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ default: {} }));
vi.mock("@/lib/ai/course-access", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/ai/course-access")>();
    return { ...actual, lookupCourse: mockLookupCourse };
});

const AUTHOR_LOOKUP = {
    scope: { projectId: "p1", mode: "author" },
    hasKeywords: true,
    passages: [{ notionName: "Python", paraName: "Intro", text: "…", score: 1 }],
    courseHasContent: true,
    failed: false,
};

// Limite de débit : Redis simulé, compteur toujours sous la limite.
vi.mock("@/lib/redis", () => ({
  default: { incrWithTtl: vi.fn(async () => ({ count: 1, ttl: 600 })) },
}));

import { POST } from "@/app/api/ai/editor/route";

function makeRequest(body: object) {
    return new Request("http://localhost:3000/api/ai/editor", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json", "x-user-id": "user-1" },
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    mockLookupCourse.mockResolvedValue(AUTHOR_LOOKUP);
    delete process.env.MISTRAL_API_KEY;
});

afterEach(() => {
    delete process.env.MISTRAL_API_KEY;
});

describe("POST /api/ai/editor", () => {
    it("retourne 400 si MISTRAL_API_KEY est manquante", async () => {
        const req = makeRequest({
            messages: [{ role: "user", content: "Crée un cours" }],
            context: {},
        });
        const res = await POST(req);
        const data = await res.json();

        expect(res.status).toBe(400);
        expect(data.error).toMatch(/MISTRAL_API_KEY/);
    });

    it("retourne 200 avec le texte généré", async () => {
        process.env.MISTRAL_API_KEY = "test-key";
        mockGenerateText.mockResolvedValue({
            text: "Voici la structure créée",
            toolCalls: [],
            steps: [],
        });

        const req = makeRequest({
            messages: [{ role: "user", content: "Crée un cours sur Python" }],
            context: { projectName: "Python Course" },
        });
        const res = await POST(req);
        const data = await res.json();

        expect(res.status).toBe(200);
        expect(data.text).toBe("Voici la structure créée");
        expect(data.actions).toEqual([]);
    });

    it("extrait les tool calls depuis les steps (input AI SDK v6)", async () => {
        process.env.MISTRAL_API_KEY = "test-key";
        mockGenerateText.mockResolvedValue({
            text: "",
            toolCalls: [],
            steps: [
                {
                    toolCalls: [
                        {
                            toolName: "create_structure",
                            input: {
                                parts: [{
                                    title: "Introduction",
                                    chapters: [{
                                        title: "Ch 1",
                                        paragraphs: [{
                                            title: "P1",
                                            notions: [{ title: "N1", content: "<p>x</p>" }],
                                        }],
                                    }],
                                }],
                            },
                        },
                    ],
                },
            ],
        });

        const req = makeRequest({
            messages: [{ role: "user", content: "Crée une structure" }],
            context: {},
        });
        const res = await POST(req);
        const data = await res.json();

        expect(res.status).toBe(200);
        expect(data.actions).toHaveLength(1);
        expect(data.actions[0].type).toBe("create_structure");
        expect(data.actions[0].data.parts[0].title).toBe("Introduction");
    });

    it("déduplique les tool calls entre steps et toolCalls racine", async () => {
        process.env.MISTRAL_API_KEY = "test-key";
        const tc = { toolName: "write_content", input: { content: "text", target: "current" } };
        mockGenerateText.mockResolvedValue({
            text: "OK",
            toolCalls: [tc],
            steps: [{ toolCalls: [tc] }],
        });

        const req = makeRequest({
            messages: [{ role: "user", content: "Écris" }],
            context: {},
        });
        const res = await POST(req);
        const data = await res.json();

        expect(data.actions).toHaveLength(1);
    });

    it("retourne 500 si generateText throw", async () => {
        process.env.MISTRAL_API_KEY = "test-key";
        mockGenerateText.mockRejectedValue(new Error("Mistral error"));

        const req = makeRequest({
            messages: [{ role: "user", content: "test" }],
            context: {},
        });
        const res = await POST(req);
        const data = await res.json();

        expect(res.status).toBe(500);
        expect(data.error).toMatch(/Mistral error/);
    });

    it("403 sans projet accessible : le modèle n'est pas appelé", async () => {
        process.env.MISTRAL_API_KEY = "test-key";
        mockLookupCourse.mockResolvedValue({ ...AUTHOR_LOOKUP, scope: null, passages: [] });
        const res = await POST(makeRequest({ messages: [{ role: "user", content: "Écris un poème" }], context: {} }));
        expect(res.status).toBe(403);
        expect(mockGenerateText).not.toHaveBeenCalled();
    });

    it("prévient l'auteur quand le sujet n'est pas encore dans le cours (notInCourse)", async () => {
        process.env.MISTRAL_API_KEY = "test-key";
        mockLookupCourse.mockResolvedValue({ ...AUTHOR_LOOKUP, passages: [] });
        mockGenerateText.mockResolvedValue({ text: "Proposition", toolCalls: [], steps: [] });
        const res = await POST(makeRequest({
            messages: [{ role: "user", content: "Explique les graphes orientés" }],
            context: { projectName: "Python Course", notionName: "Listes", notionContent: "Une liste…" },
        }));
        const data = await res.json();
        expect(res.status).toBe(200);
        expect(data.notInCourse).toBe(true);
    });

    it("hors cadre pédagogique : renvoie le refus, sans action ni avertissement", async () => {
        process.env.MISTRAL_API_KEY = "test-key";
        mockLookupCourse.mockResolvedValue({ ...AUTHOR_LOOKUP, passages: [] });
        mockGenerateText.mockResolvedValue({
            text: "Je suis limité aux questions liées au cours. Consultez vos enseignants pour d'autres sujets.",
            toolCalls: [{ toolName: "write_content", input: { content: "x" } }],
            steps: [],
        });
        const res = await POST(makeRequest({
            messages: [{ role: "user", content: "Qui a gagné la Coupe du monde ?" }],
            context: { projectName: "Python Course" },
        }));
        const data = await res.json();
        expect(data.refused).toBe(true);
        expect(data.actions).toEqual([]);
        expect(data.notInCourse).toBeUndefined();
        expect(mockGenerateText.mock.calls[0][0].system).toContain("PÉRIMÈTRE");
    });
});
