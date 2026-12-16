/**
 * Graphe de connaissances — routes granules/[id] (GET, PATCH, DELETE) et structure (GET).
 * Le module @/lib/notion-links est simulé : il a ses propres tests (src/test/lib/notion-links.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma, mockLinks } = vi.hoisted(() => ({
    mockPrisma: {
        project: { findMany: vi.fn(), findFirst: vi.fn() },
        part: { findUnique: vi.fn(), findMany: vi.fn(), delete: vi.fn() },
        chapter: { findUnique: vi.fn() },
        paragraph: { findUnique: vi.fn() },
        notion: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
        granuleRevision: { findFirst: vi.fn(), create: vi.fn(), count: vi.fn() },
    },
    mockLinks: {
        getNotionMentions: vi.fn(),
        notionIdsUnderGranule: vi.fn(),
        findMentionsBrokenByDeletion: vi.fn(),
        linksBetweenNotions: vi.fn(),
    },
}));

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/lib/notion-links", () => mockLinks);
const { mockCache } = vi.hoisted(() => ({
    mockCache: { get: vi.fn(), set: vi.fn(), invalidateProjectStructure: vi.fn() },
}));
vi.mock("@/services/cache-service", () => ({ cacheService: mockCache }));
const { mockTrash } = vi.hoisted(() => ({
    mockTrash: { moveToTrash: vi.fn(), purgeExpiredTrash: vi.fn(), findInTrash: vi.fn(), removeFromTrash: vi.fn(),
        withGranuleLock: (_id: string, task: () => Promise<unknown>) => task() },
}));
vi.mock("@/lib/granule-trash", () => mockTrash);
vi.mock("@/services/realtime-service", () => ({ realtimeService: { broadcastStructureChange: vi.fn() } }));
vi.mock("@/utils/granule-helpers", () => ({
    renumberPartsAfterDelete: vi.fn(),
    renumberChaptersAfterDelete: vi.fn(),
    renumberParagraphsAfterDelete: vi.fn(),
    renumberNotionsAfterDelete: vi.fn(),
}));

import { GET, PATCH, DELETE } from "@/app/api/projects/[pr_name]/granules/[id]/route";
import { GET as GET_STRUCTURE } from "@/app/api/projects/[pr_name]/structure/route";

const USER = "u1";
const PROJECT = { pr_id: "999999999999999999999999", pr_name: "demo", owner_id: USER };
const NOTION_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER_ID = "bbbbbbbbbbbbbbbbbbbbbbbb";
const NOTION = { notion_id: NOTION_ID, notion_name: "Pile", notion_number: 1, parent_para: "para-1",
    notion_content: "<p>avant</p>", notion_ydoc: Buffer.from([1]) };

/** La notion NOTION_ID existe et appartient au projet `projectId`. */
function givenNotion(projectId = PROJECT.pr_id) {
    mockPrisma.notion.findUnique.mockImplementation(({ where }: { where: { notion_id?: string } }) =>
        // Remontée notion → projet (historique, index) : paragraph.chapter.part.parent_pr
        Promise.resolve(where.notion_id === NOTION_ID
            ? { ...NOTION, paragraph: { chapter: { part: { parent_pr: projectId } } } }
            : null));
    // Recherche par identifiant (findGranuleById) : rien ; remontée vers le projet (select) : la chaîne
    mockPrisma.paragraph.findUnique.mockImplementation(({ select }: { select?: object }) =>
        Promise.resolve(select ? { chapter: { part: { parent_pr: projectId } } } : null));
}

function request(method: string, body?: object, userId: string | null = USER) {
    return new NextRequest(`http://localhost:3001/api/projects/demo/granules/${NOTION_ID}`, {
        method,
        headers: { "Content-Type": "application/json", ...(userId ? { "x-user-id": userId } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });
}
const params = (id = NOTION_ID) => ({ params: Promise.resolve({ pr_name: "demo", id }) });

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.project.findMany.mockResolvedValue([PROJECT]);
    mockPrisma.part.findUnique.mockResolvedValue(null);
    mockPrisma.chapter.findUnique.mockResolvedValue(null);
    mockPrisma.paragraph.findUnique.mockResolvedValue(null);
    mockPrisma.granuleRevision.findFirst.mockResolvedValue(null);
    mockPrisma.granuleRevision.create.mockResolvedValue({});
    mockPrisma.granuleRevision.count.mockResolvedValue(1);
    mockCache.get.mockResolvedValue(null);
    mockLinks.notionIdsUnderGranule.mockResolvedValue([NOTION_ID]);
    mockLinks.findMentionsBrokenByDeletion.mockResolvedValue([]);
    mockTrash.moveToTrash.mockResolvedValue(undefined);
    mockTrash.purgeExpiredTrash.mockResolvedValue(undefined);
});

describe("GET /granules/[id] — mentions d'une notion", () => {
    it("401 sans utilisateur", async () => {
        const res = await GET(request("GET", undefined, null), params());
        expect(res.status).toBe(401);
    });

    it("404 si le projet n'est pas accessible", async () => {
        mockPrisma.project.findMany.mockResolvedValue([]);
        const res = await GET(request("GET"), params());
        expect(res.status).toBe(404);
    });

    it("404 pour un identifiant mal formé, sans interroger la base", async () => {
        const res = await GET(request("GET"), params("pas-un-id"));
        expect(res.status).toBe(404);
        expect(mockPrisma.notion.findUnique).not.toHaveBeenCalled();
    });

    it("404 pour une notion d'un autre projet", async () => {
        givenNotion("888888888888888888888888");

        const res = await GET(request("GET"), params());

        expect(res.status).toBe(404);
        expect(mockLinks.getNotionMentions).not.toHaveBeenCalled();
    });

    it("200 avec les mentions et les notions qui mentionnent", async () => {
        givenNotion();
        const graph = {
            mentions: [{ notion_id: OTHER_ID, notion_name: null, broken: true }],
            mentioned_by: [{ notion_id: OTHER_ID, notion_name: "File" }],
        };
        mockLinks.getNotionMentions.mockResolvedValue(graph);

        const res = await GET(request("GET"), params());
        const json = await res.json();

        expect(res.status).toBe(200);
        expect(json.data).toEqual({ notion_id: NOTION_ID, notion_name: "Pile", ...graph });
        expect(mockLinks.getNotionMentions).toHaveBeenCalledWith(NOTION_ID, PROJECT.pr_id);
    });
});

describe("PATCH /granules/[id] — contenu d'une notion", () => {
    beforeEach(() => {
        givenNotion();
        mockPrisma.notion.update.mockResolvedValue({ ...NOTION, notion_content: "<p>après</p>" });
    });

    it("enregistre le contenu avec ses mentions, qui en sont la seule trace, et une révision", async () => {
        const content = `<p>Voir <a data-type="notion-mention" data-reference-id="${OTHER_ID}"`
            + ` href="#${OTHER_ID}" class="notion-mention-link">File</a></p>`;

        const res = await PATCH(request("PATCH", { notion_content: content }), params());

        expect(res.status).toBe(200);
        const saved = mockPrisma.notion.update.mock.calls[0][0];
        expect(saved.where).toEqual({ notion_id: NOTION_ID });
        expect(saved.data.notion_content).toContain('data-type="notion-mention"');
        expect(saved.data.notion_content).toContain(`data-reference-id="${OTHER_ID}"`);
        expect(mockPrisma.granuleRevision.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                notion_id: NOTION_ID, author_id: USER,
                content_before: "<p>avant</p>", content_after: saved.data.notion_content,
            }),
        });
    });

    it("ne crée pas de révision quand seul le nom change", async () => {
        const res = await PATCH(request("PATCH", { notion_name: "Nouveau nom" }), params());

        expect(res.status).toBe(200);
        expect(mockPrisma.notion.update).toHaveBeenCalledWith(expect.objectContaining({
            data: { notion_name: "Nouveau nom" },
        }));
        expect(mockPrisma.granuleRevision.create).not.toHaveBeenCalled();
    });
});

describe("DELETE /granules/[id] — mentions rompues", () => {
    beforeEach(() => {
        givenNotion();
        mockPrisma.notion.delete.mockResolvedValue({});
    });

    it("signale les notions dont des mentions deviennent rompues", async () => {
        const broken = [{ notion_id: OTHER_ID, notion_name: "File", broken_target_ids: [NOTION_ID] }];
        mockLinks.findMentionsBrokenByDeletion.mockResolvedValue(broken);

        const res = await DELETE(request("DELETE"), params());
        const json = await res.json();

        expect(res.status).toBe(200);
        expect(json.data).toEqual({ broken_mentions: broken });
        expect(mockLinks.notionIdsUnderGranule).toHaveBeenCalledWith("notion", NOTION_ID);
        expect(mockLinks.findMentionsBrokenByDeletion).toHaveBeenCalledWith([NOTION_ID], PROJECT.pr_id);
    });

    it("calcule les mentions rompues avant de supprimer", async () => {
        await DELETE(request("DELETE"), params());

        const computedAt = mockLinks.findMentionsBrokenByDeletion.mock.invocationCallOrder[0];
        const deletedAt = mockPrisma.notion.delete.mock.invocationCallOrder[0];
        expect(computedAt).toBeLessThan(deletedAt);
    });

    it("supprime quand même si le calcul des mentions échoue", async () => {
        mockLinks.notionIdsUnderGranule.mockRejectedValue(new Error("base indisponible"));
        vi.spyOn(console, "error").mockImplementation(() => {});

        const res = await DELETE(request("DELETE"), params());

        expect(res.status).toBe(200);
        expect(mockPrisma.notion.delete).toHaveBeenCalled();
        expect((await res.json()).data).toEqual({ broken_mentions: [] });
    });
});

describe("DELETE /granules/[id] — copie pour l'annulation", () => {
    beforeEach(() => {
        givenNotion();
        mockPrisma.notion.delete.mockResolvedValue({});
    });

    it("garde une copie de l'élément dans la corbeille avant de le supprimer", async () => {
        await DELETE(request("DELETE"), params());

        expect(mockTrash.moveToTrash).toHaveBeenCalledWith({
            type: "notion", id: NOTION_ID, projectId: PROJECT.pr_id, userId: USER,
        });
        const copiedAt = mockTrash.moveToTrash.mock.invocationCallOrder[0];
        const deletedAt = mockPrisma.notion.delete.mock.invocationCallOrder[0];
        expect(copiedAt).toBeLessThan(deletedAt);
    });

    it("ne supprime rien si la copie échoue : la suppression ne pourrait plus être annulée", async () => {
        mockTrash.moveToTrash.mockRejectedValue(new Error("base indisponible"));
        vi.spyOn(console, "error").mockImplementation(() => {});

        const res = await DELETE(request("DELETE"), params());

        expect(res.status).toBe(500);
        expect(mockPrisma.notion.delete).not.toHaveBeenCalled();
    });

    it("efface les copies expirées, sans bloquer la suppression si cela échoue", async () => {
        mockTrash.purgeExpiredTrash.mockRejectedValue(new Error("base indisponible"));
        vi.spyOn(console, "error").mockImplementation(() => {});

        const res = await DELETE(request("DELETE"), params());

        expect(mockTrash.purgeExpiredTrash).toHaveBeenCalled();
        expect(res.status).toBe(200);
        expect(mockPrisma.notion.delete).toHaveBeenCalled();
    });
});

describe("GET /structure — arêtes du graphe", () => {
    const getStructure = () => GET_STRUCTURE(
        new NextRequest("http://localhost:3001/api/projects/demo/structure", { headers: { "x-user-id": USER } }),
        { params: Promise.resolve({ pr_name: "demo" }) },
    );
    const links = [{ source_id: NOTION_ID, target_id: OTHER_ID, broken: false }];

    const notions = [
        { notion_id: NOTION_ID, notion_content: "<p>mentionne l'autre</p>" },
        { notion_id: OTHER_ID, notion_content: "<p>autre</p>" },
    ];

    beforeEach(() => {
        mockPrisma.part.findMany.mockResolvedValue([{ chapters: [{ paragraphs: [{ notions }] }] }]);
        mockLinks.linksBetweenNotions.mockReturnValue(links);
    });

    it("calcule les liens depuis le contenu des notions qu'elle vient de lire", async () => {
        const res = await getStructure();
        const json = await res.json();

        expect(res.status).toBe(200);
        expect(json.data.links).toEqual(links);
        // Pas d'index intermédiaire : le contenu lu fait foi, même écrit par une autre route
        expect(mockLinks.linksBetweenNotions).toHaveBeenCalledWith(notions);
    });
});
