import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        classroom: { findUnique: vi.fn() },
        enrollment: { findUnique: vi.fn() },
        classroomProject: { findFirst: vi.fn() },
        notion: { findUnique: vi.fn() },
        learningActivity: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    },
}));

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));

import { POST } from "@/app/api/classrooms/[classId]/activity/route";
import { MAX_DELTA_S } from "@/lib/analytics/activity";

const CLASS_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";
const STUDENT_ID = "bbbbbbbbbbbbbbbbbbbbbbbb";
const TEACHER_ID = "cccccccccccccccccccccccc";
const DOC_ID = "dddddddddddddddddddddddd";
const PROJECT_ID = "eeeeeeeeeeeeeeeeeeeeeeee";
const NOTION_ID = "ffffffffffffffffffffffff";
const VISIT_ID = "3f1c2b9e-7a4d-4e8b-9c1a-2b3c4d5e6f70";

function call(body: unknown, userId: string | null = STUDENT_ID, classId = CLASS_ID) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (userId) headers["x-user-id"] = userId;
    const req = new NextRequest(`http://localhost:3001/api/classrooms/${classId}/activity`, {
        method: "POST",
        headers,
        body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return POST(req, { params: Promise.resolve({ classId }) });
}

const notionRead = { visit_id: VISIT_ID, type: "NOTION_READ", doc_id: DOC_ID, notion_id: NOTION_ID };

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.classroom.findUnique.mockResolvedValue({ id: CLASS_ID, teacher_id: TEACHER_ID });
    mockPrisma.enrollment.findUnique.mockResolvedValue({ id: "enr" });
    mockPrisma.classroomProject.findFirst.mockResolvedValue({ project_id: PROJECT_ID });
    mockPrisma.notion.findUnique.mockResolvedValue({
        paragraph: { chapter: { chapter_id: "chap-1", part: { part_id: "part-1", parent_pr: PROJECT_ID } } },
    });
    mockPrisma.learningActivity.findUnique.mockResolvedValue(null);
    mockPrisma.learningActivity.create.mockImplementation(async ({ data }: any) => ({
        visit_id: data.visit_id,
        duration_s: data.duration_s,
    }));
    mockPrisma.learningActivity.update.mockResolvedValue({ visit_id: VISIT_ID, duration_s: 60 });
});

describe("POST /api/classrooms/[classId]/activity — contrôles", () => {
    it("401 sans utilisateur", async () => {
        const res = await call(notionRead, null);
        expect(res.status).toBe(401);
    });

    it("422 si notion_id manque pour NOTION_READ", async () => {
        const res = await call({ visit_id: VISIT_ID, type: "NOTION_READ", doc_id: DOC_ID });
        expect(res.status).toBe(422);
        const json = await res.json();
        expect(json.errors.notion_id).toBeDefined();
    });

    it("422 si notion_id est fourni pour DOCUMENT_OPEN", async () => {
        const res = await call({ ...notionRead, type: "DOCUMENT_OPEN" });
        expect(res.status).toBe(422);
    });

    it("400 si le corps n'est pas du JSON", async () => {
        const res = await call("pas du json");
        expect(res.status).toBe(400);
    });

    it("n'enregistre rien pour l'enseignant de la classe", async () => {
        const res = await call(notionRead, TEACHER_ID);
        expect(res.status).toBe(200);
        expect((await res.json()).data.recorded).toBe(false);
        expect(mockPrisma.learningActivity.create).not.toHaveBeenCalled();
    });

    it("403 si l'utilisateur n'est pas inscrit", async () => {
        mockPrisma.enrollment.findUnique.mockResolvedValue(null);
        const res = await call(notionRead);
        expect(res.status).toBe(403);
    });

    it("404 si le document n'est pas un cours de la classe", async () => {
        mockPrisma.classroomProject.findFirst.mockResolvedValue(null);
        const res = await call(notionRead);
        expect(res.status).toBe(404);
    });

    it("404 si la notion appartient à un autre projet", async () => {
        mockPrisma.notion.findUnique.mockResolvedValue({
            paragraph: { chapter: { chapter_id: "c", part: { part_id: "p", parent_pr: "autre-projet" } } },
        });
        const res = await call(notionRead);
        expect(res.status).toBe(404);
    });
});

describe("POST /api/classrooms/[classId]/activity — enregistrement", () => {
    it("crée la visite avec partie et chapitre lus en base", async () => {
        const res = await call({ ...notionRead, duration_delta_s: 20 });
        expect(res.status).toBe(200);
        const { data } = mockPrisma.learningActivity.create.mock.calls[0][0];
        expect(data).toMatchObject({
            student_id: STUDENT_ID,
            classroom_id: CLASS_ID,
            project_id: PROJECT_ID,
            part_id: "part-1",
            chapter_id: "chap-1",
            notion_id: NOTION_ID,
            duration_s: 20,
        });
    });

    it("plafonne la durée d'une nouvelle visite", async () => {
        await call({ ...notionRead, duration_delta_s: 3000 });
        const { data } = mockPrisma.learningActivity.create.mock.calls[0][0];
        expect(data.duration_s).toBe(MAX_DELTA_S);
    });

    it("enregistre une ouverture de document sans notion", async () => {
        const res = await call({ visit_id: VISIT_ID, type: "DOCUMENT_OPEN", doc_id: DOC_ID });
        expect(res.status).toBe(200);
        expect(mockPrisma.notion.findUnique).not.toHaveBeenCalled();
        const { data } = mockPrisma.learningActivity.create.mock.calls[0][0];
        expect(data).toMatchObject({ type: "DOCUMENT_OPEN", notion_id: null, part_id: null });
    });

    it("n'ajoute pas plus que le temps réellement écoulé", async () => {
        mockPrisma.learningActivity.findUnique.mockResolvedValue({
            ...notionRead,
            student_id: STUDENT_ID,
            classroom_id: CLASS_ID,
            last_seen: new Date(Date.now() - 10_000), // 10 s plus tôt
        });
        await call({ ...notionRead, duration_delta_s: 100 });
        const { data } = mockPrisma.learningActivity.update.mock.calls[0][0];
        expect(data.duration_s.increment).toBeLessThanOrEqual(16);
        expect(data.duration_s.increment).toBeGreaterThanOrEqual(15);
    });

    it("403 si la visite appartient à un autre étudiant", async () => {
        mockPrisma.learningActivity.findUnique.mockResolvedValue({
            ...notionRead,
            student_id: "autre-etudiant",
            classroom_id: CLASS_ID,
            last_seen: new Date(),
        });
        const res = await call(notionRead);
        expect(res.status).toBe(403);
        expect(mockPrisma.learningActivity.update).not.toHaveBeenCalled();
    });

    it("409 si la visite concerne une autre notion", async () => {
        mockPrisma.learningActivity.findUnique.mockResolvedValue({
            ...notionRead,
            notion_id: "999999999999999999999999",
            student_id: STUDENT_ID,
            classroom_id: CLASS_ID,
            last_seen: new Date(),
        });
        const res = await call(notionRead);
        expect(res.status).toBe(409);
    });

    it("409 si deux créations simultanées entrent en conflit", async () => {
        mockPrisma.learningActivity.create.mockRejectedValue(
            new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "6" })
        );
        const res = await call(notionRead);
        expect(res.status).toBe(409);
    });
});
