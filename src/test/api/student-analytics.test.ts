import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { load } = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/analytics/load-class-data", () => ({ loadClassAnalyticsData: load }));

import { GET } from "@/app/api/classrooms/[classId]/analytics/students/[studentId]/route";

const call = (userId: string | null, studentId = "s1", query = "") => {
    const headers = new Headers();
    if (userId) headers.set("x-user-id", userId);
    return GET(new NextRequest(`http://localhost/api/classrooms/c1/analytics/students/${studentId}${query}`, { headers }), {
        params: Promise.resolve({ classId: "c1", studentId }),
    });
};

const data = {
    teacherId: "t1",
    notionInfos: [],
    input: {
        enrollments: [{ enrolled_at: new Date(), student: { user_id: "s1", firstname: "A", lastname: "B", email: "a@b" } }],
        exercises: [],
        submissions: [],
        classPassThreshold: null,
    },
};

describe("GET /classrooms/:classId/analytics/students/:studentId", () => {
    beforeEach(() => load.mockReset());

    it("401 sans utilisateur", async () => {
        expect((await call(null)).status).toBe(401);
    });

    it("404 si la classe n'existe pas", async () => {
        load.mockResolvedValue(null);
        expect((await call("t1")).status).toBe(404);
    });

    it("403 pour un autre utilisateur que le professeur, y compris l'étudiant lui-même", async () => {
        load.mockResolvedValue(data);
        expect((await call("s1")).status).toBe(403);
        expect((await call("autre")).status).toBe(403);
    });

    it("404 si l'étudiant n'est pas inscrit", async () => {
        load.mockResolvedValue(data);
        expect((await call("t1", "inconnu")).status).toBe(404);
    });

    it("200 avec la fiche, et la période demandée", async () => {
        load.mockResolvedValue(data);
        const res = await call("t1", "s1", "?weeks=8");
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.summary.student.user_id).toBe("s1");
        expect(body.data.trends.student).toHaveLength(8);
    });
});
