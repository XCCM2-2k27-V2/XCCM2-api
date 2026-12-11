import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { load } = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/analytics/load-class-data", () => ({ loadClassAnalyticsData: load }));

import { GET } from "@/app/api/classrooms/[classId]/my-progress/route";

const enrolled = (id: string, firstname: string) => ({ enrolled_at: new Date(), student: { user_id: id, firstname, lastname: "X", email: `${id}@x` } });
const data = {
    teacherId: "prof",
    classroom: { name: "Algo", passThreshold: null },
    notionInfos: [],
    input: {
        enrollments: [enrolled("s1", "Alice"), enrolled("s2", "Bruno")],
        exercises: [{ id: "e1", title: "E", type: "QCU", settings: {} }],
        submissions: [{ student_id: "s2", exercise_id: "e1", score: 9, submitted_at: new Date() }],
        classPassThreshold: null,
    },
};
const call = (userId: string | null, query = "") => {
    const headers = new Headers();
    if (userId) headers.set("x-user-id", userId);
    return GET(new NextRequest(`http://x/api/classrooms/c1/my-progress${query}`, { headers }), { params: Promise.resolve({ classId: "c1" }) });
};

describe("GET /classrooms/:classId/my-progress", () => {
    beforeEach(() => load.mockReset().mockResolvedValue(data));

    it("401 sans utilisateur, 404 si la classe n'existe pas", async () => {
        expect((await call(null)).status).toBe(401);
        load.mockResolvedValue(null);
        expect((await call("s1")).status).toBe(404);
    });

    it("403 pour un non-inscrit, y compris le professeur", async () => {
        expect((await call("prof")).status).toBe(403);
        expect((await call("intrus")).status).toBe(403);
    });

    it("renvoie uniquement la progression de l'étudiant connecté, sans données nominatives des autres", async () => {
        const res = await call("s1", "?weeks=4");
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.summary.student.user_id).toBe("s1");
        expect(body.data.trends.student).toHaveLength(4);
        expect(JSON.stringify(body.data)).not.toContain("Bruno");
        expect(JSON.stringify(body.data)).not.toContain("s2");
    });
});
