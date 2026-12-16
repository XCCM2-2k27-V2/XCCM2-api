/**
 * Restauration d'un granule supprimé (annulation d'une suppression) :
 * POST /api/projects/[pr_name]/granules/[id].
 *
 * La restauration part de la copie que DELETE a gardée dans la corbeille
 * (src/lib/granule-trash.ts, simulée ici ; elle a ses propres tests, dont un sur une
 * vraie base MongoDB), jamais de ce qu'envoie le navigateur : l'élément
 * revient à l'identique (identifiants, place, auteurs, document collaboratif,
 * révisions) et les identifiants d'un élément supprimé ne peuvent être repris
 * que par sa propre restauration, dans son projet.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma, helpers, links, cache, trash } = vi.hoisted(() => {
    const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), count: vi.fn(), delete: vi.fn() });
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
        trash: {
            findInTrash: vi.fn(),
            restoreRevisionsFromTrash: vi.fn(),
            removeFromTrash: vi.fn(),
            moveToTrash: vi.fn(),
            purgeExpiredTrash: vi.fn(),
            // Sans concurrence ici : verrou testé dans test/lib et sur une vraie base
            withGranuleLock: (_id: string, task: () => Promise<unknown>) => task(),
        },
    };
});

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/lib/notion-links", () => links);
vi.mock("@/lib/granule-trash", () => trash);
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

/** Notion supprimée telle que la corbeille la reconstruit (document collaboratif en binaire). */
const NOTION_SNAPSHOT = {
    notion_id: NOTION, notion_name: "Pile", notion_number: 2, notion_content: "<p>pile</p>",
    notion_ydoc: new Uint8Array([1, 2, 3]), parent_para: PARA, owner_id: AUTHOR,
};

/** Partie supprimée avec toute sa descendance. */
const PART_SNAPSHOT = {
    part_id: PART, part_title: "Partie 2", part_number: 2, part_intro: "<p>intro</p>", part_ydoc: null,
    parent_pr: MY_PROJECT, owner_id: USER,
    chapters: [{
        chapter_id: CHAPTER, chapter_title: "Chapitre 1", chapter_number: 1, chapter_intro: null, parent_part: PART,
        owner_id: USER,
        paragraphs: [{
            para_id: PARAGRAPH, para_name: "Paragraphe 1", para_number: 1, parent_chapter: CHAPTER, owner_id: USER,
            notions: [
                { notion_id: NOTION_1, notion_name: "A", notion_number: 1, notion_content: "<p>a</p>", parent_para: PARAGRAPH, owner_id: USER },
                { notion_id: NOTION_2, notion_name: "B", notion_number: 2, notion_content: `<p>${MENTION}</p>`, parent_para: PARAGRAPH, owner_id: USER },
            ],
        }],
    }],
};

/** La corbeille contient une copie de l'élément `granule`, supprimé du projet `projectId`. */
function givenTrash(type: string, granule: object, projectId = MY_PROJECT) {
    trash.findInTrash.mockResolvedValue({ type, project_id: projectId, granule });
}

/** Le paragraphe parent PARA existe et appartient au projet `projectId`. */
function givenParentParagraph(projectId: string) {
    mockPrisma.paragraph.findUnique.mockImplementation(({ where }: { where: { para_id: string } }) =>
        Promise.resolve(where.para_id === PARA ? { para_id: PARA, parent_chapter: "c00000000000000000000009" } : null));
    // Remontée paragraphe → chapitre → partie → projet
    mockPrisma.chapter.findUnique.mockImplementation(({ select }: { select?: object }) =>
        Promise.resolve(select ? { part: { parent_pr: projectId } } : null));
}

/** Le navigateur envoie toujours sa propre copie : elle doit être ignorée. */
function post(id = NOTION, body: object = { type: "notion", granule: { notion_name: "envoyé par le navigateur" } }) {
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
        mockPrisma[model].delete.mockResolvedValue({});
    }
    trash.findInTrash.mockResolvedValue(null);
    trash.restoreRevisionsFromTrash.mockResolvedValue(undefined);
    trash.removeFromTrash.mockResolvedValue(undefined);
    trash.purgeExpiredTrash.mockResolvedValue(undefined);
});

describe("POST /granules/[id] — restaurer une notion supprimée", () => {
    beforeEach(() => {
        givenParentParagraph(MY_PROJECT);
        givenTrash("notion", NOTION_SNAPSHOT);
    });

    it("la recrée depuis la corbeille, à l'identique : place, auteur, document collaboratif", async () => {
        const res = await post();

        expect(res.status).toBe(201);
        // Les notions suivantes sont décalées pour libérer le numéro 2
        expect(helpers.renumberNotionsAfterUpdate).toHaveBeenCalledWith(PARA, expect.any(Number), 2, NOTION);
        expect(mockPrisma.notion.create).toHaveBeenCalledWith({
            data: {
                notion_id: NOTION, notion_name: "Pile", notion_number: 2, notion_content: "<p>pile</p>",
                notion_ydoc: new Uint8Array([1, 2, 3]),
                owner: { connect: { user_id: AUTHOR } },
                paragraph: { connect: { para_id: PARA } },
            },
        });
    });

    it("remet son historique depuis la corbeille, une fois la notion recréée", async () => {
        await post();
        expect(trash.restoreRevisionsFromTrash).toHaveBeenCalledWith(NOTION);
        expect(mockPrisma.notion.create.mock.invocationCallOrder[0])
            .toBeLessThan(trash.restoreRevisionsFromTrash.mock.invocationCallOrder[0]);
    });

    it("revient en arrière si l'historique ne peut pas être remis : la copie reste pour réessayer", async () => {
        trash.restoreRevisionsFromTrash.mockRejectedValue(new Error("base indisponible"));
        vi.spyOn(console, "error").mockImplementation(() => {});

        const res = await post();

        expect(res.status).toBe(500);
        expect(mockPrisma.notion.delete).toHaveBeenCalledWith({ where: { notion_id: NOTION } });
        expect(helpers.renumberNotionsAfterDelete).toHaveBeenCalledWith(PARA, 2);
        expect(trash.removeFromTrash).not.toHaveBeenCalled();
    });

    it("ne tient pas compte de ce qu'envoie le navigateur", async () => {
        await post(NOTION, { type: "part", granule: { notion_name: "Piratée", owner_id: STRANGER } });
        expect(mockPrisma.notion.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ notion_name: "Pile", owner: { connect: { user_id: AUTHOR } } }),
        });
    });

    it("retire la copie de la corbeille, reconstruit l'index des mentions et invalide le cache", async () => {
        await post();
        expect(trash.removeFromTrash).toHaveBeenCalledWith(NOTION);
        expect(links.syncNotionLinks).toHaveBeenCalledWith(NOTION, MY_PROJECT, "<p>pile</p>");
        expect(cache.invalidateProjectStructure).toHaveBeenCalledWith("demo");
    });

    it("réussit même si l'index des mentions ne peut pas être reconstruit", async () => {
        links.syncNotionLinks.mockRejectedValueOnce(new Error("mongo"));
        expect((await post()).status).toBe(201);
    });

    it("efface d'abord les copies expirées, sans échouer si cet effacement échoue", async () => {
        trash.purgeExpiredTrash.mockRejectedValueOnce(new Error("mongo"));
        expect((await post()).status).toBe(201);
        expect(trash.purgeExpiredTrash.mock.invocationCallOrder[0])
            .toBeLessThan(trash.findInTrash.mock.invocationCallOrder[0]);
    });

    it("refuse (404) s'il n'y a aucune suppression à annuler pour cet identifiant", async () => {
        trash.findInTrash.mockResolvedValue(null);
        const res = await post();
        expect(res.status).toBe(404);
        expect(mockPrisma.notion.create).not.toHaveBeenCalled();
    });

    it("refuse (404) de reprendre l'identifiant d'un élément supprimé dans un autre projet", async () => {
        givenTrash("notion", NOTION_SNAPSHOT, FOREIGN_PROJECT);
        const res = await post();
        expect(res.status).toBe(404);
        expect(mockPrisma.notion.create).not.toHaveBeenCalled();
        expect(helpers.renumberNotionsAfterUpdate).not.toHaveBeenCalled();
    });

    it("refuse (409) si l'identifiant existe déjà, sans rien décaler", async () => {
        mockPrisma.notion.count.mockResolvedValue(1);
        const res = await post();
        expect(res.status).toBe(409);
        expect(helpers.renumberNotionsAfterUpdate).not.toHaveBeenCalled();
        expect(mockPrisma.notion.create).not.toHaveBeenCalled();
    });

    it("refuse (409) si une notion du même nom a été créée entre-temps", async () => {
        mockPrisma.notion.findFirst.mockResolvedValue({ notion_id: "c00000000000000000000009" });
        const res = await post();
        expect(res.status).toBe(409);
        expect(mockPrisma.notion.create).not.toHaveBeenCalled();
    });

    it("l'attribue à qui restaure si son auteur n'est plus membre du projet", async () => {
        givenTrash("notion", { ...NOTION_SNAPSHOT, owner_id: STRANGER });
        await post();
        expect(mockPrisma.notion.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ owner: { connect: { user_id: USER } } }),
        });
    });

    it("annule le décalage et garde la copie si la création échoue", async () => {
        mockPrisma.notion.create.mockRejectedValue(new Error("E11000 duplicate key"));
        const res = await post();
        expect(res.status).toBe(500);
        expect(helpers.renumberNotionsAfterDelete).toHaveBeenCalledWith(PARA, 2);
        expect(trash.removeFromTrash).not.toHaveBeenCalled();
    });
});

describe("POST /granules/[id] — restaurer une partie avec sa descendance", () => {
    beforeEach(() => givenTrash("part", PART_SNAPSHOT));

    it("recrée chapitres, paragraphes et notions avec leurs identifiants", async () => {
        const res = await post(PART);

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
        await post(PART);
        expect(links.syncNotionLinks).toHaveBeenCalledTimes(2);
        expect(links.syncNotionLinks).toHaveBeenCalledWith(NOTION_2, MY_PROJECT, `<p>${MENTION}</p>`);
    });

    it("vérifie les identifiants de tout le contenu, pas seulement celui de la partie", async () => {
        await post(PART);

        const ids = [PART, CHAPTER, PARAGRAPH, NOTION_1, NOTION_2];
        expect(mockPrisma.notion.count).toHaveBeenCalledWith({ where: { notion_id: { in: ids } } });
        expect(mockPrisma.paragraph.count).toHaveBeenCalledWith({ where: { para_id: { in: ids } } });
        expect(mockPrisma.chapter.count).toHaveBeenCalledWith({ where: { chapter_id: { in: ids } } });
        expect(mockPrisma.part.count).toHaveBeenCalledWith({ where: { part_id: { in: ids } } });
    });

    it("refuse (409) si une notion du contenu existe déjà, sans rien décaler ni créer", async () => {
        mockPrisma.notion.count.mockResolvedValue(1);

        const res = await post(PART);

        expect(res.status).toBe(409);
        expect(helpers.renumberPartsAfterUpdate).not.toHaveBeenCalled();
        expect(mockPrisma.part.create).not.toHaveBeenCalled();
    });

    it.each([
        ["deux notions", (n: typeof PART_SNAPSHOT) => { n.chapters[0].paragraphs[0].notions[1].notion_id = NOTION_1; }],
        ["un paragraphe et une notion", (n: typeof PART_SNAPSHOT) => { n.chapters[0].paragraphs[0].para_id = NOTION_1; }],
        ["casse différente", (n: typeof PART_SNAPSHOT) => { n.chapters[0].paragraphs[0].notions[1].notion_id = NOTION_1.toUpperCase(); }],
    ])("refuse (409) une copie dont un identifiant est en double (%s), sans interroger la base", async (_cas, alter) => {
        const snapshot = structuredClone(PART_SNAPSHOT);
        alter(snapshot);
        givenTrash("part", snapshot);

        const res = await post(PART);

        expect(res.status).toBe(409);
        expect(mockPrisma.notion.count).not.toHaveBeenCalled();
        expect(mockPrisma.part.create).not.toHaveBeenCalled();
    });

    it("garde l'auteur d'origine de chaque élément restauré", async () => {
        const snapshot = structuredClone(PART_SNAPSHOT);
        snapshot.chapters[0].paragraphs[0].notions[0].owner_id = AUTHOR;
        snapshot.chapters[0].paragraphs[0].notions[1].owner_id = STRANGER;
        givenTrash("part", snapshot);

        await post(PART);

        const data = mockPrisma.part.create.mock.calls[0][0].data;
        const [notionA, notionB] = data.chapters.create[0].paragraphs.create[0].notions.create;
        expect(data.owner).toEqual({ connect: { user_id: USER } });
        expect(notionA.owner).toEqual({ connect: { user_id: AUTHOR } });
        expect(notionB.owner).toEqual({ connect: { user_id: USER } }); // auteur qui n'est plus membre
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

    it("refuse un identifiant mal formé (400)", async () => {
        expect((await post("pas-un-id")).status).toBe(400);
        expect(trash.findInTrash).not.toHaveBeenCalled();
    });

    it("refuse si le projet n'est pas accessible (404)", async () => {
        mockPrisma.project.findMany.mockResolvedValue([]);
        givenTrash("notion", NOTION_SNAPSHOT);
        expect((await post()).status).toBe(404);
    });

    it("refuse (403) à un invité en lecture seule, sans rien recréer", async () => {
        mockPrisma.project.findMany.mockResolvedValue([
            { pr_id: MY_PROJECT, owner_id: "proprietaire", invitations: [{ guest_id: USER, role: "VIEWER" }] },
        ]);
        givenParentParagraph(MY_PROJECT);
        givenTrash("notion", NOTION_SNAPSHOT);
        const res = await post();
        expect(res.status).toBe(403);
        expect(mockPrisma.notion.create).not.toHaveBeenCalled();
        expect(trash.removeFromTrash).not.toHaveBeenCalled();
    });

    it("refuse (403) à un invité COMMENTATOR, sans rien recréer", async () => {
        mockPrisma.project.findMany.mockResolvedValue([
            { pr_id: MY_PROJECT, owner_id: "proprietaire", invitations: [{ guest_id: USER, role: "COMMENTATOR" }] },
        ]);
        givenParentParagraph(MY_PROJECT);
        givenTrash("notion", NOTION_SNAPSHOT);
        const res = await post();
        expect(res.status).toBe(403);
        expect(mockPrisma.notion.create).not.toHaveBeenCalled();
        expect(trash.removeFromTrash).not.toHaveBeenCalled();
    });

    it("refuse de restaurer sous un parent qui n'est plus dans le projet (404)", async () => {
        givenParentParagraph(FOREIGN_PROJECT); // le paragraphe a changé de projet entre-temps
        givenTrash("notion", NOTION_SNAPSHOT);
        const res = await post();
        expect(res.status).toBe(404);
        expect(mockPrisma.notion.create).not.toHaveBeenCalled();
        expect(helpers.renumberNotionsAfterUpdate).not.toHaveBeenCalled();
    });

    it("refuse si le parent a lui aussi été supprimé (404)", async () => {
        givenTrash("notion", NOTION_SNAPSHOT);
        expect((await post()).status).toBe(404);
    });

    it("signale (500) une copie illisible sans rien créer", async () => {
        givenParentParagraph(MY_PROJECT);
        givenTrash("notion", { notion_id: NOTION });
        const res = await post();
        expect(res.status).toBe(500);
        expect(mockPrisma.notion.create).not.toHaveBeenCalled();
    });
});
