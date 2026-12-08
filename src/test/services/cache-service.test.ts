import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Faux Redis en mémoire qui se comporte comme ioredis : il ne stocke que des
 * chaînes (une valeur non textuelle est convertie avec String()). C'est ce qui
 * produisait "[object Object]" quand le service passait un objet tel quel.
 */
const store = vi.hoisted(() => new Map<string, string>());

vi.mock("@/lib/redis", () => ({
    default: {
        get: vi.fn(async (key: string) => store.get(key) ?? null),
        set: vi.fn(async (key: string, value: unknown) => {
            store.set(key, String(value));
            return "OK";
        }),
        del: vi.fn(async (...keys: string[]) => keys.filter((k) => store.delete(k)).length),
        keys: vi.fn(async () => Array.from(store.keys())),
    },
}));

import redis from "@/lib/redis";
import { cacheService } from "@/services/cache-service";

beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
});

describe("cacheService — sérialisation", () => {
    it("restitue un objet mis en cache à l'identique", async () => {
        const projects = { projects: [{ pr_id: "p1", pr_name: "e2e-demo" }], count: 1 };

        await cacheService.set("projects:user:u1", projects, 300);

        expect(await cacheService.get("projects:user:u1")).toEqual(projects);
    });

    it("stocke du JSON avec la durée de vie demandée", async () => {
        await cacheService.set("k", { a: 1 }, 120);

        expect(redis.set).toHaveBeenCalledWith("k", '{"a":1}', "EX", 120);
    });

    it("restitue les valeurs « vides » (liste vide, 0, false) sans les prendre pour une absence", async () => {
        await cacheService.set("vide", { projects: [], count: 0 });
        await cacheService.set("zero", 0);
        await cacheService.set("faux", false);

        expect(await cacheService.get("vide")).toEqual({ projects: [], count: 0 });
        expect(await cacheService.get("zero")).toBe(0);
        expect(await cacheService.get("faux")).toBe(false);
    });

    it("renvoie null pour une clé absente", async () => {
        expect(await cacheService.get("absente")).toBeNull();
    });

    it("ignore une valeur illisible laissée par l'ancienne version ([object Object])", async () => {
        store.set("projects:user:u1", "[object Object]");

        expect(await cacheService.get("projects:user:u1")).toBeNull();
    });

    it("ne met pas undefined en cache", async () => {
        await cacheService.set("rien", undefined);

        expect(redis.set).not.toHaveBeenCalled();
    });
});
