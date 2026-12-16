/**
 * Module 8 — tests : rôles de collaboration, commentaires (fils, statut, mentions),
 * conservation des versions de projet.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        project: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
        comment: {
            findMany: vi.fn(),
            findFirst: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            delete: vi.fn(),
            deleteMany: vi.fn(),
        },
        notion: { findFirst: vi.fn() },
        user: { findMany: vi.fn() },
        notification: { createMany: vi.fn() },
        projectRevision: { findMany: vi.fn(), deleteMany: vi.fn(), create: vi.fn() },
        part: { findMany: vi.fn() },
    },
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/services/realtime-service", () => ({
    realtimeService: { broadcastStructureChange: vi.fn() },
}));

import { GET as getComments, POST as postComment } from "@/app/api/projects/[pr_name]/comments/route";
import { PATCH as patchComment, DELETE as deleteComment } from "@/app/api/projects/[pr_name]/comments/[commentId]/route";
import { applyRetentionPolicy } from "@/lib/project-snapshot";
import { GET as getRevisions } from "@/app/api/projects/[pr_name]/revisions/route";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const params = (extra: Record<string, string> = {}): any => ({ params: Promise.resolve({ pr_name: "Cours", ...extra }) });
const req = (url: string, method = "GET", body?: object, userId = "u2") =>
    new NextRequest(`http://localhost:3001${url}`, {
        method,
        headers: { "x-user-id": userId, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });

/** Projet appartenant à u1 ; u2 est invité avec le rôle donné. */
function projectWithRole(role: "EDITOR" | "COMMENTATOR" | "VIEWER" | null) {
    return { pr_id: "p1", pr_name: "Cours", owner_id: "u1", invitations: role ? [{ role }] : [] };
}

const author = { user_id: "u2", firstname: "Wes", lastname: "Ley", email: "w@x.fr" };

beforeEach(() => vi.clearAllMocks());

describe("commentaires — rôles", () => {
    it("un lecteur (VIEWER) ne peut pas commenter", async () => {
        mockPrisma.project.findFirst.mockResolvedValue(projectWithRole("VIEWER"));
        const res = await postComment(req("/api/projects/Cours/comments", "POST", { content: "Hello" }), params());
        expect(res.status).toBe(403);
        expect(mockPrisma.comment.create).not.toHaveBeenCalled();
    });

    it("un commentateur peut commenter un granule du projet", async () => {
        mockPrisma.project.findFirst.mockResolvedValue(projectWithRole("COMMENTATOR"));
        mockPrisma.notion.findFirst.mockResolvedValue({ notion_id: "n1" });
        mockPrisma.comment.create.mockResolvedValue({ comment_id: "c1", content: "Hello", mentions: [], author });
        const res = await postComment(
            req("/api/projects/Cours/comments", "POST", {
                content: "Hello",
                granule_type: "notion",
                granule_id: "n1",
                anchor_text: "texte cité",
                anchor_start: 3,
                anchor_end: 13,
            }),
            params()
        );
        expect(res.status).toBe(201);
        expect(mockPrisma.comment.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ granule_type: "notion", granule_id: "n1", anchor_text: "texte cité", pr_id: "p1" }),
            })
        );
    });

    it("refuse un ancrage sur un granule d'un autre projet", async () => {
        mockPrisma.project.findFirst.mockResolvedValue(projectWithRole("EDITOR"));
        mockPrisma.notion.findFirst.mockResolvedValue(null);
        const res = await postComment(
            req("/api/projects/Cours/comments", "POST", { content: "x", granule_type: "notion", granule_id: "autre" }),
            params()
        );
        expect(res.status).toBe(400);
    });

    it("notifie uniquement les membres mentionnés", async () => {
        mockPrisma.project.findFirst.mockResolvedValue(projectWithRole("EDITOR"));
        mockPrisma.comment.create.mockResolvedValue({ comment_id: "c2", content: "@a@b.fr regarde", mentions: ["a@b.fr"], author });
        mockPrisma.user.findMany.mockResolvedValue([{ user_id: "u1" }]);
        await postComment(req("/api/projects/Cours/comments", "POST", { content: "@a@b.fr regarde", mentions: ["a@b.fr"] }), params());
        expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
            data: [expect.objectContaining({ user_id: "u1", type: "COMMENT_MENTION" })],
        });
    });
});

describe("commentaires — fils et statut", () => {
    it("GET regroupe les réponses sous leur commentaire et renvoie le rôle", async () => {
        mockPrisma.project.findFirst.mockResolvedValue(projectWithRole("COMMENTATOR"));
        mockPrisma.comment.findMany.mockResolvedValue([
            { comment_id: "c1", parent_comment_id: null, content: "racine", created_at: new Date(1) },
            { comment_id: "c2", parent_comment_id: "c1", content: "réponse", created_at: new Date(2) },
            { comment_id: "c3", parent_comment_id: null, content: "autre", created_at: new Date(3) },
        ]);
        const res = await getComments(req("/api/projects/Cours/comments?status=open"), params());
        const json = await res.json();
        expect(json.data.role).toBe("COMMENTATOR");
        expect(json.data.comments.map((c: any) => c.comment_id)).toEqual(["c3", "c1"]); // plus récent d'abord
        expect(json.data.comments[1].replies.map((c: any) => c.comment_id)).toEqual(["c2"]);
        expect(mockPrisma.comment.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ status: "OPEN" }) })
        );
    });

    it("un commentateur peut résoudre un commentaire", async () => {
        mockPrisma.project.findFirst.mockResolvedValue(projectWithRole("COMMENTATOR"));
        mockPrisma.comment.findFirst.mockResolvedValue({ comment_id: "c1", author_id: "u1" });
        mockPrisma.comment.update.mockResolvedValue({ comment_id: "c1", status: "RESOLVED" });
        const res = await patchComment(req("/api/projects/Cours/comments/c1", "PATCH", { status: "RESOLVED" }), params({ commentId: "c1" }));
        expect(res.status).toBe(200);
    });

    it("on ne modifie pas le texte du commentaire d'un autre", async () => {
        mockPrisma.project.findFirst.mockResolvedValue(projectWithRole("EDITOR"));
        mockPrisma.comment.findFirst.mockResolvedValue({ comment_id: "c1", author_id: "u1" });
        const res = await patchComment(req("/api/projects/Cours/comments/c1", "PATCH", { content: "piraté" }), params({ commentId: "c1" }));
        expect(res.status).toBe(403);
    });

    it("supprimer un commentaire supprime aussi ses réponses", async () => {
        mockPrisma.project.findFirst.mockResolvedValue(projectWithRole("EDITOR"));
        mockPrisma.comment.findFirst.mockResolvedValue({ comment_id: "c1", author_id: "u2" });
        const res = await deleteComment(req("/api/projects/Cours/comments/c1", "DELETE"), params({ commentId: "c1" }));
        expect(res.status).toBe(200);
        expect(mockPrisma.comment.deleteMany).toHaveBeenCalledWith({ where: { parent_comment_id: "c1" } });
        expect(mockPrisma.comment.delete).toHaveBeenCalledWith({ where: { comment_id: "c1" } });
    });
});

describe("versions — politique de conservation", () => {
    const base = { pr_id: "p1", pr_name: "Cours", description: null, category: null, level: null, tags: null, author: null, language: null };

    it("supprime les versions au-delà du maximum (les plus anciennes)", async () => {
        mockPrisma.projectRevision.findMany.mockResolvedValue([{ id: "r4" }, { id: "r3" }, { id: "r2" }, { id: "r1" }]);
        await applyRetentionPolicy({ ...base, max_revisions: 3 }, 1);
        // 3 max, 1 place réservée pour la nouvelle version → on garde 2
        expect(mockPrisma.projectRevision.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["r2", "r1"] } } });
    });

    it("supprime les versions plus anciennes que la durée de conservation", async () => {
        mockPrisma.projectRevision.findMany.mockResolvedValue([]);
        await applyRetentionPolicy({ ...base, revision_retention_days: 30 });
        const call = mockPrisma.projectRevision.deleteMany.mock.calls[0][0];
        expect(call.where.project_id).toBe("p1");
        const cutoff: Date = call.where.created_at.lt;
        const days = (Date.now() - cutoff.getTime()) / 86400000;
        expect(Math.round(days)).toBe(30);
    });

    it("ne supprime jamais une version protégée (celle qu'on restaure), même la plus ancienne", async () => {
        mockPrisma.projectRevision.findMany.mockResolvedValue([{ id: "r3" }, { id: "r2" }, { id: "r1" }]);
        await applyRetentionPolicy({ ...base, max_revisions: 3, revision_retention_days: 30 }, 1, ["r1"]);
        // Purge par date : la version protégée est exclue
        const byDate = mockPrisma.projectRevision.deleteMany.mock.calls[0][0];
        expect(byDate.where.id).toEqual({ notIn: ["r1"] });
        // Purge par nombre : 3 max − 1 réservée − 1 protégée → on garde r3, on supprime r2, jamais r1
        expect(mockPrisma.projectRevision.deleteMany).toHaveBeenLastCalledWith({ where: { id: { in: ["r2"] } } });
    });

    it("lister les versions ne supprime rien et masque seulement les versions expirées", async () => {
        mockPrisma.project.findMany.mockResolvedValue([
            { pr_id: "p1", pr_name: "Cours", owner_id: "u1", revision_retention_days: 30, max_revisions: 5, invitations: [{ role: "VIEWER" }] },
        ]);
        mockPrisma.projectRevision.findMany.mockResolvedValue([]);
        const res = await getRevisions(req("/api/projects/Cours/revisions"), params());
        expect(res.status).toBe(200);
        expect(mockPrisma.projectRevision.deleteMany).not.toHaveBeenCalled();
        const where = mockPrisma.projectRevision.findMany.mock.calls[0][0].where;
        expect(where.created_at.gte).toBeInstanceOf(Date);
    });
});
