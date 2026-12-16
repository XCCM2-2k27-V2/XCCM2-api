import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Chaque route qui appelle un modèle d'IA doit refuser l'appel (429) quand
 * l'utilisateur a dépassé sa limite, AVANT tout appel au modèle.
 */

const mocks = vi.hoisted(() => ({
    generateText: vi.fn(),
    streamText: vi.fn(),
    incrWithTtl: vi.fn(),
}));

vi.mock("ai", async (importOriginal) => {
    const actual = await importOriginal<typeof import("ai")>();
    return { ...actual, generateText: mocks.generateText, streamText: mocks.streamText, tool: vi.fn((c) => c) };
});
vi.mock("@ai-sdk/mistral", () => ({ mistral: vi.fn(() => "mistral-mock-model") }));
vi.mock("@/lib/redis", () => ({ default: { incrWithTtl: mocks.incrWithTtl } }));
vi.mock("@/lib/auth", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/auth")>();
    return { ...actual, verifyToken: vi.fn(async () => ({ userId: "user-1" })) };
});
vi.mock("@/lib/prisma", () => ({ default: {} }));
vi.mock("@/lib/chatbot", () => ({ rephraseNotion: vi.fn() }));

import { POST as agent } from "@/app/api/ai/agent/route";
import { POST as editor } from "@/app/api/ai/editor/route";
import { POST as socratic } from "@/app/api/ai/socratic/route";
import { POST as audit } from "@/app/api/ai/audit/route";
import { POST as analyze } from "@/app/api/ai/analyze-pedagogical/route";
import { POST as rephrase } from "@/app/api/projects/[pr_name]/parts/[part_title]/chapters/[chapter_title]/paragraphs/[para_name]/notions/[notion_name]/rephrase/route";

const body = { messages: [{ role: "user", content: "Bonjour" }], content: "texte", text: "texte" };

function makeRequest(headers: Record<string, string> = {}) {
    return new Request("http://localhost:3001/api/ai/x", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json", Authorization: "Bearer t", ...headers },
    }) as any;
}

const rephraseCtx = {
    params: Promise.resolve({ pr_name: "p", part_title: "a", chapter_title: "b", para_name: "c", notion_name: "d" }),
};

const routes: Array<[string, string, (req: any) => Promise<Response>]> = [
    ["agent", "agent", agent],
    ["editor", "editor", editor],
    ["socratic", "socratic", socratic],
    ["audit", "audit", audit],
    ["analyze-pedagogical", "analyze-pedagogical", analyze],
    ["rephrase", "rephrase", (req) => (rephrase as any)(req, rephraseCtx)],
];

beforeEach(() => {
    vi.clearAllMocks();
    process.env.MISTRAL_API_KEY = "test-key";
});

describe.each(routes)("route IA %s", (_name, action, handler) => {
    it("renvoie 429 avec Retry-After quand la limite est dépassée, sans appeler le modèle", async () => {
        mocks.incrWithTtl.mockResolvedValue({ count: 1000, ttl: 300 });
        const res = await handler(makeRequest({ "x-user-id": "user-1" }));
        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBe("300");
        expect(mocks.incrWithTtl).toHaveBeenCalledWith(`rl:ai:${action}:user-1`, expect.any(Number));
        expect(mocks.generateText).not.toHaveBeenCalled();
        expect(mocks.streamText).not.toHaveBeenCalled();
    });

    it("renvoie 503 si Redis est indisponible : l'appel au modèle est refusé, sans accuser l'utilisateur", async () => {
        mocks.incrWithTtl.mockResolvedValue(null);
        const res = await handler(makeRequest({ "x-user-id": "user-1" }));
        expect(res.status).toBe(503);
    });

    it("renvoie 401 sans utilisateur identifié", async () => {
        const res = await handler(makeRequest());
        expect(res.status).toBe(401);
        expect(mocks.incrWithTtl).not.toHaveBeenCalled();
    });
});
