import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { rateLimit, enforceAiRateLimit, getClientIp } from "@/lib/rateLimit";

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
        expect(result.unavailable).toBe(false);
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
        expect(result.unavailable).toBe(false); // limite atteinte, pas une panne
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
        expect(result.unavailable).toBe(true);
    });

    it("bloque si Redis est indisponible avec failClosed, en signalant la panne", async () => {
        redisDown();
        const result = await rateLimit("ai:x:u1", 5, 900, { failClosed: true });
        expect(result.allowed).toBe(false);
        expect(result.unavailable).toBe(true); // distingue la panne d'une limite atteinte
        expect(result.resetInSeconds).toBe(60); // délai de reprise du disjoncteur Redis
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

    it("répond 503 « Assistant momentanément indisponible » si Redis est en panne", async () => {
        redisDown();
        const response = await enforceAiRateLimit("user-1");
        expect(response).not.toBeNull();
        expect(response!.status).toBe(503);
        expect(response!.headers.get("Retry-After")).toBe("60");
        const body = await response!.json();
        expect(body.success).toBe(false);
        expect(body.message).toContain("Assistant momentanément indisponible");
        expect(body.message).not.toContain("Trop de demandes"); // la panne n'est pas la faute de l'utilisateur
    });

    it("répond toujours 429 quand la limite est réellement atteinte", async () => {
        counterIs(21, 600);
        const response = await enforceAiRateLimit("user-1");
        expect(response?.status).toBe(429);
        expect((await response!.json()).message).toContain("Trop de demandes");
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
