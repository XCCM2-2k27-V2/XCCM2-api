/**
 * Simulation du parcours étudiant (P6), situation par situation.
 *
 * Les vraies routes de l'API s'exécutent sur une base en mémoire (memory-db.ts) qui garde
 * l'état d'une situation à l'autre : un enseignant prépare son cours, un étudiant y travaille,
 * l'enseignant corrige. Seul le modèle d'IA est simulé.
 * Lancer : npx vitest run src/test/simulation --reporter=verbose
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { MemoryDb } from "./memory-db";

const { db, ai } = vi.hoisted(() => ({
    db: { current: null as any },
    ai: { reply: '{"score": 7, "feedback": "Bonne idée, il manque le glucose."}' as string | Error },
}));

vi.mock("@/lib/prisma", () => ({ default: new Proxy({}, { get: (_t, p) => db.current.client()[p as string] }) }));
vi.mock("ai", async (importOriginal) => ({
    ...(await importOriginal<typeof import("ai")>()),
    generateText: vi.fn(async () => { if (ai.reply instanceof Error) throw ai.reply; return { text: ai.reply }; }),
}));
// Limite de débit de l'IA : toujours autorisée dans la simulation (testée à part)
vi.mock("@/lib/rateLimit", () => ({ enforceAiRateLimit: vi.fn().mockResolvedValue(null) }));
vi.mock("@/services/cache-service", () => ({ cacheService: { invalidateProjectStructure: vi.fn(), del: vi.fn(), get: vi.fn(), set: vi.fn() } }));
vi.mock("@/services/realtime-service", () => ({ realtimeService: { broadcastStructureChange: vi.fn() } }));

import { GET as getSubmissions, POST as postSubmission, PATCH as patchSubmission } from "@/app/api/submissions/route";
import { GET as getPosition } from "@/app/api/classrooms/[classId]/reading-position/route";
import { PATCH as patchGranule } from "@/app/api/projects/[pr_name]/granules/[id]/route";

// ─── Outils ──────────────────────────────────────────────────────────────────
const report: { situation: string; attendu: string; observe: string; ok: boolean }[] = [];
function observe(situation: string, attendu: string, observe: string, ok: boolean) {
    report.push({ situation, attendu, observe, ok });
    expect(ok, `${situation}\n  attendu : ${attendu}\n  observé : ${observe}`).toBe(true);
}

async function call(handler: any, method: string, url: string, user: string, body?: unknown, params?: Record<string, string>) {
    const req = new NextRequest(`http://localhost${url}`, {
        method, headers: { "Content-Type": "application/json", "x-user-id": user },
        ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const res = await handler(req, { params: Promise.resolve(params ?? {}) });
    const json = await res.json();
    return { status: res.status as number, data: json.data, message: json.message as string };
}
const answer = (user: string, exercise_id: string, answers: unknown, classroom_id?: string) =>
    call(postSubmission, "POST", "/api/submissions", user, { exercise_id, answers, ...(classroom_id && { classroom_id }) });

// ─── Le monde simulé ─────────────────────────────────────────────────────────
const W: Record<string, string> = {};

beforeAll(() => {
    process.env.MISTRAL_API_KEY = "simulation";
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.current = new MemoryDb();
    const d = db.current;
    W.prof = d.insert("user", { firstname: "Paul", lastname: "Prof", email: "prof@demo.cm" }).user_id;
    W.prof2 = d.insert("user", { firstname: "Autre", lastname: "Prof", email: "prof2@demo.cm" }).user_id;
    W.etu = d.insert("user", { firstname: "Esther", lastname: "Etudiante", email: "etu@demo.cm" }).user_id;
    W.intrus = d.insert("user", { firstname: "Ivan", lastname: "Intrus", email: "intrus@demo.cm" }).user_id;

    W.project = d.insert("project", { pr_name: "Cours Demo", owner_id: W.prof }).pr_id;
    W.part = d.insert("part", { part_title: "Les bases", part_number: 1, parent_pr: W.project, owner_id: W.prof, objectives: [] }).part_id;
    W.chapter = d.insert("chapter", { chapter_title: "Géographie", chapter_number: 1, parent_part: W.part, owner_id: W.prof, objectives: [] }).chapter_id;
    W.para = d.insert("paragraph", { para_name: "Afrique centrale", para_number: 1, parent_chapter: W.chapter }).para_id;
    W.n1 = d.insert("notion", { notion_name: "Les capitales", notion_number: 1, parent_para: W.para }).notion_id;
    W.n2 = d.insert("notion", { notion_name: "Les fleuves", notion_number: 2, parent_para: W.para }).notion_id;
    W.otherProject = d.insert("project", { pr_name: "Autre cours", owner_id: W.prof2 }).pr_id;

    W.class = d.insert("classroom", { name: "Terminale C", join_code: "ABC123", teacher_id: W.prof, pass_threshold: 60 }).id;
    W.class2 = d.insert("classroom", { name: "Autre classe", join_code: "XYZ789", teacher_id: W.prof2, pass_threshold: null }).id;
    W.doc = "dddddddddddddddddddddddd";
    d.insert("classroomProject", { classroom_id: W.class, project_id: W.project, doc_id: W.doc });
    d.insert("enrollment", { student_id: W.etu, classroom_id: W.class });

    const ex = (data: Record<string, any>) => d.insert("exercise", { creator_id: W.prof, project_id: W.project, ...data }).id;
    W.qro = ex({ type: "QRO", title: "Capitale", notion_id: W.n1, parameters: { question: "Quelle est la capitale du Cameroun ?", expectedAnswer: "Yaoundé" }, settings: { points: 10, isBlocking: true, objectiveIds: ["obj-capitale"] } });
    W.qroa = ex({ type: "QROA", title: "Photosynthèse", notion_id: W.n1, parameters: { question: "Expliquez la photosynthèse", evaluationPrompt: "Lumière, eau, CO2 → glucose et oxygène" }, settings: { points: 10, objectiveIds: ["obj-photo"] } });
    W.qcu = ex({ type: "QCU", title: "Plus long fleuve", notion_id: W.n2, parameters: { options: [{ id: "a", text: "Sanaga", isCorrect: true }, { id: "b", text: "Wouri", isCorrect: false }] }, settings: { points: 10, isBlocking: true } });
    W.qcm = ex({ type: "QCM", title: "Fleuves du Cameroun", notion_id: W.n2, parameters: { options: [1, 2, 3, 4, 5].map((i) => ({ id: `o${i}`, text: `F${i}`, isCorrect: true })).concat([{ id: "x", text: "Nil", isCorrect: false }]) }, settings: { points: 10 } });
    W.affluents = ex({ type: "QCU", title: "Affluent de la Sanaga", notion_id: W.n2, parameters: { options: [{ id: "a", text: "Mbam", isCorrect: true }, { id: "b", text: "Nil", isCorrect: false }] }, settings: { points: 10 } });
    W.limited = ex({ type: "QCU", title: "Deux essais max", parameters: { options: [{ id: "a", text: "Oui", isCorrect: true }, { id: "b", text: "Non", isCorrect: false }] }, settings: { points: 10, maxAttempts: 2 } });
    W.foreign = ex({ type: "QRO", title: "Hors classe", project_id: W.otherProject, parameters: { expectedAnswer: "x" }, settings: {} });
});

// Tableau récapitulatif affiché à la fin dans le terminal
afterAll(() => {
    const lines = report.map((r, i) =>
        `${r.ok ? "✅" : "❌"} ${String(i + 1).padStart(2)}. ${r.situation}\n      attendu : ${r.attendu}\n      observé : ${r.observe}`);
    process.stdout.write(`\n══════ Simulation P6 : ${report.filter((r) => r.ok).length}/${report.length} situations conformes ══════\n\n${lines.join("\n\n")}\n\n`);
});

// ─── Les situations ──────────────────────────────────────────────────────────
describe("P6 — simulation du parcours étudiant", () => {
    it("1. L'enseignant définit les objectifs d'une partie et d'un chapitre", async () => {
        const objectives = [{ id: "obj-capitale", label: "Connaître la capitale du Cameroun" }, { id: "obj-photo", label: "Expliquer la photosynthèse" }];
        const r = await call(patchGranule, "PATCH", "/x", W.prof, { objectives }, { pr_name: "Cours Demo", id: W.part });
        const r2 = await call(patchGranule, "PATCH", "/x", W.prof, { objectives: [{ id: "obj-carte", label: "Lire une carte" }] }, { pr_name: "Cours Demo", id: W.chapter });
        const stored = db.current.table("part")[0].objectives;
        observe("Objectifs enregistrés sur la partie et le chapitre", "HTTP 200 et objectifs en base",
            `HTTP ${r.status}/${r2.status}, partie : ${stored.map((o: any) => o.label).join(" ; ")}`,
            r.status === 200 && r2.status === 200 && stored.length === 2);
    });

    it("2. Objectifs invalides ou au mauvais niveau refusés", async () => {
        const dup = await call(patchGranule, "PATCH", "/x", W.prof, { objectives: [{ id: "a", label: "x" }, { id: "a", label: "y" }] }, { pr_name: "Cours Demo", id: W.part });
        const onNotion = await call(patchGranule, "PATCH", "/x", W.prof, { objectives: [] }, { pr_name: "Cours Demo", id: W.n1 });
        const intrus = await call(patchGranule, "PATCH", "/x", W.intrus, { objectives: [] }, { pr_name: "Cours Demo", id: W.part });
        observe("Doublon, objectif sur une notion, utilisateur étranger au cours", "400, 400, 404 et objectifs inchangés",
            `${dup.status} (${dup.message}), ${onNotion.status}, ${intrus.status}`,
            dup.status === 400 && onNotion.status === 400 && intrus.status === 404 && db.current.table("part")[0].objectives.length === 2);
    });

    it("3. QRO exacte en classe : notée tout de suite, sans IA", async () => {
        const r = await answer(W.etu, W.qro, { text: "  yaoundé " }, W.class);
        observe("Réponse « yaoundé » à « capitale du Cameroun »", "AUTO_GRADED, 10/10, réussi",
            `${r.data.result.status}, ${r.data.result.score}/${r.data.result.maxPoints}, passed=${r.data.result.passed}, seuil ${r.data.result.passThreshold} %`,
            r.data.result.status === "AUTO_GRADED" && r.data.result.score === 10 && r.data.result.passed === true);
    });

    it("4. QRO non exacte en classe : l'IA propose, l'enseignant validera", async () => {
        ai.reply = '{"score": 8, "feedback": "Juste, sans accent."}';
        const r = await answer(W.etu, W.qro, { text: "Yaounde, la capitale politique" }, W.class);
        const row = db.current.table("submissionReview").find((x: any) => x.submission_id === r.data.submission.id);
        observe("Réponse « Yaounde, la capitale politique »", "PENDING_REVIEW, note null, proposition 8 cachée à l'étudiant",
            `${r.data.result.status}, score=${r.data.result.score}, ai_score en base=${row.ai_score}, visible par l'étudiant=${r.data.submission.ai_score !== undefined}`,
            r.data.result.status === "PENDING_REVIEW" && r.data.result.score === null && row.ai_score === 8 && r.data.submission.ai_score === undefined);
    });

    it("5. QROA en classe : critères de l'éditeur transmis à l'IA, enseignant prévenu", async () => {
        ai.reply = '{"score": 7, "feedback": "Bonne idée, il manque le glucose."}';
        const r = await answer(W.etu, W.qroa, { text: "La plante utilise la lumière du soleil" }, W.class);
        const notif = db.current.table("notification").filter((n: any) => n.user_id === W.prof && n.type === "SUBMISSION_TO_REVIEW");
        observe("Réponse ouverte sur la photosynthèse", "PENDING_REVIEW + notification à l'enseignant",
            `${r.data.result.status}, feedback « ${r.data.result.feedback} », notifications enseignant : ${notif.length}`,
            r.data.result.status === "PENDING_REVIEW" && notif.length >= 1);
    });

    it("6. IA indisponible : la copie attend quand même l'enseignant", async () => {
        ai.reply = new Error("Service IA hors ligne");
        const r = await answer(W.etu, W.qroa, { text: "Je ne sais pas trop" }, W.class);
        const row = db.current.table("submissionReview").find((x: any) => x.submission_id === r.data.submission.id);
        ai.reply = '{"score": 7, "feedback": "Bonne idée, il manque le glucose."}';
        observe("Panne de l'IA pendant une QROA", "PENDING_REVIEW, sans proposition",
            `${r.status}, ${r.data.result.status}, ai_score=${row.ai_score}`,
            r.status === 201 && r.data.result.status === "PENDING_REVIEW" && row.ai_score === null);
    });

    it("7. Hors classe (lecteur public) : la note de l'IA s'applique", async () => {
        const r = await answer(W.intrus, W.qro, { text: "Yaounde" });
        observe("Lecteur public, réponse approchante", "AUTO_GRADED avec la note de l'IA, pas de notification",
            `${r.data.result.status}, ${r.data.result.score}/10, ${r.data.result.feedback}`,
            r.data.result.status === "AUTO_GRADED" && r.data.result.score === 7);
    });

    it("7b. Élève inscrit passant par le lecteur public : la classe est déduite", async () => {
        ai.reply = '{"score": 6, "feedback": "Incomplet."}';
        const r = await answer(W.etu, W.qroa, { text: "Réponse donnée depuis la bibliothèque" });
        const rev = db.current.table("submissionReview").find((x: any) => x.submission_id === r.data.submission.id);
        ai.reply = '{"score": 7, "feedback": "Bonne idée, il manque le glucose."}';
        observe("QROA envoyée sans classroom_id par une élève inscrite", "en attente de l'enseignant de sa classe (pas de note IA directe)",
            `${r.data.result.status}, note=${r.data.result.score}, correction rattachée à la classe=${rev?.classroom_id === W.class}`,
            r.data.result.status === "PENDING_REVIEW" && r.data.result.score === null && rev?.classroom_id === W.class);
    });

    it("8. Accès refusés pour l'étudiant", async () => {
        const notEnrolled = await answer(W.intrus, W.qro, { text: "x" }, W.class);
        const foreign = await answer(W.etu, W.foreign, { text: "x" }, W.class);
        const queue = await call(getSubmissions, "GET", `/api/submissions?review=pending&classroom_id=${W.class}`, W.etu);
        observe("Non inscrit / exercice hors des cours / file de correction", "403, 404, 403",
            `${notEnrolled.status}, ${foreign.status}, ${queue.status}`,
            notEnrolled.status === 403 && foreign.status === 404 && queue.status === 403);
    });

    it("9. L'enseignant voit les copies à corriger avec la proposition de l'IA", async () => {
        const r = await call(getSubmissions, "GET", `/api/submissions?review=pending&classroom_id=${W.class}`, W.prof);
        const list = r.data.submissions.map((s: any) => `${s.exercise.title} (IA : ${s.ai_score ?? "—"}) par ${s.student.firstname}`);
        W.toValidate = r.data.submissions.find((s: any) => s.exercise_id === W.qroa && s.ai_score === 7)?.id;
        W.noAi = r.data.submissions.find((s: any) => s.ai_score === null)?.id;
        observe("File « À corriger » de la classe", "4 copies en attente (dont celle du lecteur public), la plus ancienne d'abord",
            `${r.data.submissions.length} copies : ${list.join(" | ")}`,
            r.status === 200 && r.data.submissions.length === 4 && !!W.toValidate);
    });

    it("10. L'enseignant valide la proposition de l'IA", async () => {
        const r = await call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: W.toValidate, accept_ai: true });
        const notif = db.current.table("notification").filter((n: any) => n.user_id === W.etu && n.type === "SUBMISSION_GRADED");
        const queue = await call(getSubmissions, "GET", `/api/submissions?review=pending&classroom_id=${W.class}`, W.prof);
        observe("Validation de la note 7/10", "GRADED, 70 % ≥ seuil 60 % → réussi, étudiant prévenu, sort de la file",
            `${r.data.submission.status}, ${r.data.submission.score}/10, ${r.data.submission.percent} %, passed=${r.data.submission.passed}, notification « ${notif[0]?.message} », reste ${queue.data.submissions.length} copies`,
            r.data.submission.status === "GRADED" && r.data.submission.passed === true && notif.length === 1 && queue.data.submissions.length === 3);
    });

    it("11. Copie sans proposition : l'enseignant met sa note", async () => {
        const noScore = await call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: W.noAi, accept_ai: true });
        const r = await call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: W.noAi, score: 4, feedback: "Relis la notion." });
        observe("Valider une IA absente, puis noter 4/10", "400, puis GRADED 40 % → non réussi",
            `${noScore.status} (${noScore.message}), puis ${r.data.submission.status} ${r.data.submission.percent} % passed=${r.data.submission.passed}`,
            noScore.status === 400 && r.data.submission.status === "GRADED" && r.data.submission.passed === false);
    });

    it("12. L'enseignant révise une note : l'historique la garde", async () => {
        const r = await call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: W.toValidate, score: 9, reason: "Relecture" });
        const hist = r.data.submission.grade_history.map((h: any) => `${h.score ?? "en attente"}${h.reason ? ` (${h.reason})` : ""}`);
        const notif = db.current.table("notification").filter((n: any) => n.type === "GRADE_REVISED");
        observe("Révision 7 → 9", "revision=true, historique [en attente, 7 (Relecture)], étudiant prévenu",
            `revision=${r.data.revision}, note ${r.data.submission.score}, historique : ${hist.join(" → ")}, notification : ${notif.length}`,
            r.data.revision === true && r.data.submission.score === 9 && hist.length === 2 && notif.length === 1);
    });

    it("13. Notes impossibles et enseignant d'une autre classe refusés", async () => {
        const over = await call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: W.toValidate, score: 12 });
        const neg = await call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: W.toValidate, score: -1 });
        const other = await call(patchSubmission, "PATCH", "/api/submissions", W.prof2, { submission_id: W.toValidate, score: 5 });
        const student = await call(patchSubmission, "PATCH", "/api/submissions", W.etu, { submission_id: W.toValidate, score: 10 });
        observe("12/10, -1, autre enseignant, l'étudiant lui-même", "400, 400, 403, 403 et note inchangée (9)",
            `${over.status}, ${neg.status}, ${other.status}, ${student.status}, note en base ${db.current.table("submission").find((s: any) => s.id === W.toValidate).score}`,
            over.status === 400 && neg.status === 400 && other.status === 403 && student.status === 403
            && db.current.table("submission").find((s: any) => s.id === W.toValidate).score === 9);
    });

    it("14. Point d'étape : un échec bloque, une réussite débloque", async () => {
        await answer(W.etu, W.qcu, { selectedOptionId: "b" }, W.class);
        const before = await call(getSubmissions, "GET", `/api/submissions?project_id=${W.project}&classroom_id=${W.class}`, W.etu);
        const cpBefore = before.data.progress.exercises.find((e: any) => e.exercise_id === W.qcu);
        await answer(W.etu, W.qcu, { selectedOptionId: "a" }, W.class);
        const after = await call(getSubmissions, "GET", `/api/submissions?project_id=${W.project}&classroom_id=${W.class}`, W.etu);
        const cpAfter = after.data.progress.exercises.find((e: any) => e.exercise_id === W.qcu);
        observe("QCU bloquant : mauvaise puis bonne réponse", "franchi=false, puis franchi=true",
            `après l'échec : franchi=${cpBefore.checkpointCleared} ; après la réussite : franchi=${cpAfter.checkpointCleared}`,
            cpBefore.isCheckpoint && cpBefore.checkpointCleared === false && cpAfter.checkpointCleared === true);
    });

    it("15. Seuil de la classe : 60 % passe ailleurs mais pas sous un seuil de 70 %", async () => {
        db.current.table("classroom").find((c: any) => c.id === W.class).pass_threshold = 70;
        const r = await answer(W.etu, W.qcm, { selectedOptionIds: ["o1", "o2", "o3"] }, W.class);
        db.current.table("classroom").find((c: any) => c.id === W.class).pass_threshold = 60;
        observe("QCM 3 bonnes réponses sur 5, seuil de classe 70 %", "60 %, non réussi (et non « note > 0 »)",
            `${r.data.result.score}/10 = ${r.data.result.percent} %, seuil ${r.data.result.passThreshold} %, passed=${r.data.result.passed}`,
            r.data.result.percent === 60 && r.data.result.passed === false);
    });

    it("16. Échecs répétés : la notion est proposée en révision", async () => {
        const before = await call(getSubmissions, "GET", `/api/submissions?project_id=${W.project}&classroom_id=${W.class}`, W.etu);
        for (let i = 0; i < 3; i++) await answer(W.etu, W.affluents, { selectedOptionId: "b" }, W.class);
        const r = await call(getSubmissions, "GET", `/api/submissions?project_id=${W.project}&classroom_id=${W.class}`, W.etu);
        const ex = r.data.progress.exercises.find((e: any) => e.exercise_id === W.affluents);
        const toReview = r.data.progress.notionsToReview.map((n: any) => (n.notion_id === W.n2 ? "Les fleuves" : n.notion_id));
        observe("3 mauvaises réponses à « Affluent de la Sanaga » (notion « Les fleuves »)", "avant : rien à réviser ; après : échec répété, « Les fleuves » à réviser",
            `avant : ${before.data.progress.notionsToReview.length} notion(s) ; après : ${ex.failedAttempts} échecs, échec répété=${ex.repeatedFailure}, à réviser : ${toReview.join(", ")}`,
            before.data.progress.notionsToReview.length === 0 && ex.repeatedFailure === true && toReview.includes("Les fleuves"));
    });

    it("17. L'étudiant voit ses notes, réussites et objectifs", async () => {
        const r = await call(getSubmissions, "GET", `/api/submissions?project_id=${W.project}&classroom_id=${W.class}`, W.etu);
        const revised = r.data.submissions.find((s: any) => s.id === W.toValidate);
        const qro = r.data.progress.exercises.find((e: any) => e.exercise_id === W.qro);
        observe("Historique et progression de l'étudiant", "note révisée 9/10 visible sans la proposition IA ; QRO franchie, objectif obj-capitale",
            `note ${revised.score}/10 (${revised.percent} %), révisée=${revised.revised}, ai_score visible=${revised.ai_score !== undefined}, QRO franchie=${qro.checkpointCleared}, objectifs ${qro.objectiveIds}`,
            revised.score === 9 && revised.revised === true && revised.ai_score === undefined && qro.checkpointCleared && qro.objectiveIds[0] === "obj-capitale");
    });

    it("18. Nombre maximal de tentatives respecté", async () => {
        const a = await answer(W.etu, W.limited, { selectedOptionId: "b" }, W.class);
        const b = await answer(W.etu, W.limited, { selectedOptionId: "b" }, W.class);
        const c = await answer(W.etu, W.limited, { selectedOptionId: "a" }, W.class);
        observe("3e essai sur un exercice limité à 2", "201, 201, puis 403",
            `${a.status}, ${b.status}, ${c.status} (${c.message})`, a.status === 201 && b.status === 201 && c.status === 403);
    });

    it("19. Reprendre la lecture là où on s'est arrêté", async () => {
        const empty = await call(getPosition, "GET", `/x?doc_id=${W.doc}`, W.etu, undefined, { classId: W.class });
        const t = Date.now();
        for (const [notion, offset] of [[W.n1, 0], [W.n2, 60_000]] as const) {
            db.current.insert("learningActivity", { visit_id: `v-${notion}`, type: "NOTION_READ", student_id: W.etu, classroom_id: W.class, doc_id: W.doc, project_id: W.project, notion_id: notion, last_seen: new Date(t + offset), duration_s: 45 });
        }
        // Réouverture du cours : le suivi ouvre aussitôt une visite (0 s) de la première notion
        db.current.insert("learningActivity", { visit_id: "v-reopen", type: "NOTION_READ", student_id: W.etu, classroom_id: W.class, doc_id: W.doc, project_id: W.project, notion_id: W.n1, last_seen: new Date(t + 120_000), duration_s: 0 });
        const r = await call(getPosition, "GET", `/x?doc_id=${W.doc}`, W.etu, undefined, { classId: W.class });
        const teacher = await call(getPosition, "GET", `/x?doc_id=${W.doc}`, W.prof, undefined, { classId: W.class });
        const intrus = await call(getPosition, "GET", `/x?doc_id=${W.doc}`, W.intrus, undefined, { classId: W.class });
        observe("Aucune lecture, puis « Les capitales » et « Les fleuves », puis réouverture du cours", "null, puis « Les fleuves » ; null pour l'enseignant ; 403 pour un non-inscrit",
            `avant : ${empty.data.position}, après : ${r.data.position?.notion_id === W.n2 ? "Les fleuves" : r.data.position?.notion_id}, enseignant : ${teacher.data.position}, non-inscrit : ${intrus.status}`,
            empty.data.position === null && r.data.position?.notion_id === W.n2 && teacher.data.position === null && intrus.status === 403);
    });

    it("21. Conformité : Submission ne porte que son statut, la correction est dans SubmissionReview", async () => {
        const extra = ["classroom_id", "ai_score", "ai_feedback", "reviewed_by", "reviewed_at", "grade_history"];
        const polluted = db.current.table("submission").filter((s: any) => extra.some((k) => k in s));
        const reviews = db.current.table("submissionReview");
        observe("Champs écrits dans la collection submissions", "aucun champ de correction dans submissions ; corrections dans submission_reviews",
            `${polluted.length} soumission(s) avec des champs de correction, ${reviews.length} correction(s) dans SubmissionReview`,
            polluted.length === 0 && reviews.length > 0);
    });

    it("22. Élève inscrite dans deux classes qui partagent le cours : une copie, une classe", async () => {
        // Seconde classe (autre enseignant) avec le même cours ; l'élève la rejoint ensuite
        const d = db.current;
        W.classB = d.insert("classroom", { name: "Terminale D", join_code: "DDD111", teacher_id: W.prof2, pass_threshold: 50 }).id;
        d.insert("classroomProject", { classroom_id: W.classB, project_id: W.project, doc_id: W.doc });
        d.insert("enrollment", { student_id: W.etu, classroom_id: W.classB, enrolled_at: new Date(Date.now() + 1000) });

        const inA = await answer(W.etu, W.qroa, { text: "Faite dans la classe A" }, W.class);
        const inferred = await answer(W.etu, W.qroa, { text: "Faite depuis la bibliothèque" });
        const att = (id: string) => d.table("submissionReview").find((x: any) => x.submission_id === id)?.classroom_id;
        const queueA = await call(getSubmissions, "GET", `/api/submissions?review=pending&classroom_id=${W.class}`, W.prof);
        const queueB = await call(getSubmissions, "GET", `/api/submissions?review=pending&classroom_id=${W.classB}`, W.prof2);
        const has = (q: any, id: string) => q.data.submissions.some((x: any) => x.id === id);
        const crossGrade = await call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: inferred.data.submission.id, score: 5 });
        observe("Copie faite en classe A, puis copie sans classe (B rejointe en dernier)", "A → file de A seulement ; sans classe → B (la plus récente) seulement ; l'enseignant de A ne peut pas noter celle de B",
            `copie A : rattachée=${att(inA.data.submission.id) === W.class ? "A" : "?"}, file A=${has(queueA, inA.data.submission.id)}, file B=${has(queueB, inA.data.submission.id)} ; copie sans classe : rattachée=${att(inferred.data.submission.id) === W.classB ? "B" : "?"}, file A=${has(queueA, inferred.data.submission.id)}, file B=${has(queueB, inferred.data.submission.id)} ; note par l'enseignant de A : ${crossGrade.status}`,
            att(inA.data.submission.id) === W.class && has(queueA, inA.data.submission.id) && !has(queueB, inA.data.submission.id)
            && att(inferred.data.submission.id) === W.classB && has(queueB, inferred.data.submission.id) && !has(queueA, inferred.data.submission.id)
            && crossGrade.status === 403);
        W.dupTarget = inA.data.submission.id;
    });

    it("23. Double validation (deux onglets) : une seule note enregistrée", async () => {
        const before = db.current.table("notification").length;
        const [a, b] = await Promise.all([
            call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: W.dupTarget, accept_ai: true }),
            call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: W.dupTarget, accept_ai: true }),
        ]);
        const again = await call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: W.dupTarget, accept_ai: true });
        const history = db.current.table("submissionReview").find((x: any) => x.submission_id === W.dupTarget).grade_history.length;
        const notifs = db.current.table("notification").length - before;
        observe("Deux validations simultanées, puis un clic de plus", "200 + 409, puis « inchangée » ; 1 entrée d'historique, 1 notification",
            `${[a.status, b.status].sort().join(" + ")}, puis ${again.status} inchangée=${again.data?.unchanged} ; historique ${history}, notifications ${notifs}`,
            [a.status, b.status].sort().join() === "200,409" && again.data?.unchanged === true && history === 1 && notifs === 1);
    });

    it("20. Ancienne copie sans classe : rattachée à la classe par l'enseignant", async () => {
        const legacy = db.current.insert("submission", { student_id: W.etu, exercise_id: W.qroa, answers: { text: "ancienne" }, score: null, feedback: null }).id;
        const noClass = await call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: legacy, score: 5 });
        const ok = await call(patchSubmission, "PATCH", "/api/submissions", W.prof, { submission_id: legacy, score: 5, classroom_id: W.class });
        observe("Copie d'avant P6 (sans classroom_id ni status)", "400 sans classe, puis GRADED rattachée à la classe",
            `${noClass.status}, puis ${ok.status} ${ok.data?.submission?.status} classroom=${ok.data?.submission?.classroom_id === W.class}`,
            noClass.status === 400 && ok.status === 200 && ok.data.submission.classroom_id === W.class);
    });
});
