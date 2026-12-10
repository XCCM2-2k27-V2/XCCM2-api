/**
 * Corbeille des granules supprimés (src/lib/granule-trash.ts) : la copie gardée
 * par le serveur, d'où l'annulation d'une suppression restaure l'élément.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPrisma } = vi.hoisted(() => {
    const model = () => ({ findUnique: vi.fn() });
    return {
        mockPrisma: {
            part: model(), chapter: model(), paragraph: model(), notion: model(),
            deletedGranule: { upsert: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
        },
    };
});

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));

import {
    toJsonValue,
    moveToTrash,
    findInTrash,
    removeFromTrash,
    purgeExpiredTrash,
    TRASH_RETENTION_DAYS,
} from "@/lib/granule-trash";

const NOTION = "a00000000000000000000001";
const PART = "a00000000000000000000002";
const PROJECT = "b00000000000000000000001";
const USER = "c00000000000000000000001";
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.deletedGranule.upsert.mockResolvedValue({});
    mockPrisma.deletedGranule.deleteMany.mockResolvedValue({ count: 0 });
});

describe("toJsonValue", () => {
    it("écrit les octets en base64 et les dates en ISO, à toute profondeur", () => {
        const value = {
            notion_ydoc: Buffer.from([1, 2, 3]),
            raw: new Uint8Array([255]),
            revisions: [{ created_at: new Date("2026-12-01T10:00:00.000Z"), content_after: "<p>b</p>" }],
            notion_intro: null,
        };

        expect(toJsonValue(value)).toEqual({
            notion_ydoc: "AQID",
            raw: "/w==",
            revisions: [{ created_at: "2026-12-01T10:00:00.000Z", content_after: "<p>b</p>" }],
            notion_intro: null,
        });
    });
});

describe("moveToTrash", () => {
    it("copie une notion avec son document collaboratif et ses révisions", async () => {
        mockPrisma.notion.findUnique.mockResolvedValue({
            notion_id: NOTION, notion_name: "Pile", notion_ydoc: Buffer.from([1, 2, 3]), owner_id: USER,
            revisions: [{ id: "r1", created_at: new Date("2026-12-01T10:00:00.000Z") }],
        });

        await moveToTrash({ type: "notion", id: NOTION, projectId: PROJECT, userId: USER });

        expect(mockPrisma.notion.findUnique).toHaveBeenCalledWith({
            where: { notion_id: NOTION }, include: { revisions: true },
        });
        const snapshot = {
            notion_id: NOTION, notion_name: "Pile", notion_ydoc: "AQID", owner_id: USER,
            revisions: [{ id: "r1", created_at: "2026-12-01T10:00:00.000Z" }],
        };
        const data = { granule_type: "notion", project_id: PROJECT, snapshot, deleted_by: USER, deleted_at: expect.any(Date) };
        expect(mockPrisma.deletedGranule.upsert).toHaveBeenCalledWith({
            where: { granule_id: NOTION },
            create: { granule_id: NOTION, ...data },
            update: data,
        });
    });

    it("copie une partie avec toute sa descendance, révisions des notions comprises", async () => {
        mockPrisma.part.findUnique.mockResolvedValue({ part_id: PART, chapters: [] });

        await moveToTrash({ type: "part", id: PART, projectId: PROJECT, userId: USER });

        expect(mockPrisma.part.findUnique).toHaveBeenCalledWith({
            where: { part_id: PART },
            include: { chapters: { include: { paragraphs: { include: { notions: { include: { revisions: true } } } } } } },
        });
    });

    it("échoue si l'élément n'existe plus, sans rien écrire", async () => {
        mockPrisma.notion.findUnique.mockResolvedValue(null);

        await expect(moveToTrash({ type: "notion", id: NOTION, projectId: PROJECT, userId: USER })).rejects.toThrow();
        expect(mockPrisma.deletedGranule.upsert).not.toHaveBeenCalled();
    });
});

describe("findInTrash / removeFromTrash", () => {
    it("cherche la copie par l'identifiant de l'élément supprimé", async () => {
        mockPrisma.deletedGranule.findUnique.mockResolvedValue({ granule_id: NOTION });
        expect(await findInTrash(NOTION)).toEqual({ granule_id: NOTION });
        expect(mockPrisma.deletedGranule.findUnique).toHaveBeenCalledWith({ where: { granule_id: NOTION } });
    });

    it("retire la copie sans échouer si elle a déjà disparu", async () => {
        await removeFromTrash(NOTION);
        expect(mockPrisma.deletedGranule.deleteMany).toHaveBeenCalledWith({ where: { granule_id: NOTION } });
    });
});

describe("purgeExpiredTrash", () => {
    it(`efface les copies de plus de ${TRASH_RETENTION_DAYS} jours`, async () => {
        const now = new Date("2026-12-31T00:00:00.000Z");

        await purgeExpiredTrash(now);

        expect(mockPrisma.deletedGranule.deleteMany).toHaveBeenCalledWith({
            where: { deleted_at: { lt: new Date(now.getTime() - TRASH_RETENTION_DAYS * DAY) } },
        });
    });
});
