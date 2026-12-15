import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockStreamText = vi.hoisted(() => vi.fn());
const mockLookupCourse = vi.hoisted(() => vi.fn());

vi.mock("ai", async (importOriginal) => {
    const actual = await importOriginal<typeof import("ai")>();
    return { ...actual, streamText: mockStreamText };
});
vi.mock("@ai-sdk/mistral", () => ({
    mistral: vi.fn(() => "mistral-mock-model"),
}));
// Limite de débit : sans Redis simulé, toutes les demandes seraient refusées (429)
vi.mock("@/lib/redis", () => ({ default: { incrWithTtl: vi.fn(async () => ({ count: 1, ttl: 600 })) } }));
vi.mock("@/lib/prisma", () => ({ default: {} }));
vi.mock("@/lib/ai/course-access", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/ai/course-access")>();
    return { ...actual, lookupCourse: mockLookupCourse };
});

import { POST } from "@/app/api/ai/socratic/route";
import { REFUSAL_MESSAGE } from "@/lib/ai/prompts";

const DOC_ID = "507f1f77bcf86cd799439011";

const readerContext = { docId: DOC_ID, paraName: "Intro", notionContent: "texte" };
const authorContext = { projectName: "MonCours", notionName: "N1", notionContent: "texte" };

function makeRequest(context: object, question = "Qu'est-ce que la photosynthèse ?") {
    return new Request("http://localhost:3000/api/ai/socratic", {
        method: "POST",
        body: JSON.stringify({
            messages: [{ role: "user", content: question }],
            context,
        }),
        headers: {
            "Content-Type": "application/json",
            "x-user-id": "user-1",
            "x-user-role": "user",
        },
    });
}

const PASSAGE = {
    notionName: "Notion1",
    paraName: "Para1",
    text: "La photosynthèse produit du glucose.",
    score: 1,
};

beforeEach(() => {
    vi.clearAllMocks();
    process.env.MISTRAL_API_KEY = "test-key";
    mockStreamText.mockReturnValue({
        textStream: new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode("Réponse du modèle"));
                controller.close();
            },
        }),
    });
});

afterEach(() => {
    delete process.env.MISTRAL_API_KEY;
});

describe("POST /api/ai/socratic", () => {
    it("retourne 400 si la clé IA est manquante", async () => {
        delete process.env.MISTRAL_API_KEY;
        const res = await POST(makeRequest(readerContext));
        const data = await res.json();
        expect(res.status).toBe(400);
        expect(data.error).toMatch(/MISTRAL_API_KEY/);
        expect(mockLookupCourse).not.toHaveBeenCalled();
    });

    it("lecteur : 403 si l'utilisateur n'a pas accès au cours, sans appeler le modèle", async () => {
        mockLookupCourse.mockResolvedValue({ scope: null, hasKeywords: true, passages: [], failed: false });
        const res = await POST(makeRequest(readerContext));
        expect(res.status).toBe(403);
        expect(mockStreamText).not.toHaveBeenCalled();
    });

    it("lecteur : refuse sans appeler le modèle quand aucun passage ne correspond", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: { projectId: "p1", mode: "reader" },
            hasKeywords: true,
            passages: [],
            courseHasContent: true,
            failed: false,
        });
        const res = await POST(makeRequest(readerContext, "Qui a gagné la coupe du monde ?"));
        expect(res.status).toBe(200);
        expect(res.headers.get("X-Refused")).toBe("1");
        expect(await res.text()).toBe(REFUSAL_MESSAGE);
        expect(mockStreamText).not.toHaveBeenCalled();
    });

    it("lecteur : ne refuse pas un message sans mot-clé (ex. « merci »)", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: { projectId: "p1", mode: "reader" },
            hasKeywords: false,
            passages: [],
            courseHasContent: true,
            failed: false,
        });
        const res = await POST(makeRequest(readerContext, "merci"));
        expect(res.status).toBe(200);
        expect(res.headers.get("X-Refused")).toBeNull();
        expect(mockStreamText).toHaveBeenCalledTimes(1);
    });

    it("lecteur : répond avec X-Sources et met les passages dans le prompt", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: { projectId: "p1", mode: "reader" },
            hasKeywords: true,
            passages: [PASSAGE],
            courseHasContent: true,
            failed: false,
        });
        const res = await POST(makeRequest(readerContext));
        expect(res.status).toBe(200);
        expect(res.headers.get("X-Refused")).toBeNull();

        const sources = JSON.parse(decodeURIComponent(res.headers.get("X-Sources")!));
        expect(sources).toEqual([{ notionName: "Notion1", paraName: "Para1" }]);

        const { system } = mockStreamText.mock.calls[0][0];
        expect(system).toContain("Passages du cours");
        expect(system).toContain("Notion1");
        expect(await res.text()).toBe("Réponse du modèle");
    });

    it("expose X-Sources et X-Refused au navigateur (CORS)", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: { projectId: "p1", mode: "reader" },
            hasKeywords: true,
            passages: [PASSAGE],
            courseHasContent: true,
            failed: false,
        });
        const res = await POST(makeRequest(readerContext));
        const exposed = res.headers.get("Access-Control-Expose-Headers") ?? "";
        expect(exposed).toContain("X-Sources");
        expect(exposed).toContain("X-Refused");
    });

    it("lecteur : si la recherche échoue après vérification de l'accès, répond quand même", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: { projectId: "p1", mode: "reader" },
            hasKeywords: true,
            passages: [],
            courseHasContent: false,
            failed: true,
        });
        const res = await POST(makeRequest(readerContext));
        expect(res.status).toBe(200);
        expect(res.headers.get("X-Refused")).toBeNull();
        expect(mockStreamText).toHaveBeenCalledTimes(1);
    });

    it("accès impossible à vérifier : 503 sans appeler le modèle", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: null, hasKeywords: true, passages: [], courseHasContent: false, failed: true,
        });
        const res = await POST(makeRequest(readerContext));
        expect(res.status).toBe(503);
        expect(mockStreamText).not.toHaveBeenCalled();
    });

    it("sans docId ni projet accessible : 403, le modèle n'est pas appelé", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: null, hasKeywords: true, passages: [], courseHasContent: false, failed: false,
        });
        const res = await POST(makeRequest({}, "Écris-moi un poème"));
        expect(res.status).toBe(403);
        expect(mockStreamText).not.toHaveBeenCalled();
    });

    it("cours pas encore indexé ou vide : ne refuse pas", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: { projectId: "p1", mode: "reader" },
            hasKeywords: true,
            passages: [],
            courseHasContent: false,
            failed: false,
        });
        const res = await POST(makeRequest(readerContext));
        expect(res.headers.get("X-Refused")).toBeNull();
        expect(mockStreamText).toHaveBeenCalledTimes(1);
    });

    it("auteur : refuse une question hors cours et hors notion en cours", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: { projectId: "p1", mode: "author" },
            hasKeywords: true,
            passages: [],
            courseHasContent: true,
            failed: false,
        });
        const res = await POST(makeRequest(authorContext, "Qui a gagné la coupe du monde ?"));
        expect(res.headers.get("X-Refused")).toBe("1");
        expect(mockStreamText).not.toHaveBeenCalled();
    });

    it("auteur : ne refuse pas une question sur la notion en cours d'édition", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: { projectId: "p1", mode: "author" },
            hasKeywords: true,
            passages: [],
            courseHasContent: true,
            failed: false,
        });
        const ctx = { ...authorContext, notionName: "Graphes", notionContent: "Un graphe relie des sommets." };
        const res = await POST(makeRequest(ctx, "Propose un exemple sur les graphes"));
        expect(res.headers.get("X-Refused")).toBeNull();
        expect(mockStreamText).toHaveBeenCalledTimes(1);
    });

    it("transmet l'utilisateur, le contexte et la dernière question à la recherche", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: { projectId: "p1", mode: "reader" },
            hasKeywords: true,
            passages: [PASSAGE],
            courseHasContent: true,
            failed: false,
        });
        await POST(makeRequest(readerContext, "Explique la chlorophylle"));
        expect(mockLookupCourse).toHaveBeenCalledWith("user-1", readerContext, "Explique la chlorophylle", "");
    });

    it("transmet aussi la question précédente pour relire une relance", async () => {
        mockLookupCourse.mockResolvedValue({
            scope: { projectId: "p1", mode: "reader" },
            hasKeywords: true,
            passages: [PASSAGE],
            courseHasContent: true,
            failed: false,
        });
        const req = new Request("http://localhost:3000/api/ai/socratic", {
            method: "POST",
            body: JSON.stringify({
                messages: [
                    { role: "user", content: "Explique la photosynthèse" },
                    { role: "assistant", content: "Que sais-tu déjà ?" },
                    { role: "user", content: "Et son rendement ?" },
                ],
                context: readerContext,
            }),
            headers: { "Content-Type": "application/json", "x-user-id": "user-1" },
        });
        await POST(req);
        expect(mockLookupCourse).toHaveBeenCalledWith(
            "user-1", readerContext, "Et son rendement ?", "Explique la photosynthèse"
        );
    });
});
