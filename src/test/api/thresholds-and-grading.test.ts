import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        classroom: { findUnique: vi.fn() },
        assignmentSubmission: { findUnique: vi.fn(), update: vi.fn() },
    },
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));

import { exerciseSettingsSchema, updateClassroomSchema } from "@/utils/validation";
import { PATCH as grade } from "@/app/api/classrooms/[classId]/assignments/[assignmentId]/submit/route";

describe("réglages d'exercice", () => {
    it("accepte barème et seuil valides, et garde les autres réglages", () => {
        expect(exerciseSettingsSchema.parse({ points: 20, passThreshold: 60, isBlocking: true })).toEqual({ points: 20, passThreshold: 60, isBlocking: true });
        expect(exerciseSettingsSchema.parse({ passThreshold: null }).passThreshold).toBeNull();
    });

    it("refuse un barème nul ou excessif et un seuil hors de 1–100 %", () => {
        for (const bad of [{ points: 0 }, { points: 1001 }, { passThreshold: 0 }, { passThreshold: 101 }, { passThreshold: 55.5 }]) {
            expect(exerciseSettingsSchema.safeParse(bad).success).toBe(false);
        }
    });
});

describe("seuil de réussite de la classe", () => {
    it("modifiable seul, remis au défaut avec null, borné à 1–100 %", () => {
        expect(updateClassroomSchema.parse({ pass_threshold: 60 })).toEqual({ pass_threshold: 60 });
        expect(updateClassroomSchema.parse({ pass_threshold: null })).toEqual({ pass_threshold: null });
        expect(updateClassroomSchema.safeParse({ pass_threshold: 0 }).success).toBe(false);
        expect(updateClassroomSchema.safeParse({}).success).toBe(false);
    });
});

describe("PATCH notation d'un devoir", () => {
    const call = (body: unknown, user = "prof") =>
        grade(new NextRequest("http://x", { method: "PATCH", headers: { "x-user-id": user }, body: JSON.stringify(body) }),
            { params: Promise.resolve({ classId: "c1", assignmentId: "d1" }) });

    beforeEach(() => {
        mockPrisma.classroom.findUnique.mockReset().mockResolvedValue({ id: "c1", teacher_id: "prof" });
        mockPrisma.assignmentSubmission.findUnique.mockReset().mockResolvedValue({ assignment: { id: "d1", classroom_id: "c1", max_points: 10 } });
        mockPrisma.assignmentSubmission.update.mockReset().mockImplementation(({ data }) => Promise.resolve({ id: "sub", ...data }));
    });

    it("enregistre une note dans le barème du devoir", async () => {
        const res = await call({ submissionId: "sub", score: "8,5".replace(",", "."), feedback: " Bien " });
        expect(res.status).toBe(200);
        expect(mockPrisma.assignmentSubmission.update).toHaveBeenCalledWith({ where: { id: "sub" }, data: { score: 8.5, feedback: "Bien" } });
    });

    it("refuse une note hors barème (sur 10 ici) ou négative", async () => {
        expect((await call({ submissionId: "sub", score: 12 })).status).toBe(400);
        expect((await call({ submissionId: "sub", score: -1 })).status).toBe(400);
        expect(mockPrisma.assignmentSubmission.update).not.toHaveBeenCalled();
    });

    it("utilise 20 comme barème par défaut", async () => {
        mockPrisma.assignmentSubmission.findUnique.mockResolvedValue({ assignment: { id: "d1", classroom_id: "c1", max_points: null } });
        expect((await call({ submissionId: "sub", score: 18 })).status).toBe(200);
        expect((await call({ submissionId: "sub", score: 21 })).status).toBe(400);
    });

    it("refuse de noter la copie d'un autre devoir ou d'une autre classe", async () => {
        mockPrisma.assignmentSubmission.findUnique.mockResolvedValue({ assignment: { id: "autre", classroom_id: "c1", max_points: 20 } });
        expect((await call({ submissionId: "sub", score: 10 })).status).toBe(404);
        mockPrisma.assignmentSubmission.findUnique.mockResolvedValue({ assignment: { id: "d1", classroom_id: "c2", max_points: 20 } });
        expect((await call({ submissionId: "sub", score: 10 })).status).toBe(404);
        expect(mockPrisma.assignmentSubmission.update).not.toHaveBeenCalled();
    });

    it("réservé au professeur de la classe", async () => {
        expect((await call({ submissionId: "sub", score: 10 }, "eleve")).status).toBe(403);
    });
});
