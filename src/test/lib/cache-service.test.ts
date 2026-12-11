import { beforeEach, describe, expect, it, vi } from "vitest";

// Comme Redis : ne conserve que du texte.
const { store } = vi.hoisted(() => ({ store: new Map<string, string>() }));
vi.mock("@/lib/redis", () => ({
    default: {
        get: async (key: string) => store.get(key) ?? null,
        set: async (key: string, value: unknown) => void store.set(key, String(value)),
        del: async (...keys: string[]) => keys.forEach((k) => store.delete(k)),
        keys: async (pattern: string) =>
            [...store.keys()].filter((k) => k.startsWith(pattern.replace(/\*$/, ""))),
    },
}));

import { cacheService } from "@/services/cache-service";

beforeEach(() => store.clear());

describe("cacheService", () => {
    it("rend l'objet tel qu'il a été stocké", async () => {
        const value = { projects: [{ pr_name: "L’algèbre" }], count: 1 };
        await cacheService.set("projects:user:u1", value);
        expect(await cacheService.get("projects:user:u1")).toEqual(value);
    });

    it("ignore une ancienne entrée illisible", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        store.set("projects:user:u1", "[object Object]");
        expect(await cacheService.get("projects:user:u1")).toBeNull();
    });

    it("vide les listes de projets de tous les utilisateurs", async () => {
        await cacheService.set("projects:user:u1", { count: 1 });
        await cacheService.set("projects:user:u2", { count: 2 });
        await cacheService.set("library:all_documents:page1", { count: 3 });
        await cacheService.invalidateProjectLists();
        expect([...store.keys()]).toEqual(["library:all_documents:page1"]);
    });
});
