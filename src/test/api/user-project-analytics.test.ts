/**
 * GET /api/user/projects/[projectId]/analytics : statistiques d'un projet personnel.
 *
 * Régression corrigée : les imports du fichier avaient disparu (NextRequest,
 * prisma, réponses), la route levait une ReferenceError et répondait toujours 500.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: { project: { findFirst: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));

import { GET } from "@/app/api/user/projects/[projectId]/analytics/route";

const params = { params: Promise.resolve({ projectId: "p1" }) };
const req = (userId?: string) =>
    new NextRequest("http://x/api/user/projects/p1/analytics", { headers: userId ? { "x-user-id": userId } : {} });

beforeEach(() => vi.clearAllMocks());

describe("GET /api/user/projects/[projectId]/analytics", () => {
    it("401 sans utilisateur", async () => {
        expect((await GET(req(), params)).status).toBe(401);
    });

    it("404 si le projet n'appartient pas à l'utilisateur", async () => {
        mockPrisma.project.findFirst.mockResolvedValue(null);
        const res = await GET(req("u1"), params);
        expect(res.status).toBe(404);
        expect(mockPrisma.project.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { pr_id: "p1", owner_id: "u1" },
        }));
    });

    it("200 avec les totaux et les documents les plus consultés", async () => {
        mockPrisma.project.findFirst.mockResolvedValue({
            pr_id: "p1", pr_name: "Algo", created_at: new Date(), updated_at: new Date(),
            is_published: true, description: null, category: null, level: null,
            _count: { parts: 2, documents: 2, comments: 1 },
            documents: [
                { doc_id: "d1", doc_name: "A", consult: 3, downloaded: 1, _count: { likes: 2, views: 2 } },
                { doc_id: "d2", doc_name: "B", consult: 10, downloaded: 0, _count: { likes: 0, views: 5 } },
            ],
            parts: [{ _count: { chapters: 3 } }, { _count: { chapters: 1 } }],
        });

        const res = await GET(req("u1"), params);
        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(data.stats).toMatchObject({ parts: 2, chapters: 4, views: 13, downloads: 1, likes: 2, uniqueViews: 7 });
        expect(data.topDocuments[0]).toMatchObject({ id: "d2", views: 10 });
    });
});
