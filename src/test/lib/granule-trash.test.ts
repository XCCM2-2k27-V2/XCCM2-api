/**
 * Corbeille des granules supprimés (src/lib/granule-trash.ts), avec Prisma simulé :
 * forme et ordre des écritures. La limite de 16 Mo de MongoDB n'existe pas ici ; elle
 * est vérifiée sur une vraie base dans src/test/db/granule-trash.mongo.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPrisma } = vi.hoisted(() => {
    const model = () => ({ findUnique: vi.fn() });
    return {
        mockPrisma: {
            part: model(), chapter: model(), paragraph: model(), notion: model(),
            granuleRevision: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
            deletedGranule: { create: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
            deletedRevision: { create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
        },
    };
});

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));

import {
    moveToTrash,
    findInTrash,
    restoreRevisionsFromTrash,
    removeFromTrash,
    purgeExpiredTrash,
    TRASH_RETENTION_DAYS,
} from "@/lib/granule-trash";

const PROJECT = "b00000000000000000000001";
const USER = "c00000000000000000000001";
const PART = "a00000000000000000000001";
const CHAPTER = "a00000000000000000000002";
const PARAGRAPH = "a00000000000000000000003";
const NOTION = "a00000000000000000000004";
const PARA = "a00000000000000000000009"; // parent de NOTION
const DAY = 24 * 60 * 60 * 1000;
const YDOC = new Uint8Array([1, 2, 3]);

const notionRow = (notion_id = NOTION, parent_para = PARA) => ({
    notion_id, notion_name: "Pile", notion_number: 2, notion_content: "<p>pile</p>",
    notion_ydoc: YDOC, parent_para, owner_id: USER,
});
const revisionRow = (id: string) => ({
    id, notion_id: NOTION, project_id: PROJECT, author_id: USER,
    content_before: "<p>p</p>", content_after: "<p>pile</p>", created_at: new Date("2026-12-01T10:00:00.000Z"),
});

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.granuleRevision.findMany.mockResolvedValue([]);
    mockPrisma.deletedGranule.create.mockResolvedValue({});
    mockPrisma.deletedGranule.findMany.mockResolvedValue([]);
    mockPrisma.deletedGranule.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.deletedRevision.create.mockResolvedValue({});
    mockPrisma.deletedRevision.findMany.mockResolvedValue([]);
    mockPrisma.deletedRevision.deleteMany.mockResolvedValue({ count: 0 });
});

describe("moveToTrash", () => {
    it("range la notion dans un document, sans son document collaboratif dans le JSON", async () => {
        mockPrisma.notion.findUnique.mockResolvedValue(notionRow());

        await moveToTrash({ type: "notion", id: NOTION, projectId: PROJECT, userId: USER });

        expect(mockPrisma.notion.findUnique).toHaveBeenCalledWith({ where: { notion_id: NOTION } });
        expect(mockPrisma.deletedGranule.create).toHaveBeenCalledWith({
            data: {
                root_id: NOTION, granule_id: NOTION, granule_type: "notion", parent_id: PARA,
                data: { notion_id: NOTION, notion_name: "Pile", notion_number: 2, notion_content: "<p>pile</p>", parent_para: PARA, owner_id: USER },
                ydoc: YDOC,
                project_id: PROJECT, deleted_by: USER, deleted_at: expect.any(Date),
            },
        });
    });

    it("copie chaque révision dans son propre document, une à la fois", async () => {
        mockPrisma.notion.findUnique.mockResolvedValue(notionRow());
        mockPrisma.granuleRevision.findMany.mockResolvedValue([{ id: "r1" }, { id: "r2" }]);
        mockPrisma.granuleRevision.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
            Promise.resolve(revisionRow(where.id)));

        await moveToTrash({ type: "notion", id: NOTION, projectId: PROJECT, userId: USER });

        // Seuls les identifiants sont lus ensemble : le contenu, lourd, révision par révision
        expect(mockPrisma.granuleRevision.findMany).toHaveBeenCalledWith({
            where: { notion_id: { in: [NOTION] } }, select: { id: true },
        });
        expect(mockPrisma.deletedRevision.create).toHaveBeenCalledTimes(2);
        expect(mockPrisma.deletedRevision.create).toHaveBeenCalledWith({
            data: {
                root_id: NOTION, revision_id: "r1", notion_id: NOTION, project_id: PROJECT, author_id: USER,
                content_before: "<p>p</p>", content_after: "<p>pile</p>",
                created_at: new Date("2026-12-01T10:00:00.000Z"), deleted_at: expect.any(Date),
            },
        });
    });

    it("range une partie élément par élément, l'élément supprimé en dernier", async () => {
        mockPrisma.part.findUnique.mockResolvedValue({
            part_id: PART, part_title: "P", part_intro: null, part_ydoc: null, part_number: 1, parent_pr: PROJECT, owner_id: USER,
            chapters: [{
                chapter_id: CHAPTER, chapter_title: "C", chapter_intro: null, chapter_ydoc: null, chapter_number: 1, parent_part: PART, owner_id: USER,
                paragraphs: [{
                    para_id: PARAGRAPH, para_name: "§", para_intro: null, para_ydoc: null, para_number: 1, parent_chapter: CHAPTER, owner_id: USER,
                    notions: [notionRow(NOTION, PARAGRAPH)],
                }],
            }],
        });

        await moveToTrash({ type: "part", id: PART, projectId: PROJECT, userId: USER });

        expect(mockPrisma.part.findUnique).toHaveBeenCalledWith({
            where: { part_id: PART },
            include: { chapters: { include: { paragraphs: { include: { notions: true } } } } },
        });
        const written = mockPrisma.deletedGranule.create.mock.calls.map(([{ data }]) => [data.granule_type, data.granule_id, data.parent_id]);
        expect(written).toEqual([
            ["chapter", CHAPTER, PART],
            ["paragraph", PARAGRAPH, CHAPTER],
            ["notion", NOTION, PARAGRAPH],
            ["part", PART, PROJECT], // en dernier : la copie n'est visible qu'une fois complète
        ]);
        // Les enfants ne sont pas recopiés dans le JSON de leur parent
        expect(mockPrisma.deletedGranule.create.mock.calls[3][0].data.data).not.toHaveProperty("chapters");
        expect(mockPrisma.deletedGranule.create.mock.calls.every(([{ data }]) => data.root_id === PART)).toBe(true);
    });

    it("écarte d'abord les anciennes copies de ces éléments (ils existent, donc ont été restaurés)", async () => {
        mockPrisma.notion.findUnique.mockResolvedValue(notionRow());
        mockPrisma.deletedGranule.findMany.mockResolvedValue([{ root_id: "ancien" }]);

        await moveToTrash({ type: "notion", id: NOTION, projectId: PROJECT, userId: USER });

        expect(mockPrisma.deletedGranule.findMany).toHaveBeenCalledWith({
            where: { granule_id: { in: [NOTION] } }, select: { root_id: true },
        });
        expect(mockPrisma.deletedGranule.deleteMany).toHaveBeenCalledWith({ where: { root_id: { in: ["ancien"] } } });
        expect(mockPrisma.deletedRevision.deleteMany).toHaveBeenCalledWith({ where: { root_id: { in: ["ancien"] } } });
    });

    it("efface ce qu'elle a déjà écrit si une copie échoue, puis relance l'erreur", async () => {
        mockPrisma.notion.findUnique.mockResolvedValue(notionRow());
        mockPrisma.granuleRevision.findMany.mockResolvedValue([{ id: "r1" }]);
        mockPrisma.granuleRevision.findUnique.mockResolvedValue(revisionRow("r1"));
        mockPrisma.deletedRevision.create.mockRejectedValue(new Error("document trop gros"));

        await expect(moveToTrash({ type: "notion", id: NOTION, projectId: PROJECT, userId: USER }))
            .rejects.toThrow("document trop gros");

        expect(mockPrisma.deletedGranule.deleteMany).toHaveBeenCalledWith({ where: { root_id: { in: [NOTION] } } });
        expect(mockPrisma.deletedRevision.deleteMany).toHaveBeenCalledWith({ where: { root_id: { in: [NOTION] } } });
        expect(mockPrisma.deletedGranule.create).not.toHaveBeenCalled(); // l'élément vient après ses révisions
    });

    it("échoue si l'élément n'existe plus, sans rien écrire", async () => {
        mockPrisma.notion.findUnique.mockResolvedValue(null);
        await expect(moveToTrash({ type: "notion", id: NOTION, projectId: PROJECT, userId: USER })).rejects.toThrow();
        expect(mockPrisma.deletedGranule.create).not.toHaveBeenCalled();
    });
});

describe("findInTrash", () => {
    const item = (granule_type: string, granule_id: string, parent_id: string, data: object, ydoc: Uint8Array | null = null) =>
        ({ root_id: PARAGRAPH, granule_type, granule_id, parent_id, data, ydoc, project_id: PROJECT });

    it("reconstruit l'élément supprimé et sa descendance", async () => {
        mockPrisma.deletedGranule.findMany.mockResolvedValue([
            item("notion", NOTION, PARAGRAPH, { notion_id: NOTION, notion_name: "Pile" }, YDOC),
            item("paragraph", PARAGRAPH, CHAPTER, { para_id: PARAGRAPH, para_name: "§" }),
        ]);

        expect(await findInTrash(PARAGRAPH)).toEqual({
            type: "paragraph",
            project_id: PROJECT,
            granule: {
                para_id: PARAGRAPH, para_name: "§",
                notions: [{ notion_id: NOTION, notion_name: "Pile", notion_ydoc: YDOC }],
            },
        });
        expect(mockPrisma.deletedGranule.findMany).toHaveBeenCalledWith({ where: { root_id: PARAGRAPH } });
    });

    it("renvoie null sans copie de l'élément supprimé", async () => {
        expect(await findInTrash(NOTION)).toBeNull();
    });
});

describe("restoreRevisionsFromTrash", () => {
    it("remet chaque révision avec son identifiant d'origine, une à la fois", async () => {
        mockPrisma.deletedRevision.findMany.mockResolvedValue([{ id: "copie-1" }]);
        mockPrisma.deletedRevision.findUnique.mockResolvedValue({
            id: "copie-1", root_id: NOTION, revision_id: "r1", notion_id: NOTION, project_id: PROJECT, author_id: USER,
            content_before: "<p>p</p>", content_after: "<p>pile</p>", created_at: new Date("2026-12-01T10:00:00.000Z"),
            deleted_at: new Date(),
        });

        await restoreRevisionsFromTrash(NOTION);

        expect(mockPrisma.deletedRevision.findMany).toHaveBeenCalledWith({ where: { root_id: NOTION }, select: { id: true } });
        expect(mockPrisma.granuleRevision.create).toHaveBeenCalledWith({
            data: {
                id: "r1", notion_id: NOTION, project_id: PROJECT, author_id: USER,
                content_before: "<p>p</p>", content_after: "<p>pile</p>", created_at: new Date("2026-12-01T10:00:00.000Z"),
            },
        });
    });
});

describe("removeFromTrash / purgeExpiredTrash", () => {
    it("retire tous les documents d'une suppression", async () => {
        await removeFromTrash(NOTION);
        expect(mockPrisma.deletedGranule.deleteMany).toHaveBeenCalledWith({ where: { root_id: { in: [NOTION] } } });
        expect(mockPrisma.deletedRevision.deleteMany).toHaveBeenCalledWith({ where: { root_id: { in: [NOTION] } } });
    });

    it(`efface éléments et révisions de plus de ${TRASH_RETENTION_DAYS} jours, éléments d'abord`, async () => {
        const now = new Date("2026-12-31T00:00:00.000Z");
        const where = { deleted_at: { lt: new Date(now.getTime() - TRASH_RETENTION_DAYS * DAY) } };

        await purgeExpiredTrash(now);

        expect(mockPrisma.deletedGranule.deleteMany).toHaveBeenCalledWith({ where });
        expect(mockPrisma.deletedRevision.deleteMany).toHaveBeenCalledWith({ where });
        expect(mockPrisma.deletedGranule.deleteMany.mock.invocationCallOrder[0])
            .toBeLessThan(mockPrisma.deletedRevision.deleteMany.mock.invocationCallOrder[0]);
    });
});
