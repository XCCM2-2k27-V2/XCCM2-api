import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { rateLimit, enforceAiRateLimit, guardAiRoute, getClientIp } from "@/lib/rateLimit";

// Redis est simulé : on contrôle directement ce que renvoie le compteur atomique.
vi.mock("@/lib/redis", () => ({
    default: {
        incrWithTtl: vi.fn(),
    },
}));

import redis from "@/lib/redis";

/** Simule l'état du compteur après l'incrément : total et secondes restantes. */
const counterIs = (count: number, ttl = 900) =>
    vi.mocked(redis.incrWithTtl).mockResolvedValue({ count, ttl });

/** Simule une panne de Redis (incrWithTtl renvoie null dans ce cas). */
const redisDown = () => vi.mocked(redis.incrWithTtl).mockResolvedValue(null);

beforeEach(() => {
    vi.mocked(redis.incrWithTtl).mockReset();
});

describe("rateLimit", () => {
    it("autorise la première requête", async () => {
        counterIs(1);
        const result = await rateLimit("login:127.0.0.1", 5, 900);
        expect(result.allowed).toBe(true);
        expect(result.remaining).toBe(4);
    });

    it("autorise jusqu'à la limite incluse", async () => {
        counterIs(5);
        const result = await rateLimit("login:127.0.0.1", 5, 900);
        expect(result.allowed).toBe(true);
        expect(result.remaining).toBe(0);
    });

    it("bloque au-delà de la limite", async () => {
        counterIs(6);
        const result = await rateLimit("login:127.0.0.1", 5, 900);
        expect(result.allowed).toBe(false);
        expect(result.remaining).toBe(0);
    });

    it("préfixe la clé par rl: et transmet la durée de la fenêtre", async () => {
        counterIs(1);
        await rateLimit("login:127.0.0.1", 5, 900);
        expect(redis.incrWithTtl).toHaveBeenCalledWith("rl:login:127.0.0.1", 900);
    });

    it("renvoie le temps réellement restant avant la remise à zéro", async () => {
        counterIs(3, 120);
        const result = await rateLimit("login:127.0.0.1", 5, 900);
        expect(result.resetInSeconds).toBe(120);
    });

    it("laisse passer par défaut si Redis est indisponible (fail open)", async () => {
        redisDown();
        const result = await rateLimit("login:127.0.0.1", 5, 900);
        expect(result.allowed).toBe(true);
    });

    it("bloque si Redis est indisponible avec failClosed", async () => {
        redisDown();
        const result = await rateLimit("ai:x:u1", 5, 900, { failClosed: true });
        expect(result.allowed).toBe(false);
        expect(result.unavailable).toBe(true);
    });
});

describe("enforceAiRateLimit", () => {
    afterEach(() => {
        delete process.env.AI_RATE_LIMIT;
        delete process.env.AI_RATE_WINDOW_SEC;
    });

    it("renvoie null quand l'action est autorisée", async () => {
        counterIs(1, 600);
        expect(await enforceAiRateLimit("user-1", "rephrase")).toBeNull();
        expect(redis.incrWithTtl).toHaveBeenCalledWith("rl:ai:rephrase:user-1", 600);
    });

    it("renvoie une réponse 429 avec Retry-After quand la limite est dépassée", async () => {
        counterIs(21, 125);
        const response = await enforceAiRateLimit("user-1", "rephrase");
        expect(response).not.toBeNull();
        expect(response!.status).toBe(429);
        expect(response!.headers.get("Retry-After")).toBe("125");
        const body = await response!.json();
        expect(body.success).toBe(false);
        expect(body.message).toContain("3 minutes"); // 125 s arrondies à la minute supérieure
    });

    it("bloque si Redis est indisponible", async () => {
        redisDown();
        const response = await enforceAiRateLimit("user-1");
        expect(response?.status).toBe(503);
        expect(response?.headers.get("Retry-After")).toBe("60");
        const body = await response!.json();
        expect(body.message).toMatch(/momentanément indisponible/);
    });

    it("lit les limites dans le .env", async () => {
        process.env.AI_RATE_LIMIT = "2";
        process.env.AI_RATE_WINDOW_SEC = "60";
        counterIs(3, 60);
        const response = await enforceAiRateLimit("user-1", "agent");
        expect(response?.status).toBe(429);
        expect(redis.incrWithTtl).toHaveBeenCalledWith("rl:ai:agent:user-1", 60);
    });
});

describe("getClientIp", () => {
    it("extrait l'IP depuis x-real-ip", () => {
        const req = new Request("http://localhost/api/test", {
            headers: { "x-real-ip": "192.168.1.1" },
        });
        expect(getClientIp(req)).toBe("192.168.1.1");
    });

    it("extrait la première IP depuis x-forwarded-for", () => {
        const req = new Request("http://localhost/api/test", {
            headers: { "x-forwarded-for": "10.0.0.1, 10.0.0.2" },
        });
        expect(getClientIp(req)).toBe("10.0.0.1");
    });

    it("retourne 'unknown' si aucun header IP présent", () => {
        const req = new Request("http://localhost/api/test");
        expect(getClientIp(req)).toBe("unknown");
    });
});

describe("guardAiRoute", () => {
    const req = (headers: Record<string, string> = {}) =>
        new Request("http://localhost/api/ai/editor", { method: "POST", headers });

    it("renvoie 401 sans en-tête x-user-id, sans toucher au compteur", async () => {
        const response = await guardAiRoute(req(), "editor");
        expect(response?.status).toBe(401);
        expect(redis.incrWithTtl).not.toHaveBeenCalled();
    });

    it("laisse passer sous la limite et compte par utilisateur et par action", async () => {
        counterIs(1);
        expect(await guardAiRoute(req({ "x-user-id": "u-42" }), "editor")).toBeNull();
        expect(redis.incrWithTtl).toHaveBeenCalledWith("rl:ai:editor:u-42", expect.any(Number));
    });

    it("renvoie 429 au-delà de la limite", async () => {
        counterIs(999, 120);
        const response = await guardAiRoute(req({ "x-user-id": "u-42" }), "editor");
        expect(response?.status).toBe(429);
        expect(response?.headers.get("Retry-After")).toBe("120");
    });
});
