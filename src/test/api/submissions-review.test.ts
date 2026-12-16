import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma, mockGenerateText, mockLimit } = vi.hoisted(() => ({
    mockLimit: vi.fn(),
    mockPrisma: {
        classroom: { findUnique: vi.fn() },
        enrollment: { findUnique: vi.fn(), findMany: vi.fn() },
        classroomProject: { findMany: vi.fn(), findFirst: vi.fn() },
        exercise: { findUnique: vi.fn(), findMany: vi.fn() },
        project: { findUnique: vi.fn() },
        submission: { count: vi.fn(), create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
        submissionReview: { create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
        notification: { create: vi.fn() },
        // Transactions : fonction (interactive) ou liste d'opérations (lot)
        $transaction: vi.fn(),
    },
    mockGenerateText: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("ai", async (importOriginal) => ({ ...(await importOriginal<typeof import("ai")>()), generateText: mockGenerateText }));
vi.mock("@/lib/rateLimit", () => ({ enforceAiRateLimit: mockLimit }));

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
    mockPrisma.$transaction.mockImplementation(async (arg: any) => (typeof arg === "function" ? arg(mockPrisma) : Promise.all(arg)));
    process.env.MISTRAL_API_KEY = "test";
    mockLimit.mockResolvedValue(null);
    mockPrisma.classroom.findUnique.mockResolvedValue({ id: CLASS, teacher_id: TEACHER, pass_threshold: 60 });
    mockPrisma.enrollment.findUnique.mockResolvedValue({ id: "enr" });
    mockPrisma.enrollment.findMany.mockResolvedValue([{ student_id: STUDENT }]);
    mockPrisma.classroomProject.findMany.mockResolvedValue(classProjects);
    mockPrisma.exercise.findMany.mockResolvedValue([{ id: EX }]);
    mockPrisma.submission.count.mockResolvedValue(0);
    mockPrisma.submission.create.mockImplementation(async ({ data }: any) => ({ id: SUB, submitted_at: new Date(), ...data }));
    mockPrisma.submission.update.mockImplementation(async ({ data }: any) => ({ id: SUB, student_id: STUDENT, ...data }));
    mockPrisma.submissionReview.create.mockResolvedValue({});
    mockPrisma.submissionReview.findMany.mockResolvedValue([]);
    mockPrisma.submissionReview.findUnique.mockResolvedValue(null);
    // upsert : renvoie la correction avec l'historique complété
    mockPrisma.submissionReview.upsert.mockImplementation(async ({ create, update }: any) => {
        const existing = await mockPrisma.submissionReview.findUnique();
        return existing
            ? { ...existing, ...update, grade_history: [...(existing.grade_history ?? []), update.grade_history.push] }
            : create;
    });
    mockPrisma.notification.create.mockResolvedValue({});
    mockGenerateText.mockResolvedValue({ text: '{"score": 7, "feedback": "Bonne explication, il manque le glucose."}' });
});

describe("POST : proposition de note par l'IA en classe", () => {
    it("QROA en classe : note proposée, en attente de validation, cachée à l'étudiant", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qroa);
        const res = await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, classroom_id: CLASS, answers: { text: "La plante utilise la lumière" } }));
        const body = await json(res);

        expect(res.status).toBe(201);
        expect(mockPrisma.submission.create).toHaveBeenCalledWith({ data: expect.objectContaining({ score: null, status: "PENDING_REVIEW" }) });
        // Submission ne porte que son statut : la classe et la proposition de l'IA vont dans SubmissionReview
        expect(Object.keys(mockPrisma.submission.create.mock.calls[0][0].data).sort()).toEqual(["answers", "exercise_id", "feedback", "score", "status", "student_id"]);
        expect(mockPrisma.submissionReview.create).toHaveBeenCalledWith({ data: {
            submission_id: SUB, classroom_id: CLASS, ai_score: 7, ai_feedback: "Bonne explication, il manque le glucose.", grade_history: [],
        } });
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
        const prompt = mockGenerateText.mock.calls[0][0].prompt as string;
        expect(prompt).toContain("Que produit la photosynthèse ?");
        expect(prompt).toContain("Glucose et oxygène");
    });

    it("QRO exacte : notée tout de suite, sans IA", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qro);
        const res = await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, classroom_id: CLASS, answers: { text: " yaoundé " } }));
        const body = await json(res);
        expect(body.data.result).toMatchObject({ score: 10, status: "AUTO_GRADED", percent: 100, passed: true, passThreshold: 60 });
        expect(mockGenerateText).not.toHaveBeenCalled();
    });

    it("QRO non exacte en classe : en attente, même si l'IA est indisponible", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qro);
        mockGenerateText.mockRejectedValue(new Error("hors ligne"));
        await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, classroom_id: CLASS, answers: { text: "Yaounde, la capitale" } }));
        expect(mockPrisma.submission.create).toHaveBeenCalledWith({ data: expect.objectContaining({ score: null, status: "PENDING_REVIEW" }) });
        expect(mockPrisma.submissionReview.create).toHaveBeenCalledWith({ data: expect.objectContaining({ ai_score: null }) });
    });

    it("hors classe (lecteur public) : la note de l'IA s'applique directement", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qro);
        const body = await json(await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, answers: { text: "Yaounde, la capitale" } })));
        expect(body.data.result).toMatchObject({ score: 7, status: "AUTO_GRADED", percent: 70, passed: true });
        expect(mockPrisma.notification.create).not.toHaveBeenCalled();
        expect(mockPrisma.submissionReview.create).not.toHaveBeenCalled();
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
    it("historique de l'étudiant avec le seuil de la classe, sans la proposition de l'IA", async () => {
        mockPrisma.submission.findMany.mockResolvedValue([
            { id: "s1", student_id: STUDENT, exercise_id: EX, score: 5, status: "GRADED", submitted_at: new Date(), exercise: { settings: { points: 10 } } },
            { id: "s2", student_id: STUDENT, exercise_id: EX, score: null, status: null, submitted_at: new Date(), exercise: { settings: { points: 10 } } },
        ]);
        // s1 : copie validée puis révisée (une note déjà donnée a été remplacée)
        mockPrisma.submissionReview.findMany.mockResolvedValue([
            { submission_id: "s1", classroom_id: CLASS, ai_score: 7, ai_feedback: "x", reviewed_by: TEACHER, reviewed_at: new Date(),
              grade_history: [{ score: null, status: "PENDING_REVIEW" }, { score: 7, status: "GRADED" }] },
        ]);
        const body = await json(await GET(req("GET", `/api/submissions?exercise_id=${EX}&classroom_id=${CLASS}`, STUDENT)));
        expect(body.data.submissions[0]).toMatchObject({ percent: 50, passed: false, passThreshold: 60, status: "GRADED", revised: true });
        expect(body.data.submissions[0].ai_score).toBeUndefined();
        expect(body.data.submissions[1]).toMatchObject({ percent: null, passed: null, status: "PENDING_REVIEW", revised: false });
    });

    it("avec project_id : progression du parcours", async () => {
        mockPrisma.project.findUnique.mockResolvedValue({ pr_id: "p", parts: [] });
        mockPrisma.exercise.findMany.mockResolvedValue([{ id: EX, title: "Q", type: "QCU", settings: { isBlocking: true }, notion_id: "n1" }]);
        mockPrisma.submission.findMany.mockResolvedValue([
            { id: "s1", student_id: STUDENT, exercise_id: EX, score: 10, submitted_at: new Date(), exercise: { settings: { isBlocking: true } } },
        ]);
        const body = await json(await GET(req("GET", "/api/submissions?project_id=p", STUDENT)));
        expect(body.data.progress.exercises[0]).toMatchObject({ exercise_id: EX, isCheckpoint: true, checkpointCleared: true });
    });

    it("file de correction réservée à l'enseignant de la classe, avec la proposition de l'IA", async () => {
        expect((await GET(req("GET", `/api/submissions?review=pending&classroom_id=${CLASS}`, STUDENT))).status).toBe(403);
        expect((await GET(req("GET", "/api/submissions?review=pending", TEACHER))).status).toBe(400);

        mockPrisma.submission.findMany.mockResolvedValue([
            { id: SUB, score: null, status: "PENDING_REVIEW", exercise: { settings: { points: 10 } }, student: { user_id: STUDENT } },
            { id: "autre", score: null, status: "PENDING_REVIEW", exercise: { settings: { points: 10 } }, student: { user_id: STUDENT } },
        ]);
        mockPrisma.submissionReview.findMany.mockResolvedValue([
            { submission_id: SUB, classroom_id: CLASS, ai_score: 7, ai_feedback: "Bien.", reviewed_by: null, reviewed_at: null, grade_history: [] },
            // tentative corrigée dans une autre classe : pas pour cet enseignant
            { submission_id: "autre", classroom_id: "ffffffffffffffffffffffff", ai_score: 3, ai_feedback: null, reviewed_by: null, reviewed_at: null, grade_history: [] },
        ]);
        const body = await json(await GET(req("GET", `/api/submissions?review=pending&classroom_id=${CLASS}`, TEACHER)));
        expect(body.data.submissions).toHaveLength(1);
        expect(body.data.submissions[0]).toMatchObject({ id: SUB, ai_score: 7, ai_feedback: "Bien.", classroom_id: CLASS, status: "PENDING_REVIEW" });
        expect(mockPrisma.submission.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ score: null, student_id: { in: [STUDENT] }, exercise_id: { in: [EX] } }),
        }));
    });
});

describe("PATCH : validation et révision par l'enseignant", () => {
    const pending = { id: SUB, student_id: STUDENT, exercise_id: EX, score: null, feedback: "📝 …", status: "PENDING_REVIEW", exercise: { id: EX, title: "Q", type: "QROA", settings: { points: 10 } } };
    const review = { id: "r1", submission_id: SUB, classroom_id: CLASS, ai_score: 7, ai_feedback: "Bien.", reviewed_by: null, reviewed_at: null, grade_history: [] as unknown[] };
    const patch = (body: unknown, user = TEACHER) => PATCH(req("PATCH", "/api/submissions", user, body));

    it("valide la proposition de l'IA : note dans Submission, historique dans SubmissionReview", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue(pending);
        mockPrisma.submissionReview.findUnique.mockResolvedValue(review);
        const res = await patch({ submission_id: SUB, accept_ai: true });
        const body = await json(res);
        expect(res.status).toBe(200);
        expect(body.data).toMatchObject({ revision: false, submission: { score: 7, status: "GRADED", percent: 70, passed: true, classroom_id: CLASS } });
        expect(mockPrisma.submission.update).toHaveBeenCalledWith({ where: { id: SUB }, data: {
            score: 7, feedback: "🤖 Note proposée par l'IA et validée par l'enseignant. Bien.", status: "GRADED",
        } });
        expect(mockPrisma.submissionReview.upsert).toHaveBeenCalledWith(expect.objectContaining({
            where: { submission_id: SUB },
            update: expect.objectContaining({ reviewed_by: TEACHER, grade_history: { push: expect.objectContaining({ score: null, status: "PENDING_REVIEW", changed_by: TEACHER }) } }),
        }));
        expect(mockPrisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ user_id: STUDENT, type: "SUBMISSION_GRADED" }) });
    });

    it("révise une note déjà validée et garde l'ancienne", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue({ ...pending, score: 7, status: "GRADED", feedback: "Bien." });
        mockPrisma.submissionReview.findUnique.mockResolvedValue({ ...review, grade_history: [{ score: null, status: "PENDING_REVIEW" }] });
        const body = await json(await patch({ submission_id: SUB, score: 5, reason: "Hors sujet partiel" }));
        expect(body.data.revision).toBe(true);
        expect(body.data.submission.grade_history).toHaveLength(2);
        expect(mockPrisma.submission.update).toHaveBeenCalledWith({ where: { id: SUB }, data: { score: 5, feedback: "Bien.", status: "GRADED" } });
        expect(mockPrisma.submissionReview.upsert).toHaveBeenCalledWith(expect.objectContaining({
            update: expect.objectContaining({ grade_history: { push: expect.objectContaining({ score: 7, status: "GRADED", reason: "Hors sujet partiel" }) } }),
        }));
        expect(mockPrisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: "GRADE_REVISED" }) });
    });

    it("refuse une note hors barème, sans note, ou sans proposition à valider", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue(pending);
        mockPrisma.submissionReview.findUnique.mockResolvedValue({ ...review, ai_score: null });
        expect((await patch({ submission_id: SUB, score: 11 })).status).toBe(400);
        expect((await patch({ submission_id: SUB, score: -1 })).status).toBe(400);
        expect((await patch({ submission_id: SUB })).status).toBe(400);
        expect((await patch({ submission_id: SUB, accept_ai: true })).status).toBe(400);
        expect(mockPrisma.submission.update).not.toHaveBeenCalled();
        expect(mockPrisma.submissionReview.upsert).not.toHaveBeenCalled();
    });

    it("réservé à l'enseignant de la classe de la soumission", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue(pending);
        mockPrisma.submissionReview.findUnique.mockResolvedValue(review);
        expect((await patch({ submission_id: SUB, score: 5 }, STUDENT)).status).toBe(403);
        expect((await patch({ submission_id: SUB, score: 5, classroom_id: "ffffffffffffffffffffffff" })).status).toBe(404);
        expect(mockPrisma.submission.update).not.toHaveBeenCalled();
    });

    it("une soumission sans correction se rattache à la classe indiquée si elle en fait partie", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue({ ...pending, status: null });
        mockPrisma.submissionReview.findUnique.mockResolvedValue(null);
        expect((await patch({ submission_id: SUB, score: 5 })).status).toBe(400);
        const ok = await patch({ submission_id: SUB, score: 5, classroom_id: CLASS });
        expect(ok.status).toBe(200);
        expect(mockPrisma.submissionReview.upsert).toHaveBeenCalledWith(expect.objectContaining({
            create: expect.objectContaining({ submission_id: SUB, classroom_id: CLASS }),
        }));
        mockPrisma.enrollment.findUnique.mockResolvedValueOnce(null);
        expect((await patch({ submission_id: SUB, score: 5, classroom_id: CLASS })).status).toBe(404);
    });
});

describe("POST : limite de débit de la correction par l'IA", () => {
    const limited = () => new Response(JSON.stringify({ success: false, message: "Trop de demandes" }), { status: 429 });

    it("QROA : refusée (429) sans appeler le modèle ni enregistrer quand la limite est atteinte", async () => {
        mockLimit.mockResolvedValue(limited());
        mockPrisma.exercise.findUnique.mockResolvedValue(qroa);
        const res = await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, answers: { text: "réponse" } }));

        expect(res.status).toBe(429);
        expect(mockLimit).toHaveBeenCalledWith(STUDENT, "grading");
        expect(mockGenerateText).not.toHaveBeenCalled();
        expect(mockPrisma.submission.create).not.toHaveBeenCalled();
    });

    it("CODE : refusée (429) sans appeler le modèle", async () => {
        mockLimit.mockResolvedValue(limited());
        mockPrisma.exercise.findUnique.mockResolvedValue({ id: EX, type: "CODE", title: "Somme", parameters: { language: "python" }, settings: { points: 10 } });
        const res = await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, answers: { code: "print(1)" } }));

        expect(res.status).toBe(429);
        expect(mockGenerateText).not.toHaveBeenCalled();
    });

    it("QRO exacte : aucun appel au modèle, donc aucune limite comptée", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qro);
        const res = await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, answers: { text: "Yaoundé" } }));

        expect(res.status).toBe(201);
        expect(mockLimit).not.toHaveBeenCalled();
    });

    it("sans clé d'IA configurée : pas de limite, la QROA reste soumise", async () => {
        delete process.env.MISTRAL_API_KEY;
        mockLimit.mockResolvedValue(limited());
        mockPrisma.exercise.findUnique.mockResolvedValue(qroa);
        const res = await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, answers: { text: "réponse" } }));

        expect(res.status).toBe(201);
        expect(mockLimit).not.toHaveBeenCalled();
    });
});


describe("Correctifs de la revue (P6)", () => {
    const enrolledIn = (classroom: unknown) => mockPrisma.enrollment.findMany.mockResolvedValue([{ classroom }]);
    const pending = { id: SUB, student_id: STUDENT, exercise_id: EX, score: null, feedback: "📝 …", status: "PENDING_REVIEW", exercise: { id: EX, title: "Q", type: "QROA", settings: { points: 10 } } };
    const review = { id: "r1", submission_id: SUB, classroom_id: CLASS, ai_score: 7, ai_feedback: "Bien.", reviewed_by: null, reviewed_at: null, grade_history: [] as unknown[] };
    const patch = (body: unknown) => PATCH(req("PATCH", "/api/submissions", TEACHER, body));

    it("sans classroom_id, la classe est déduite : la QROA d'un élève inscrit attend l'enseignant", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qroa);
        enrolledIn({ id: CLASS, teacher_id: TEACHER, pass_threshold: 60 });
        const body = await json(await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, answers: { text: "La lumière" } })));
        expect(body.data.result).toMatchObject({ status: "PENDING_REVIEW", score: null, passThreshold: 60 });
        expect(mockPrisma.submissionReview.create).toHaveBeenCalledWith({ data: expect.objectContaining({ classroom_id: CLASS, ai_score: 7 }) });
        expect(mockPrisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ user_id: TEACHER, type: "SUBMISSION_TO_REVIEW" }) });
    });

    it("sans classroom_id et sans classe contenant l'exercice : la note de l'IA s'applique", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qroa);
        enrolledIn({ id: CLASS, teacher_id: TEACHER, pass_threshold: 60 });
        mockPrisma.exercise.findMany.mockResolvedValue([]); // aucun cours de la classe ne contient l'exercice
        const body = await json(await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, answers: { text: "La lumière" } })));
        expect(body.data.result).toMatchObject({ status: "AUTO_GRADED", score: 7 });
        expect(mockPrisma.submissionReview.create).not.toHaveBeenCalled();
    });

    it("la soumission et sa correction en attente sont écrites dans une transaction", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qroa);
        await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, classroom_id: CLASS, answers: { text: "x" } }));
        expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
        expect(typeof mockPrisma.$transaction.mock.calls[0][0]).toBe("function");
    });

    it("la note et son historique sont écrits dans une même transaction", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue(pending);
        mockPrisma.submissionReview.findUnique.mockResolvedValue(review);
        await patch({ submission_id: SUB, accept_ai: true });
        expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
        expect(mockPrisma.$transaction.mock.calls[0][0]).toHaveLength(2);
    });

    it("accept_ai et une note à la fois : refusé (la note de l'enseignant passerait pour celle de l'IA)", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue(pending);
        mockPrisma.submissionReview.findUnique.mockResolvedValue(review);
        const res = await patch({ submission_id: SUB, accept_ai: true, score: 3 });
        expect(res.status).toBe(400);
        expect(mockPrisma.submission.update).not.toHaveBeenCalled();
    });

    it("une révision sans commentaire retire l'ancien commentaire « validé » de l'IA", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue({ ...pending, score: 7, status: "GRADED", feedback: "🤖 Note proposée par l'IA et validée par l'enseignant. Bien." });
        mockPrisma.submissionReview.findUnique.mockResolvedValue({ ...review, grade_history: [{ score: null, status: "PENDING_REVIEW" }] });
        await patch({ submission_id: SUB, score: 4 });
        expect(mockPrisma.submission.update).toHaveBeenCalledWith({ where: { id: SUB }, data: { score: 4, feedback: null, status: "GRADED" } });
    });

    it("une révision sans commentaire garde le commentaire écrit par l'enseignant", async () => {
        mockPrisma.submission.findUnique.mockResolvedValue({ ...pending, score: 6, status: "GRADED", feedback: "Revois la chlorophylle." });
        mockPrisma.submissionReview.findUnique.mockResolvedValue({ ...review, grade_history: [{ score: null, status: "PENDING_REVIEW" }] });
        await patch({ submission_id: SUB, score: 8 });
        expect(mockPrisma.submission.update).toHaveBeenCalledWith({ where: { id: SUB }, data: { score: 8, feedback: "Revois la chlorophylle.", status: "GRADED" } });
    });

    it("le lien de notification de l'enseignant mène à la page des copies à corriger", async () => {
        mockPrisma.exercise.findUnique.mockResolvedValue(qroa);
        await POST(req("POST", "/api/submissions", STUDENT, { exercise_id: EX, classroom_id: CLASS, answers: { text: "x" } }));
        expect(mockPrisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ link: `/classrooms/${CLASS}/submissions` }) });
    });
});


describe("Cohérence des deux lecteurs (P6)", () => {
    it("lecteur public d'une élève inscrite : le seuil de sa classe s'applique, comme en classe", async () => {
        mockPrisma.enrollment.findMany.mockResolvedValue([{ classroom: { id: CLASS, teacher_id: TEACHER, pass_threshold: 60 } }]);
        mockPrisma.classroomProject.findFirst.mockResolvedValue({ id: "lien" });
        mockPrisma.project.findUnique.mockResolvedValue({ pr_id: "p", parts: [] });
        mockPrisma.exercise.findMany.mockResolvedValue([{ id: EX, title: "Q", type: "QCU", settings: { points: 10 }, notion_id: "n1" }]);
        mockPrisma.submission.findMany.mockResolvedValue([
            { id: "s1", student_id: STUDENT, exercise_id: EX, score: 5, status: "AUTO_GRADED", submitted_at: new Date(), exercise: { settings: { points: 10 } } },
        ]);
        const body = await json(await GET(req("GET", "/api/submissions?project_id=p", STUDENT)));
        // 50 % : réussi avec le seuil par défaut, mais pas avec celui de la classe (60 %)
        expect(body.data.submissions[0]).toMatchObject({ percent: 50, passThreshold: 60, passed: false });
        expect(body.data.progress.exercises[0]).toMatchObject({ passed: false });
    });

    it("lecteur public sans classe contenant le cours : seuil par défaut", async () => {
        mockPrisma.enrollment.findMany.mockResolvedValue([{ classroom: { id: CLASS, teacher_id: TEACHER, pass_threshold: 60 } }]);
        mockPrisma.classroomProject.findFirst.mockResolvedValue(null);
        mockPrisma.project.findUnique.mockResolvedValue({ pr_id: "p", parts: [] });
        mockPrisma.exercise.findMany.mockResolvedValue([{ id: EX, title: "Q", type: "QCU", settings: { points: 10 }, notion_id: "n1" }]);
        mockPrisma.submission.findMany.mockResolvedValue([
            { id: "s1", student_id: STUDENT, exercise_id: EX, score: 5, status: "AUTO_GRADED", submitted_at: new Date(), exercise: { settings: { points: 10 } } },
        ]);
        const body = await json(await GET(req("GET", "/api/submissions?project_id=p", STUDENT)));
        expect(body.data.submissions[0]).toMatchObject({ percent: 50, passThreshold: 50, passed: true });
    });
});
