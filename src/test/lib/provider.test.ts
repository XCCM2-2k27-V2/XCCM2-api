import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const chatModel = vi.hoisted(() => vi.fn((id: string) => `hosted:${id}`));
const createOpenAICompatible = vi.hoisted(() => vi.fn((_opts: unknown) => ({ chatModel })));
const mistralMock = vi.hoisted(() => vi.fn((id: string) => `mistral:${id}`));

vi.mock("@ai-sdk/openai-compatible", () => ({ createOpenAICompatible }));
vi.mock("@ai-sdk/mistral", () => ({ mistral: mistralMock }));

import { getModel, isAiConfigured } from "@/lib/ai/provider";

const ENV_KEYS = [
    "AI_PROVIDER",
    "AI_BASE_URL",
    "AI_MODEL",
    "AI_MODEL_FAST",
    "AI_API_KEY",
    "MISTRAL_API_KEY",
] as const;

const saved: Record<string, string | undefined> = {};

beforeEach(() => {
    vi.clearAllMocks();
    for (const k of ENV_KEYS) {
        saved[k] = process.env[k];
        delete process.env[k];
    }
});

afterEach(() => {
    for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
    }
});

describe("provider — mode mistral (défaut)", () => {
    it("n'est pas configuré sans MISTRAL_API_KEY", () => {
        expect(isAiConfigured()).toBe(false);
    });

    it("est configuré avec MISTRAL_API_KEY", () => {
        process.env.MISTRAL_API_KEY = "test-key";
        expect(isAiConfigured()).toBe(true);
    });

    it("getModel('chat') utilise le modèle medium", () => {
        expect(getModel()).toBe("mistral:mistral-medium-latest");
        expect(getModel("chat")).toBe("mistral:mistral-medium-latest");
    });

    it("getModel('fast') utilise le modèle small", () => {
        expect(getModel("fast")).toBe("mistral:mistral-small-latest");
    });
});

describe("provider — mode hosted", () => {
    beforeEach(() => {
        process.env.AI_PROVIDER = "hosted";
    });

    it("n'est pas configuré sans AI_BASE_URL (même avec une clé Mistral)", () => {
        process.env.MISTRAL_API_KEY = "test-key";
        expect(isAiConfigured()).toBe(false);
    });

    it("est configuré avec AI_BASE_URL", () => {
        process.env.AI_BASE_URL = "http://ollama:11434/v1";
        expect(isAiConfigured()).toBe(true);
    });

    it("getModel lance une erreur claire sans AI_BASE_URL", () => {
        expect(() => getModel()).toThrow(/AI_BASE_URL/);
    });

    it("utilise AI_BASE_URL, AI_MODEL et AI_MODEL_FAST selon le rôle", () => {
        process.env.AI_BASE_URL = "http://ollama:11434/v1";
        process.env.AI_MODEL = "gros-modele";
        process.env.AI_MODEL_FAST = "petit-modele";
        process.env.AI_API_KEY = "secret";

        expect(getModel("chat")).toBe("hosted:gros-modele");
        expect(getModel("fast")).toBe("hosted:petit-modele");
        expect(createOpenAICompatible).toHaveBeenCalledWith(
            expect.objectContaining({
                baseURL: "http://ollama:11434/v1",
                apiKey: "secret",
            })
        );
        expect(mistralMock).not.toHaveBeenCalled();
    });

    it("retombe sur AI_MODEL pour 'fast', puis sur le modèle par défaut", () => {
        process.env.AI_BASE_URL = "http://ollama:11434/v1";
        process.env.AI_MODEL = "unique";
        expect(getModel("fast")).toBe("hosted:unique");

        delete process.env.AI_MODEL;
        expect(getModel("chat")).toBe("hosted:qwen2.5:7b-instruct");
    });
});