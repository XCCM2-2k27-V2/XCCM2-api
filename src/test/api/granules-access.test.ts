/**
 * Contrôle d'accès de la route granules/[id] (PATCH, DELETE, GET).
 *
 * Faille corrigée : la route vérifiait l'accès au projet de l'URL, mais pas que le
 * granule lui appartenait. Un utilisateur ayant accès à un projet pouvait modifier
 * ou supprimer un granule de n'importe quel autre projet en connaissant son identifiant.
 *
 * Un invité en lecture seule (rôle VIEWER) ne peut ni modifier ni supprimer, et le
 * HTML reçu est assaini avant enregistrement.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        project: { findMany: vi.fn() },
        part: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
        chapter: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
        paragraph: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
        notion: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
        granuleRevision: { findFirst: vi.fn(), create: vi.fn(), count: vi.fn() },
    },
}));

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/lib/notion-links", () => ({
    syncNotionLinks: vi.fn(),
    getNotionMentions: vi.fn().mockResolvedValue({ mentions: [], mentioned_by: [] }),
    notionIdsUnderGranule: vi.fn().mockResolvedValue([]),
    findMentionsBrokenByDeletion: vi.fn().mockResolvedValue([]),
}));
const { mockTrash } = vi.hoisted(() => ({
    mockTrash: { moveToTrash: vi.fn(), purgeExpiredTrash: vi.fn(), findInTrash: vi.fn(), removeFromTrash: vi.fn(),
        withGranuleLock: (_id: string, task: () => Promise<unknown>) => task() },
}));
vi.mock("@/lib/granule-trash", () => mockTrash);
vi.mock("@/services/cache-service", () => ({ cacheService: { invalidateProjectStructure: vi.fn() } }));
vi.mock("@/services/realtime-service", () => ({ realtimeService: { broadcastStructureChange: vi.fn() } }));
vi.mock("@/utils/granule-helpers", () => ({
    renumberPartsAfterDelete: vi.fn(),
    renumberChaptersAfterDelete: vi.fn(),
    renumberParagraphsAfterDelete: vi.fn(),
    renumberNotionsAfterDelete: vi.fn(),
}));

import { GET, PATCH, DELETE } from "@/app/api/projects/[pr_name]/granules/[id]/route";

const USER = "u1";
const MY_PROJECT = "111111111111111111111111";
const MY_OTHER_PROJECT = "222222222222222222222222"; // homonyme où l'utilisateur est invité
const FOREIGN_PROJECT = "999999999999999999999999"; // projet auquel il n'a pas accès
const GRANULE_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";

type Kind = "part" | "chapter" | "paragraph" | "notion";

/** Le granule GRANULE_ID est de type `kind` et appartient au projet `projectId`. */
function givenGranule(kind: Kind, projectId: string) {
    const records = {
        part: { part_id: GRANULE_ID, part_number: 1, parent_pr: projectId },
        chapter: { chapter_id: GRANULE_ID, chapter_number: 1, parent_part: "part-1" },
        paragraph: { para_id: GRANULE_ID, para_number: 1, parent_chapter: "chap-1" },
        notion: { notion_id: GRANULE_ID, notion_name: "N", notion_number: 1, parent_para: "para-1", notion_content: "", notion_ydoc: Buffer.from([1]) },
    };
    // Remontée vers le projet : findUnique avec `select` sur le parent direct
    const parentChain = {
        part: { parent_pr: projectId },
        chapter: { part: { parent_pr: projectId } },
        paragraph: { chapter: { part: { parent_pr: projectId } } },
    };
    for (const model of ["part", "chapter", "paragraph", "notion"] as const) {
        mockPrisma[model].findUnique.mockImplementation(({ select }: { select?: object }) => {
            if (select) return Promise.resolve(parentChain[model as keyof typeof parentChain] ?? null);
            return Promise.resolve(model === kind ? records[kind] : null);
        });
        mockPrisma[model].update.mockResolvedValue({});
        mockPrisma[model].delete.mockResolvedValue({});
    }
}

function request(method: string, body?: object) {
    return new NextRequest(`http://localhost:3001/api/projects/demo/granules/${GRANULE_ID}`, {
        method,
        headers: { "Content-Type": "application/json", "x-user-id": USER },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });
}
const params = (id = GRANULE_ID) => ({ params: Promise.resolve({ pr_name: "demo", id }) });

const KINDS: Kind[] = ["part", "chapter", "paragraph", "notion"];
const PATCH_BODY: Record<Kind, object> = {
    part: { part_title: "x" },
    chapter: { chapter_title: "x" },
    paragraph: { para_name: "x" },
    notion: { notion_name: "x" },
};

beforeEach(() => {
    vi.clearAllMocks();
    mockTrash.moveToTrash.mockResolvedValue(undefined);
    mockTrash.purgeExpiredTrash.mockResolvedValue(undefined);
    mockPrisma.project.findMany.mockResolvedValue([{ pr_id: MY_PROJECT, owner_id: USER, invitations: [] }]);
    mockPrisma.granuleRevision.findFirst.mockResolvedValue(null);
    mockPrisma.granuleRevision.create.mockResolvedValue({});
    mockPrisma.granuleRevision.count.mockResolvedValue(1);
});

describe.each(KINDS)("granule de type %s", (kind) => {
    it("PATCH refuse (404) un granule d'un autre projet et ne modifie rien", async () => {
        givenGranule(kind, FOREIGN_PROJECT);

        const res = await PATCH(request("PATCH", PATCH_BODY[kind]), params());

        expect(res.status).toBe(404);
        expect(mockPrisma[kind].update).not.toHaveBeenCalled();
    });

    it("DELETE refuse (404) un granule d'un autre projet et ne supprime rien", async () => {
        givenGranule(kind, FOREIGN_PROJECT);

        const res = await DELETE(request("DELETE"), params());

        expect(res.status).toBe(404);
        expect(mockPrisma[kind].delete).not.toHaveBeenCalled();
        expect(mockTrash.moveToTrash).not.toHaveBeenCalled(); // rien n'est copié non plus
    });

    it("PATCH et DELETE acceptent un granule du projet", async () => {
        givenGranule(kind, MY_PROJECT);

        expect((await PATCH(request("PATCH", PATCH_BODY[kind]), params())).status).toBe(200);
        expect((await DELETE(request("DELETE"), params())).status).toBe(200);
        expect(mockPrisma[kind].delete).toHaveBeenCalled();
    });
});

describe("cas particuliers", () => {
    it("accepte un granule d'un projet homonyme où l'utilisateur est invité", async () => {
        mockPrisma.project.findMany.mockResolvedValue([
            { pr_id: MY_PROJECT, owner_id: USER, invitations: [] },
            { pr_id: MY_OTHER_PROJECT, owner_id: "autre", invitations: [{ role: "EDITOR" }] },
        ]);
        givenGranule("notion", MY_OTHER_PROJECT);

        const res = await PATCH(request("PATCH", { notion_name: "x" }), params());

        expect(res.status).toBe(200);
    });

    it("répond 404 (et non 500) pour un identifiant mal formé", async () => {
        const res = await DELETE(request("DELETE"), params("pas-un-id"));

        expect(res.status).toBe(404);
        expect(mockPrisma.part.findUnique).not.toHaveBeenCalled();
    });

    it("répond 404 « Projet non trouvé » sans projet accessible", async () => {
        mockPrisma.project.findMany.mockResolvedValue([]);

        const res = await PATCH(request("PATCH", { notion_name: "x" }), params());

        expect(res.status).toBe(404);
        expect((await res.json()).message).toMatch(/Projet/);
    });

    it("GET refuse une notion d'un autre projet", async () => {
        givenGranule("notion", FOREIGN_PROJECT);
        expect((await GET(request("GET"), params())).status).toBe(404);
    });

    it("GET refuse un granule qui n'est pas une notion", async () => {
        givenGranule("chapter", MY_PROJECT);
        expect((await GET(request("GET"), params())).status).toBe(404);
    });
});

describe("invité en lecture seule (VIEWER)", () => {
    beforeEach(() => {
        mockPrisma.project.findMany.mockResolvedValue([
            { pr_id: MY_PROJECT, owner_id: "proprietaire", invitations: [{ role: "VIEWER" }] },
        ]);
    });

    it("PATCH est refusé (403) et rien n'est modifié", async () => {
        givenGranule("notion", MY_PROJECT);

        const res = await PATCH(request("PATCH", { notion_content: "<p>texte</p>" }), params());

        expect(res.status).toBe(403);
        expect((await res.json()).message).toMatch(/lecture seule/);
        expect(mockPrisma.notion.update).not.toHaveBeenCalled();
    });

    it("DELETE est refusé (403) et rien n'est supprimé ni copié", async () => {
        givenGranule("part", MY_PROJECT);

        const res = await DELETE(request("DELETE"), params());

        expect(res.status).toBe(403);
        expect(mockPrisma.part.delete).not.toHaveBeenCalled();
        expect(mockTrash.moveToTrash).not.toHaveBeenCalled();
    });

    it("GET (lecture des mentions) reste permis", async () => {
        givenGranule("notion", MY_PROJECT);
        expect((await GET(request("GET"), params())).status).toBe(200);
    });

    it("un invité EDITOR peut modifier", async () => {
        mockPrisma.project.findMany.mockResolvedValue([
            { pr_id: MY_PROJECT, owner_id: "proprietaire", invitations: [{ role: "EDITOR" }] },
        ]);
        givenGranule("notion", MY_PROJECT);
        expect((await PATCH(request("PATCH", { notion_name: "x" }), params())).status).toBe(200);
    });
});

describe("invité COMMENTATOR (commentaires seulement)", () => {
    beforeEach(() => {
        mockPrisma.project.findMany.mockResolvedValue([
            { pr_id: MY_PROJECT, owner_id: "proprietaire", invitations: [{ role: "COMMENTATOR" }] },
        ]);
    });

    it("PATCH est refusé (403) et rien n'est modifié", async () => {
        givenGranule("notion", MY_PROJECT);
        const res = await PATCH(request("PATCH", { notion_content: "<p>texte</p>" }), params());
        expect(res.status).toBe(403);
        expect(mockPrisma.notion.update).not.toHaveBeenCalled();
    });

    it("DELETE est refusé (403) et rien n'est supprimé ni copié", async () => {
        givenGranule("chapter", MY_PROJECT);
        const res = await DELETE(request("DELETE"), params());
        expect(res.status).toBe(403);
        expect(mockPrisma.chapter.delete).not.toHaveBeenCalled();
        expect(mockTrash.moveToTrash).not.toHaveBeenCalled();
    });
});

describe("assainissement du HTML (faille XSS stockée)", () => {
    it.each([
        ["part", "part_intro"],
        ["chapter", "chapter_intro"],
        ["paragraph", "para_intro"],
        ["notion", "notion_content"],
    ] as const)("%s : %s est assaini avant enregistrement", async (kind, field) => {
        givenGranule(kind, MY_PROJECT);
        const html = '<p>ok</p><img src="x" onerror="alert(1)"><script>alert(2)</script>'
            + '<a data-type="notion-mention" data-reference-id="n1" href="#n1">N</a>';

        const res = await PATCH(request("PATCH", { [field]: html }), params());

        expect(res.status).toBe(200);
        const saved = mockPrisma[kind].update.mock.calls[0][0].data[field] as string;
        expect(saved).not.toMatch(/onerror|<script/);
        expect(saved).toContain("<p>ok</p>");
        // Les mentions de notions de l'éditeur sont conservées
        expect(saved).toContain('data-type="notion-mention"');
        expect(saved).toContain('data-reference-id="n1"');
    });
});
