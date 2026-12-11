/**
 * Corbeille sur une VRAIE base MongoDB : suppression puis annulation d'une notion
 * dont l'historique dépasse 16 Mo, la limite d'un document MongoDB.
 *
 * Avec une base simulée, la limite n'existe pas : c'est MongoDB qui refuse un
 * document trop gros. Les images étant en base64 dans le texte et chaque révision
 * gardant deux versions du texte, une photo enregistrée quelques fois suffit à
 * dépasser la limite si la copie est rangée d'un seul bloc.
 *
 * Lancement (sauté sans TEST_DATABASE_URL, donc dans la CI actuelle) — base dédiée
 * sur le MongoDB local, en replica set comme celui de lancer-api.sh :
 *   TEST_DATABASE_URL="mongodb://localhost:27017/xccm-test?replicaSet=rs0&directConnection=true" \
 *     npx vitest run src/test/db
 * Les données créées sont supprimées à la fin.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";

const { DB_URL, prisma } = vi.hoisted(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PrismaClient } = require("@prisma/client");
    const url = process.env.TEST_DATABASE_URL;
    return { DB_URL: url, prisma: url ? new PrismaClient({ datasourceUrl: url }) : null };
});

vi.mock("@/lib/prisma", () => ({ default: prisma }));
// Services annexes (cache Redis, temps réel Ably) : hors sujet ici
vi.mock("@/services/cache-service", () => ({ cacheService: { invalidateProjectStructure: vi.fn() } }));
vi.mock("@/services/realtime-service", () => ({ realtimeService: { broadcastStructureChange: vi.fn() } }));

import { DELETE, POST } from "@/app/api/projects/[pr_name]/granules/[id]/route";
import { purgeExpiredTrash, TRASH_RETENTION_DAYS } from "@/lib/granule-trash";

const MONGO_DOCUMENT_LIMIT = 16 * 1024 * 1024;
const REVISIONS = 9;
const PROJECT_NAME = `corbeille-16mo-${Date.now()}`;

/** Une « photo » de 1,5 Mo, en base64 dans le texte comme l'insère l'éditeur (≈ 2 Mo). */
const photo = (seed: number) =>
    `<img src="data:image/jpeg;base64,${Buffer.alloc(1.5 * 1024 * 1024, seed).toString("base64")}" />`;

let userId: string;
let projectId: string;
let paragraphId: string;
let notionId: string;
let revisionIds: string[];

function call(handler: typeof DELETE | typeof POST, method: string, id: string) {
    return handler(
        new NextRequest(`http://localhost:3001/api/projects/${PROJECT_NAME}/granules/${id}`, {
            method,
            headers: { "Content-Type": "application/json", "x-user-id": userId },
            ...(method === "POST" ? { body: "{}" } : {}),
        }),
        { params: Promise.resolve({ pr_name: PROJECT_NAME, id }) },
    );
}

describe.skipIf(!DB_URL)("corbeille sur MongoDB — historique de plus de 16 Mo", () => {
    beforeAll(async () => {
        const user = await prisma.user.create({
            data: { email: `${PROJECT_NAME}@xccm.test`, firstname: "Test", lastname: "Corbeille" },
        });
        userId = user.user_id;
        const project = await prisma.project.create({ data: { pr_name: PROJECT_NAME, owner_id: userId } });
        projectId = project.pr_id;
        const part = await prisma.part.create({
            data: { part_title: "Partie", part_number: 1, parent_pr: projectId, owner_id: userId },
        });
        const chapter = await prisma.chapter.create({
            data: { chapter_title: "Chapitre", chapter_number: 1, parent_part: part.part_id, owner_id: userId },
        });
        const paragraph = await prisma.paragraph.create({
            data: { para_name: "Paragraphe", para_number: 1, parent_chapter: chapter.chapter_id, owner_id: userId },
        });
        paragraphId = paragraph.para_id;
        const notion = await prisma.notion.create({
            data: {
                notion_name: "Photo", notion_number: 1, parent_para: paragraphId, owner_id: userId,
                notion_content: `<p>Version ${REVISIONS}</p>${photo(REVISIONS)}`,
                notion_ydoc: new Uint8Array(Buffer.alloc(1024 * 1024, 7)),
            },
        });
        notionId = notion.notion_id;

        // La photo enregistrée 9 fois : 9 révisions d'environ 4 Mo (avant + après)
        revisionIds = [];
        for (let i = 1; i <= REVISIONS; i++) {
            const revision = await prisma.granuleRevision.create({
                data: {
                    notion_id: notionId, project_id: projectId, author_id: userId,
                    content_before: `<p>Version ${i - 1}</p>${photo(i - 1)}`,
                    content_after: `<p>Version ${i}</p>${photo(i)}`,
                },
            });
            revisionIds.push(revision.id);
        }
    }, 120_000);

    afterAll(async () => {
        if (!prisma || !projectId) return;
        await prisma.deletedGranule.deleteMany({ where: { project_id: projectId } });
        await prisma.deletedRevision.deleteMany({ where: { project_id: projectId } });
        await prisma.granuleRevision.deleteMany({ where: { project_id: projectId } });
        await prisma.part.deleteMany({ where: { parent_pr: projectId } }); // cascade jusqu'aux notions
        await prisma.project.deleteMany({ where: { pr_id: projectId } });
        await prisma.user.deleteMany({ where: { user_id: userId } });
        await prisma.$disconnect();
    }, 120_000);

    it("le test a du sens : l'historique de la notion dépasse la limite d'un document", async () => {
        const revisions = await prisma.granuleRevision.findMany({ where: { notion_id: notionId } });
        const historySize = revisions.reduce(
            (sum: number, r: { content_before: string; content_after: string }) =>
                sum + r.content_before.length + r.content_after.length, 0);
        expect(historySize).toBeGreaterThan(MONGO_DOCUMENT_LIMIT);
    });

    it("supprime la notion en gardant une copie découpée : un document par élément et par révision", async () => {
        const res = await call(DELETE, "DELETE", notionId);

        expect(res.status).toBe(200);
        expect(await prisma.notion.findUnique({ where: { notion_id: notionId } })).toBeNull();
        expect(await prisma.granuleRevision.count({ where: { notion_id: notionId } })).toBe(0);
        expect(await prisma.deletedGranule.count({ where: { root_id: notionId } })).toBe(1);
        expect(await prisma.deletedRevision.count({ where: { root_id: notionId } })).toBe(REVISIONS);
    }, 120_000);

    it("l'annulation remet tout : contenu, document collaboratif, historique, et vide la corbeille", async () => {
        const res = await call(POST, "POST", notionId);

        expect(res.status).toBe(201);
        const notion = await prisma.notion.findUnique({ where: { notion_id: notionId } });
        expect(notion?.notion_content).toBe(`<p>Version ${REVISIONS}</p>${photo(REVISIONS)}`);
        expect(Buffer.from(notion!.notion_ydoc!).equals(Buffer.alloc(1024 * 1024, 7))).toBe(true);
        expect(notion?.owner_id).toBe(userId);

        const revisions = await prisma.granuleRevision.findMany({ where: { notion_id: notionId } });
        expect(revisions.map((r: { id: string }) => r.id).sort()).toEqual([...revisionIds].sort());
        const last = await prisma.granuleRevision.findUnique({ where: { id: revisionIds[REVISIONS - 1] } });
        expect(last?.content_after).toBe(`<p>Version ${REVISIONS}</p>${photo(REVISIONS)}`);
        expect(last?.author_id).toBe(userId);

        expect(await prisma.deletedGranule.count({ where: { root_id: notionId } })).toBe(0);
        expect(await prisma.deletedRevision.count({ where: { root_id: notionId } })).toBe(0);
    }, 120_000);

    it("supprime aussi le paragraphe qui la contient, puis le restaure avec la notion et son historique", async () => {
        expect((await call(DELETE, "DELETE", paragraphId)).status).toBe(200);
        expect(await prisma.deletedGranule.count({ where: { root_id: paragraphId } })).toBe(2);
        expect(await prisma.deletedRevision.count({ where: { root_id: paragraphId } })).toBe(REVISIONS);

        expect((await call(POST, "POST", paragraphId)).status).toBe(201);
        expect(await prisma.notion.findUnique({ where: { notion_id: notionId } })).not.toBeNull();
        expect(await prisma.granuleRevision.count({ where: { notion_id: notionId } })).toBe(REVISIONS);
    }, 120_000);

    it("un double clic sur « Supprimer » garde une seule copie, complète", async () => {
        const statuses = await Promise.all([call(DELETE, "DELETE", notionId), call(DELETE, "DELETE", notionId)]);

        // Une seule copie, avec tout l'historique
        expect(await prisma.deletedGranule.count({ where: { root_id: notionId } })).toBe(1);
        expect(await prisma.deletedRevision.count({ where: { root_id: notionId } })).toBe(REVISIONS);
        // La seconde demande trouve l'élément déjà supprimé
        expect(statuses.map((res) => res.status).sort()).toEqual([200, 404]);

        expect((await call(POST, "POST", notionId)).status).toBe(201);
        expect(await prisma.granuleRevision.count({ where: { notion_id: notionId } })).toBe(REVISIONS);
    }, 120_000);

    it(`ne restaure plus après ${TRASH_RETENTION_DAYS} jours, et efface alors tous les documents de la suppression`, async () => {
        expect((await call(DELETE, "DELETE", notionId)).status).toBe(200);
        expect(await prisma.deletedRevision.count({ where: { root_id: notionId } })).toBe(REVISIONS);

        // La suppression date maintenant d'il y a 31 jours
        const longAgo = new Date(Date.now() - (TRASH_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000);
        await prisma.deletedGranule.updateMany({ where: { root_id: notionId }, data: { deleted_at: longAgo } });
        await prisma.deletedRevision.updateMany({ where: { root_id: notionId }, data: { deleted_at: longAgo } });

        // Plus d'annulation possible, même si l'effacement n'est pas encore passé
        expect((await call(POST, "POST", notionId)).status).toBe(404);

        await purgeExpiredTrash();
        expect(await prisma.deletedGranule.count({ where: { root_id: notionId } })).toBe(0);
        expect(await prisma.deletedRevision.count({ where: { root_id: notionId } })).toBe(0);
    }, 120_000);
});
