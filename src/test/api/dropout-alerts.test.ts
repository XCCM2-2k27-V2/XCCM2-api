import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma, load } = vi.hoisted(() => ({
    mockPrisma: { classroom: { findMany: vi.fn() }, notification: { findMany: vi.fn(), createMany: vi.fn() } },
    load: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/lib/analytics/load-class-data", () => ({ loadClassAnalyticsData: load }));

import { POST as cron } from "@/app/api/cron/dropout-alerts/route";
import { GET as preview, POST as send } from "@/app/api/classrooms/[classId]/analytics/alerts/route";

const never = new Date(Date.now() - 30 * 86400000);
const data = {
    teacherId: "prof",
    classroom: { name: "Algo", passThreshold: null },
    notionInfos: [],
    input: {
        enrollments: [{ enrolled_at: never, student: { user_id: "s1", firstname: "A", lastname: "B", email: "a@b" } }],
        exercises: [], submissions: [], classPassThreshold: null,
    },
};
const req = (url: string, init: { headers?: Record<string, string>; body?: unknown } = {}) =>
    new NextRequest(url, { method: "POST", headers: init.headers, body: init.body ? JSON.stringify(init.body) : undefined });

beforeEach(() => {
    load.mockReset().mockResolvedValue(data);
    mockPrisma.classroom.findMany.mockReset().mockResolvedValue([{ id: "c1" }]);
    mockPrisma.notification.findMany.mockReset().mockResolvedValue([]);
    mockPrisma.notification.createMany.mockReset();
});

describe("POST /api/cron/dropout-alerts", () => {
    const original = process.env.CRON_SECRET;
    afterEach(() => { process.env.CRON_SECRET = original; });

    it("503 si CRON_SECRET n'est pas configuré", async () => {
        delete process.env.CRON_SECRET;
        expect((await cron(req("http://x/api/cron/dropout-alerts"))).status).toBe(503);
    });

    it("401 sans le bon secret", async () => {
        process.env.CRON_SECRET = "s3cret";
        expect((await cron(req("http://x/api/cron/dropout-alerts"))).status).toBe(401);
        expect((await cron(req("http://x/api/cron/dropout-alerts", { headers: { authorization: "Bearer faux!!" } }))).status).toBe(401);
        expect(mockPrisma.classroom.findMany).not.toHaveBeenCalled();
    });

    it("200 : traite chaque classe et envoie alerte + rappel", async () => {
        process.env.CRON_SECRET = "s3cret";
        const res = await cron(req("http://x/api/cron/dropout-alerts", { headers: { authorization: "Bearer s3cret" } }));
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toMatchObject({ classrooms: 1, sent: 2 });
    });
});

describe("/api/classrooms/:classId/analytics/alerts", () => {
    const params = { params: Promise.resolve({ classId: "c1" }) };

    it("réservé au professeur", async () => {
        expect((await preview(req("http://x", { headers: { "x-user-id": "s1" } }), params)).status).toBe(403);
        expect((await send(req("http://x"), params)).status).toBe(401);
    });

    it("l'aperçu n'envoie rien ; l'envoi ne rappelle les étudiants que sur demande", async () => {
        const res = await preview(req("http://x", { headers: { "x-user-id": "prof" } }), params);
        expect((await res.json()).data.risks).toHaveLength(1);
        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();

        const sent = await send(req("http://x", { headers: { "x-user-id": "prof" }, body: {} }), params);
        expect((await sent.json()).data.sent).toEqual({ teacher: 1, students: 0 });
        const withReminder = await send(req("http://x", { headers: { "x-user-id": "prof" }, body: { remindStudents: true } }), params);
        expect((await withReminder.json()).data.sent).toEqual({ teacher: 1, students: 1 });
    });
});
