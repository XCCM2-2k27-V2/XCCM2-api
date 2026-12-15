import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        classroom: { findUnique: vi.fn() },
        enrollment: { findUnique: vi.fn() },
        learningActivity: { findFirst: vi.fn() },
    },
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));

import { GET } from "@/app/api/classrooms/[classId]/reading-position/route";

const CLASS = "aaaaaaaaaaaaaaaaaaaaaaaa";
const STUDENT = "bbbbbbbbbbbbbbbbbbbbbbbb";
const TEACHER = "cccccccccccccccccccccccc";
const DOC = "dddddddddddddddddddddddd";
const NOTION = "ffffffffffffffffffffffff";

const call = (query: string, user: string = STUDENT) =>
    GET(new NextRequest(`http://localhost/api/classrooms/${CLASS}/reading-position${query}`, { headers: { "x-user-id": user } }),
        { params: Promise.resolve({ classId: CLASS }) });

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.classroom.findUnique.mockResolvedValue({ teacher_id: TEACHER });
    mockPrisma.enrollment.findUnique.mockResolvedValue({ id: "enr" });
});

describe("GET position de lecture", () => {
    it("renvoie la dernière notion lue du document", async () => {
        const seen = new Date("2026-12-10T10:00:00Z");
        mockPrisma.learningActivity.findFirst.mockResolvedValue({ notion_id: NOTION, last_seen: seen });
        const body = await (await call(`?doc_id=${DOC}`)).json();
        expect(body.data.position).toEqual({ notion_id: NOTION, last_seen: seen.toISOString() });
        expect(mockPrisma.learningActivity.findFirst).toHaveBeenCalledWith({
            where: { student_id: STUDENT, classroom_id: CLASS, doc_id: DOC, type: "NOTION_READ", duration_s: { gt: 0 } },
            orderBy: { last_seen: "desc" },
            select: { notion_id: true, last_seen: true },
        });
    });

    it("null si rien n'a été lu, ou pour l'enseignant", async () => {
        mockPrisma.learningActivity.findFirst.mockResolvedValue(null);
        expect((await (await call(`?doc_id=${DOC}`)).json()).data.position).toBeNull();
        expect((await (await call(`?doc_id=${DOC}`, TEACHER)).json()).data.position).toBeNull();
    });

    it("doc_id requis ; réservé aux inscrits", async () => {
        expect((await call("")).status).toBe(400);
        mockPrisma.enrollment.findUnique.mockResolvedValue(null);
        expect((await call(`?doc_id=${DOC}`)).status).toBe(403);
    });
});
