/**
 * Restauration d'un granule supprimé (annulation d'une suppression) :
 * POST /api/projects/[pr_name]/granules/[id].
 *
 * Avant : l'annulation recréait l'élément par les routes de création, avec un
 * nouvel identifiant (les mentions vers lui restaient rompues), sans ses enfants,
 * et échouait en 409 car la suppression avait renuméroté les éléments suivants.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma, helpers, links, cache } = vi.hoisted(() => {
    const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), count: vi.fn() });
    return {
        mockPrisma: {
            project: { findMany: vi.fn() },
            part: model(), chapter: model(), paragraph: model(), notion: model(),
        },
        helpers: {
            renumberPartsAfterDelete: vi.fn(), renumberChaptersAfterDelete: vi.fn(),
            renumberParagraphsAfterDelete: vi.fn(), renumberNotionsAfterDelete: vi.fn(),
            renumberPartsAfterUpdate: vi.fn(), renumberChaptersAfterUpdate: vi.fn(),
            renumberParagraphsAfterUpdate: vi.fn(), renumberNotionsAfterUpdate: vi.fn(),
        },
        links: {
            syncNotionLinks: vi.fn(),
            getNotionMentions: vi.fn(),
            notionIdsUnderGranule: vi.fn(),
            findMentionsBrokenByDeletion: vi.fn(),
        },
        cache: { invalidateProjectStructure: vi.fn() },
    };
});

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/lib/notion-links", () => links);
vi.mock("@/utils/granule-helpers", () => helpers);
vi.mock("@/services/cache-service", () => ({ cacheService: cache }));
vi.mock("@/services/realtime-service", () => ({ realtimeService: { broadcastStructureChange: vi.fn() } }));

import { POST } from "@/app/api/projects/[pr_name]/granules/[id]/route";

const USER = "6b18921ce01f9b8268b31365";
const MY_PROJECT = "111111111111111111111111";
const FOREIGN_PROJECT = "999999999999999999999999";
const PARA = "a00000000000000000000001";
const NOTION = "a00000000000000000000002";
const PART = "b00000000000000000000001";
const CHAPTER = "b00000000000000000000002";
const PARAGRAPH = "b00000000000000000000003";
const NOTION_1 = "b00000000000000000000004";
const NOTION_2 = "b00000000000000000000005";
/** Collaborateur (invitation acceptée) du projet, auteur de la notion supprimée. */
const AUTHOR = "c00000000000000000000001";
const STRANGER = "c00000000000000000000002";

const MENTION = `<a data-type="notion-mention" data-reference-id="${NOTION_1}">x</a>`;

/** Notion supprimée telle que l'éditeur l'a gardée pour l'annulation. */
const NOTION_BACKUP = {
    notion_id: NOTION, notion_name: "Pile", notion_number: 2, notion_content: "<p>pile</p>",
    parent_para: PARA, owner_id: USER, notion_ydoc: { type: "Buffer", data: [1, 2] },
};

/** Partie supprimée avec toute sa descendance. */
const PART_BACKUP = {
    part_id: PART, part_title: "Partie 2", part_number: 2, part_intro: "<p>intro</p>", parent_pr: MY_PROJECT,
    chapters: [{
        chapter_id: CHAPTER, chapter_title: "Chapitre 1", chapter_number: 1, chapter_intro: null, parent_part: PART,
        paragraphs: [{
            para_id: PARAGRAPH, para_name: "Paragraphe 1", para_number: 1, parent_chapter: CHAPTER,
            notions: [
                { notion_id: NOTION_1, notion_name: "A", notion_number: 1, notion_content: "<p>a</p>", parent_para: PARAGRAPH },
                { notion_id: NOTION_2, notion_name: "B", notion_number: 2, notion_content: `<p>${MENTION}</p>`, parent_para: PARAGRAPH },
            ],
        }],
    }],
};

/** Le paragraphe parent PARA existe et appartient au projet `projectId`. */
function givenParentParagraph(projectId: string) {
    mockPrisma.paragraph.findUnique.mockImplementation(({ where }: { where: { para_id: string } }) =>
        Promise.resolve(where.para_id === PARA ? { para_id: PARA, parent_chapter: "c00000000000000000000001" } : null));
    // Remontée paragraphe → chapitre → partie → projet
    mockPrisma.chapter.findUnique.mockImplementation(({ select }: { select?: object }) =>
        Promise.resolve(select ? { part: { parent_pr: projectId } } : null));
}

function post(body: object, id = NOTION) {
    return POST(
        new NextRequest(`http://localhost:3001/api/projects/demo/granules/${id}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-user-id": USER },
            body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ pr_name: "demo", id }) },
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.project.findMany.mockResolvedValue([
        { pr_id: MY_PROJECT, owner_id: USER, invitations: [{ guest_id: AUTHOR }] },
    ]);
    for (const model of ["part", "chapter", "paragraph", "notion"] as const) {
        mockPrisma[model].findUnique.mockResolvedValue(null);
        mockPrisma[model].findFirst.mockResolvedValue(null);
        mockPrisma[model].create.mockResolvedValue({});
        mockPrisma[model].count.mockResolvedValue(0);
    }
});

describe("POST /granules/[id] — restaurer une notion supprimée", () => {
    beforeEach(() => givenParentParagraph(MY_PROJECT));

    it("la recrée avec son identifiant d'origine, à sa place", async () => {
        const res = await post({ type: "notion", granule: NOTION_BACKUP });

        expect(res.status).toBe(201);
        // Les notions suivantes sont décalées pour libérer le numéro 2
        expect(helpers.renumberNotionsAfterUpdate).toHaveBeenCalledWith(PARA, expect.any(Number), 2, NOTION);
        expect(mockPrisma.notion.create).toHaveBeenCalledWith({
            data: {
                notion_id: NOTION, notion_name: "Pile", notion_number: 2, notion_content: "<p>pile</p>",
                owner: { connect: { user_id: USER } },
                paragraph: { connect: { para_id: PARA } },
            },
        });
    });

    it("reconstruit l'index de ses mentions et invalide la structure en cache", async () => {
        await post({ type: "notion", granule: NOTION_BACKUP });
        expect(links.syncNotionLinks).toHaveBeenCalledWith(NOTION, MY_PROJECT, "<p>pile</p>");
        expect(cache.invalidateProjectStructure).toHaveBeenCalledWith("demo");
    });

    it("réussit même si l'index des mentions ne peut pas être reconstruit", async () => {
        links.syncNotionLinks.mockRejectedValueOnce(new Error("mongo"));
        const res = await post({ type: "notion", granule: NOTION_BACKUP });
        expect(res.status).toBe(201);
    });

    it("refuse (409) si l'identifiant existe déjà, sans rien décaler", async () => {
        mockPrisma.notion.count.mockResolvedValue(1);
        const res = await post({ type: "notion", granule: NOTION_BACKUP });
        expect(res.status).toBe(409);
        expect(helpers.renumberNotionsAfterUpdate).not.toHaveBeenCalled();
        expect(mockPrisma.notion.create).not.toHaveBeenCalled();
    });

    it("refuse (409) si une notion du même nom a été créée entre-temps", async () => {
        mockPrisma.notion.findFirst.mockResolvedValue({ notion_id: "c00000000000000000000009" });
        const res = await post({ type: "notion", granule: NOTION_BACKUP });
        expect(res.status).toBe(409);
        expect(mockPrisma.notion.create).not.toHaveBeenCalled();
    });

    it("garde son auteur d'origine quand il est membre du projet", async () => {
        await post({ type: "notion", granule: { ...NOTION_BACKUP, owner_id: AUTHOR } });
        expect(mockPrisma.notion.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ owner: { connect: { user_id: AUTHOR } } }),
        });
    });

    it("l'attribue à qui restaure si l'auteur indiqué n'est pas membre du projet", async () => {
        await post({ type: "notion", granule: { ...NOTION_BACKUP, owner_id: STRANGER } });
        expect(mockPrisma.notion.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ owner: { connect: { user_id: USER } } }),
        });
    });

    it("annule le décalage si la création échoue", async () => {
        mockPrisma.notion.create.mockRejectedValue(new Error("E11000 duplicate key"));
        const res = await post({ type: "notion", granule: NOTION_BACKUP });
        expect(res.status).toBe(500);
        expect(helpers.renumberNotionsAfterDelete).toHaveBeenCalledWith(PARA, 2);
    });
});

describe("POST /granules/[id] — restaurer une partie avec sa descendance", () => {
    it("recrée chapitres, paragraphes et notions avec leurs identifiants", async () => {
        const res = await post({ type: "part", granule: PART_BACKUP }, PART);

        expect(res.status).toBe(201);
        expect(helpers.renumberPartsAfterUpdate).toHaveBeenCalledWith(MY_PROJECT, expect.any(Number), 2, PART);
        const owner = { connect: { user_id: USER } };
        expect(mockPrisma.part.create).toHaveBeenCalledWith({
            data: {
                part_id: PART, part_title: "Partie 2", part_number: 2, part_intro: "<p>intro</p>", owner,
                project: { connect: { pr_id: MY_PROJECT } },
                chapters: { create: [{
                    chapter_id: CHAPTER, chapter_title: "Chapitre 1", chapter_number: 1, chapter_intro: null, owner,
                    paragraphs: { create: [{
                        para_id: PARAGRAPH, para_name: "Paragraphe 1", para_number: 1, para_intro: null, owner,
                        notions: { create: [
                            { notion_id: NOTION_1, notion_name: "A", notion_number: 1, notion_content: "<p>a</p>", owner },
                            { notion_id: NOTION_2, notion_name: "B", notion_number: 2, notion_content: `<p>${MENTION}</p>`, owner },
                        ] },
                    }] },
                }] },
            },
        });
    });

    it("reconstruit l'index des mentions de chaque notion restaurée", async () => {
        await post({ type: "part", granule: PART_BACKUP }, PART);
        expect(links.syncNotionLinks).toHaveBeenCalledTimes(2);
        expect(links.syncNotionLinks).toHaveBeenCalledWith(NOTION_2, MY_PROJECT, `<p>${MENTION}</p>`);
    });

    it("vérifie les identifiants de tout le contenu, pas seulement celui de la partie", async () => {
        await post({ type: "part", granule: PART_BACKUP }, PART);

        const ids = [PART, CHAPTER, PARAGRAPH, NOTION_1, NOTION_2];
        expect(mockPrisma.notion.count).toHaveBeenCalledWith({ where: { notion_id: { in: ids } } });
        expect(mockPrisma.paragraph.count).toHaveBeenCalledWith({ where: { para_id: { in: ids } } });
        expect(mockPrisma.chapter.count).toHaveBeenCalledWith({ where: { chapter_id: { in: ids } } });
        expect(mockPrisma.part.count).toHaveBeenCalledWith({ where: { part_id: { in: ids } } });
    });

    it("refuse (409) si une notion du contenu existe déjà, sans rien décaler ni créer", async () => {
        // ex. : NOTION_2 recréée entre-temps dans un autre projet avec le même identifiant
        mockPrisma.notion.count.mockResolvedValue(1);

        const res = await post({ type: "part", granule: PART_BACKUP }, PART);

        expect(res.status).toBe(409);
        expect(helpers.renumberPartsAfterUpdate).not.toHaveBeenCalled();
        expect(mockPrisma.part.create).not.toHaveBeenCalled();
    });

    it.each([
        ["deux notions", (n: typeof PART_BACKUP) => { n.chapters[0].paragraphs[0].notions[1].notion_id = NOTION_1; }],
        ["un paragraphe et une notion", (n: typeof PART_BACKUP) => { n.chapters[0].paragraphs[0].para_id = NOTION_1; }],
        ["casse différente", (n: typeof PART_BACKUP) => { n.chapters[0].paragraphs[0].notions[1].notion_id = NOTION_1.toUpperCase(); }],
    ])("refuse (409) un identifiant en double (%s), sans interroger la base", async (_cas, alter) => {
        const granule = structuredClone(PART_BACKUP);
        alter(granule);

        const res = await post({ type: "part", granule }, PART);

        expect(res.status).toBe(409);
        expect(mockPrisma.notion.count).not.toHaveBeenCalled();
        expect(mockPrisma.part.create).not.toHaveBeenCalled();
    });

    it("garde l'auteur d'origine de chaque élément restauré", async () => {
        const granule = structuredClone(PART_BACKUP);
        Object.assign(granule, { owner_id: USER });
        Object.assign(granule.chapters[0].paragraphs[0].notions[0], { owner_id: AUTHOR });

        await post({ type: "part", granule }, PART);

        const data = mockPrisma.part.create.mock.calls[0][0].data;
        const [notionA, notionB] = data.chapters.create[0].paragraphs.create[0].notions.create;
        expect(data.owner).toEqual({ connect: { user_id: USER } });
        expect(notionA.owner).toEqual({ connect: { user_id: AUTHOR } });
        expect(notionB.owner).toEqual({ connect: { user_id: USER } }); // sans auteur indiqué
    });

    it("refuse une partie d'un projet inaccessible (404)", async () => {
        const res = await post({ type: "part", granule: { ...PART_BACKUP, parent_pr: FOREIGN_PROJECT } }, PART);
        expect(res.status).toBe(404);
        expect(mockPrisma.part.create).not.toHaveBeenCalled();
    });
});

describe("POST /granules/[id] — contrôles", () => {
    it("exige d'être connecté (401)", async () => {
        const res = await POST(
            new NextRequest(`http://localhost:3001/api/projects/demo/granules/${NOTION}`, { method: "POST", body: "{}" }),
            { params: Promise.resolve({ pr_name: "demo", id: NOTION }) },
        );
        expect(res.status).toBe(401);
    });

    it("refuse un corps invalide (400)", async () => {
        expect((await post({ type: "notion", granule: { notion_name: "" } })).status).toBe(400);
        expect((await post({ type: "inconnu", granule: NOTION_BACKUP })).status).toBe(400);
    });

    it("refuse un identifiant mal formé (400)", async () => {
        expect((await post({ type: "notion", granule: NOTION_BACKUP }, "pas-un-id")).status).toBe(400);
    });

    it("refuse si le projet n'est pas accessible (404)", async () => {
        mockPrisma.project.findMany.mockResolvedValue([]);
        expect((await post({ type: "notion", granule: NOTION_BACKUP })).status).toBe(404);
    });

    it("refuse de restaurer sous un parent d'un autre projet (404)", async () => {
        givenParentParagraph(FOREIGN_PROJECT);
        const res = await post({ type: "notion", granule: NOTION_BACKUP });
        expect(res.status).toBe(404);
        expect(mockPrisma.notion.create).not.toHaveBeenCalled();
        expect(helpers.renumberNotionsAfterUpdate).not.toHaveBeenCalled();
    });

    it("refuse si le parent a lui aussi été supprimé (404)", async () => {
        const res = await post({ type: "notion", granule: NOTION_BACKUP });
        expect(res.status).toBe(404);
    });
});
