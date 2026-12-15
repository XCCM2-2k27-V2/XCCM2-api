import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma, mockHf } = vi.hoisted(() => ({
    mockPrisma: {
        classroom: { findUnique: vi.fn() },
        enrollment: { findUnique: vi.fn(), findMany: vi.fn() },
        classroomProject: { findMany: vi.fn() },
        exercise: { findUnique: vi.fn(), findMany: vi.fn() },
        project: { findUnique: vi.fn() },
        submission: { count: vi.fn(), create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
        notification: { create: vi.fn() },
    },
    mockHf: { textGeneration: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@huggingface/inference", () => ({ HfInference: vi.fn(function () { return mockHf; }) }));

import { GET, POST, PATCH } from "@/app/api/submissions/route";

const CLASS = "aaaaaaaaaaaaaaaaaaaaaaaa";
const STUDENT = "bbbbbbbbbbbbbbbbbbbbbbbb";
const TEACHER = "cccccccccccccccccccccccc";
const EX = "dddddddddddddddddddddddd";
const SUB = "eeeeeeeeeeeeeeeeeeeeeeee";

const req = (method: string, url: string, user: string | null, body?: unknown) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (user) headers["x-user-id"] = user;
    return new NextRequest(`http://localhost${url}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
};
const json = async (res: Response) => (await res.json()) as any;

const qroa = { id: EX, type: "QROA", title: "Expliquez la photosynthèse", parameters: { expectedAnswer: "lumière, CO2, glucose" }, settings: { points: 10 } };
const qro = { id: EX, type: "QRO", title: "Capitale du Cameroun ?", parameters: { expectedAnswer: "Yaoundé" }, settings: { points: 10 } };
// Arbre minimal : la classe a un projet, l'exercice EX en fait partie
const classProjects = [{ project: { pr_id: "p", parts: [] } }];

beforeEach(() => {
    vi.clearAllMocks();
    process.env.HUGGINGFACE_API_KEY = "test";
    mockPrisma.classroom.findUnique.mockResolvedValue({ id: CLASS, teacher_id: TEACHER, pass_threshold: 60 });
    mockPrisma.enrollment.findUnique.mockResolvedValue({ id: "enr" });
    mockPrisma.enrollment.findMany.mockResolvedValue([{ student_id: STUDENT }]);
    mockPrisma.classroomProject.findMany.mockResolvedValue(classProjects);
    mockPrisma.exercise.findMany.mockResolvedValue([{ id: EX }]);
    mockPrisma.submission.count.mockResolvedValue(0);
    mockPrisma.submission.create.mockImplementation(async ({ data }: any) => ({ id: SUB, submitted_at: new Date(), grade_history: [], ...data }));
    mockPrisma.submission.update.mockImplementation(async ({ data }: any) => ({ id: SUB, student_id: STUDENT, ...data }));
    mockPrisma.notification.create.mockResolvedValue({});
    mockHf.textGeneration.mockResolvedValue({ generated_text: '{"score": 7, "feedback": "Bonne explication, il manque le glucose."}' });
});

describe("POST : proposition de note par l'IA en classe", () => {
    it("QROA en classe : note proposée, en attente de validation, cachée à l'étudiant", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qroa);
        const res = await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, classroom_id: CLASS, answers: { text: "La plante utilise la lumière" } }));
        const body = await json(res);

        expect(res.status).toBe(201);
        expect(mockPrisma.submission.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            score: null, status: "PENDING_REVIEW", classroom_id: CLASS, ai_score: 7, ai_feedback: "Bonne explication, il manque le glucose.",
        }) });
        expect(body.data.result).toMatchObject({ status: "PENDING_REVIEW", pendingReview: true, percent: null, passed: null });
        expect(body.data.submission.ai_score).toBeUndefined();
        expect(body.data.submission.ai_feedback).toBeUndefined();
        expect(mockPrisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ user_id: TEACHER, type: "SUBMISSION_TO_REVIEW" }) });
    });

    it("QROA créée dans l'éditeur : les critères (evaluationPrompt) et la question sont transmis à l'IA", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue({
            ...qroa, parameters: { question: "Que produit la photosynthèse ?", evaluationPrompt: "Glucose et oxygène", maxScore: 10 },
        });
        await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, classroom_id: CLASS, answers: { text: "Du sucre" } }));
        const prompt = mockHf.textGeneration.mock.calls[0][0].inputs as string;
        expect(prompt).toContain("Que produit la photosynthèse ?");
        expect(prompt).toContain("Glucose et oxygène");
    });

    it("QRO exacte : notée tout de suite, sans IA", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qro);
        const res = await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, classroom_id: CLASS, answers: { text: " yaoundé " } }));
        const body = await json(res);
        expect(body.data.result).toMatchObject({ score: 10, status: "AUTO_GRADED", percent: 100, passed: true, passThreshold: 60 });
        expect(mockHf.textGeneration).not.toHaveBeenCalled();
    });

    it("QRO non exacte en classe : en attente, même si l'IA est indisponible", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qro);
        mockHf.textGeneration.mockRejectedValue(new Error("hors ligne"));
        await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, classroom_id: CLASS, answers: { text: "Yaounde, la capitale" } }));
        expect(mockPrisma.submission.create).toHaveBeenCalledWith({ data: expect.objectContaining({ score: null, status: "PENDING_REVIEW", ai_score: null }) });
    });

    it("hors classe (lecteur public) : la note de l'IA s'applique directement", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qro);
        const body = await json(await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, answers: { text: "Yaounde, la capitale" } })));
        expect(body.data.result).toMatchObject({ score: 7, status: "AUTO_GRADED", percent: 70, passed: true });
        expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    });

    it("refuse une classe à laquelle l'étudiant n'est pas inscrit, ou un exercice hors de ses cours", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qroa);
        mockPrisma.enrollment.findUnique.mockResolvedValueOnce(null);
        expect((await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, classroom_id: CLASS, answers: { text: "x" } }))).status).toBe(403);
        mockPrisma.exercise.findMany.mockResolvedValueOnce([]);
        expect((await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, classroom_id: CLASS, answers: { text: "x" } }))).status).toBe(404);
        expect(mockPrisma.submission.create).not.toHaveBeenCalled();
    });
});

describe("GET : percent et passed sur chaque soumission", () => {
    it("historique de l'étudiant avec le seuil de la classe", async () => {
        mockPrisma.submission.findMany.mockResolvedValue([
            { id: "s1", student_id: STUDENT, exercise_id: EX, score: 5, status: "AUTO_GRADED", submitted_at: new Date(), ai_score: 5, grade_history: [], exercise: { settings: { points: 10 } } },
            { id: "s2", student_id: STUDENT, exercise_id: EX, score: null, status: null, submitted_at: new Date(), grade_history: [], exercise: { settings: { points: 10 } } },
        ]);
        const body = await json(await GET(req("GET", `/api/submissions?exercise_id=${EX}&classroom_id=${CLASS}`, STUDENT)));
        expect(body.data.submissions[0]).toMatchObject({ percent: 50, passed: false, passThreshold: 60, status: "AUTO_GRADED", revised: false });
        expect(body.data.submissions[0].ai_score).toBeUndefined();
        expect(body.data.submissions[1]).toMatchObject({ percent: null, passed: null, status: "PENDING_REVIEW" });
    });

    it("avec project_id : progression du parcours", async () => {
        mockPrisma.project.findUnique.mockResolvedValue({ pr_id: "p", parts: [] });
        mockPrisma.exercise.findMany.mockResolvedValue([{ id: EX, title: "Q", type: "QCU", settings: { isBlocking: true }, notion_id: "n1" }]);
        mockPrisma.submission.findMany.mockResolvedValue([
            { id: "s1", student_id: STUDENT, exercise_id: EX, score: 10, submitted_at: new Date(), grade_history: [], exercise: { settings: { isBlocking: true } } },
        ]);
        const body = await json(await GET(req("GET", "/api/submissions?project_id=p", STUDENT)));
        expect(body.data.progress.exercises[0]).toMatchObject({ exercise_id: EX, isCheckpoint: true, checkpointCleared: true });
    });

    it("file de correction réservée à l'enseignant de la classe", async () => {
        expect((await GET(req("GET", `/api/submissions?review=pending&classroom_id=${CLASS}`, STUDENT))).status).toBe(403);
        expect((await GET(req("GET", "/api/submissions?review=pending", TEACHER))).status).toBe(400);

        mockPrisma.submission.findMany.mockResolvedValue([
            { id: SUB, score: null, status: "PENDING_REVIEW", ai_score: 7, exercise: { settings: { points: 10 } }, student: { user_id: STUDENT } },
        ]);
        const body = await json(await GET(req("GET", `/api/submissions?review=pending&classroom_id=${CLASS}`, TEACHER)));
        expect(body.data.submissions[0]).toMatchObject({ ai_score: 7, status: "PENDING_REVIEW" });
        expect(mockPrisma.submission.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ score: null, student_id: { in: [STUDENT] }, exercise_id: { in: [EX] } }),
        }));
    });
});

describe("PATCH : validation et révision par l'enseignant", () => {
    const pending = { id: SUB, student_id: STUDENT, exercise_id: EX, classroom_id: CLASS, score: null, feedback: "📝 …", status: "PENDING_REVIEW", ai_score: 7, ai_feedback: "Bien.", exercise: { id: EX, title: "Q", type: "QROA", settings: { points: 10 } } };
    const patch = (body: unknown, user = TEACHER) => PATCH(req("PATCH", "/api/submissions", user, body));

    it("valide la proposition de l'IA", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue(pending);
        const res = await patch({ submission_id: SUB, accept_ai: true });
        const body = await json(res);
        expect(res.status).toBe(200);
        expect(body.data).toMatchObject({ revision: false, submission: { score: 7, status: "GRADED", percent: 70, passed: true } });
        expect(mockPrisma.submission.update).toHaveBeenCalledWith({ where: { id: SUB }, data: expect.objectContaining({
            score: 7, status: "GRADED", reviewed_by: TEACHER,
            grade_history: { push: expect.objectContaining({ score: null, status: "PENDING_REVIEW", changed_by: TEACHER }) },
        }) });
        expect(mockPrisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ user_id: STUDENT, type: "SUBMISSION_GRADED" }) });
    });

    it("révise une note déjà validée et garde l'ancienne", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue({ ...pending, score: 7, status: "GRADED", feedback: "Bien." });
        const body = await json(await patch({ submission_id: SUB, score: 5, reason: "Hors sujet partiel" }));
        expect(body.data.revision).toBe(true);
        expect(mockPrisma.submission.update).toHaveBeenCalledWith({ where: { id: SUB }, data: expect.objectContaining({
            score: 5, feedback: "Bien.",
            grade_history: { push: expect.objectContaining({ score: 7, status: "GRADED", reason: "Hors sujet partiel" }) },
        }) });
        expect(mockPrisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: "GRADE_REVISED" }) });
    });

    it("refuse une note hors barème, sans note, ou sans proposition à valider", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue({ ...pending, ai_score: null });
        expect((await patch({ submission_id: SUB, score: 11 })).status).toBe(400);
        expect((await patch({ submission_id: SUB, score: -1 })).status).toBe(400);
        expect((await patch({ submission_id: SUB })).status).toBe(400);
        expect((await patch({ submission_id: SUB, accept_ai: true })).status).toBe(400);
        expect(mockPrisma.submission.update).not.toHaveBeenCalled();
    });

    it("réservé à l'enseignant de la classe de la soumission", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue(pending);
        expect((await patch({ submission_id: SUB, score: 5 }, STUDENT)).status).toBe(403);
        expect((await patch({ submission_id: SUB, score: 5, classroom_id: "ffffffffffffffffffffffff" })).status).toBe(404);
        expect(mockPrisma.submission.update).not.toHaveBeenCalled();
    });

    it("une ancienne soumission sans classe se rattache à la classe indiquée si elle en fait partie", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue({ ...pending, classroom_id: null, status: null });
        expect((await patch({ submission_id: SUB, score: 5 })).status).toBe(400);
        expect((await patch({ submission_id: SUB, score: 5, classroom_id: CLASS })).status).toBe(200);
        mockPrisma.enrollment.findUnique.mockResolvedValueOnce(null);
        expect((await patch({ submission_id: SUB, score: 5, classroom_id: CLASS })).status).toBe(404);
    });
});
