import { describe, it, expect, vi, beforeEach } from "vitest";

/** Contrôle d'accès par rôle : les routes /api/admin/* sont réservées aux administrateurs. */

const prismaMock = vi.hoisted(() => ({
    project: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    user: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    document: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
}));
vi.mock("@/lib/prisma", () => ({ default: prismaMock }));

import { GET as listProjects } from "@/app/api/admin/projects/route";
import { GET as stats } from "@/app/api/admin/stats/route";

const req = (role?: string) =>
    new Request("http://localhost:3001/api/admin/x", {
        headers: { "x-user-id": "u1", ...(role ? { "x-user-role": role } : {}) },
    }) as any;

beforeEach(() => vi.clearAllMocks());

describe.each([
    ["GET /api/admin/projects", listProjects, prismaMock.project.findMany],
    ["GET /api/admin/stats", stats, prismaMock.user.count],
] as const)("%s", (_name, handler, firstQuery) => {
    it("refuse un utilisateur sans rôle administrateur (403), sans lire la base", async () => {
        for (const role of [undefined, "user", "teacher", "student"]) {
            const res = await handler(req(role));
            expect(res.status).toBe(403);
        }
        expect(firstQuery).not.toHaveBeenCalled();
    });

    it("accepte un administrateur", async () => {
        const res = await handler(req("admin"));
        expect(res.status).not.toBe(403);
    });
});
