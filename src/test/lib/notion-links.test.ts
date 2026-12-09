import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        notionLink: {
            findMany: vi.fn(),
            deleteMany: vi.fn(),
            createMany: vi.fn(),
        },
        notion: {
            findMany: vi.fn(),
        },
    },
}));

vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));

import {
    extractMentionedNotionIds,
    syncNotionLinks,
    getNotionMentions,
    notionIdsUnderGranule,
    findMentionsBrokenByDeletion,
    getProjectLinks,
} from "@/lib/notion-links";

// Identifiants au format ObjectId (24 caractères hexadécimaux)
const A = "aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "bbbbbbbbbbbbbbbbbbbbbbbb";
const C = "cccccccccccccccccccccccc";
const SRC = "111111111111111111111111";
const PROJECT = "999999999999999999999999";

const mention = (id: string, label = "Notion") =>
    `<a data-type="notion-mention" data-reference-id="${id}" href="#${id}" class="notion-mention-link">${label}</a>`;

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.notionLink.findMany.mockResolvedValue([]);
    mockPrisma.notionLink.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.notionLink.createMany.mockResolvedValue({ count: 0 });
    mockPrisma.notion.findMany.mockResolvedValue([]);
});

describe("extractMentionedNotionIds", () => {
    it("lit les mentions dans l'ordre, sans doublon", () => {
        const html = `<p>Voir ${mention(A)}, ${mention(B)} et encore ${mention(A)}.</p>`;
        expect(extractMentionedNotionIds(html)).toEqual([A, B]);
    });

    it("accepte n'importe quel ordre d'attributs et les guillemets simples", () => {
        const html = `<a class='notion-mention-link' href='#x' data-reference-id='${B}' data-type='notion-mention'>B</a>`;
        expect(extractMentionedNotionIds(html)).toEqual([B]);
    });

    it("ignore les liens ordinaires et les identifiants invalides", () => {
        const html = `<a href="https://exemple.org" data-reference-id="${A}">lien</a>`
            + `<a data-type="notion-mention" data-reference-id="pas-un-id">x</a>`
            + `<a data-type="notion-mention">sans cible</a>`;
        expect(extractMentionedNotionIds(html)).toEqual([]);
    });

    it("ne confond pas data-type avec un attribut qui le contient", () => {
        const html = `<a data-type-old="notion-mention" data-reference-id="${A}">x</a>`;
        expect(extractMentionedNotionIds(html)).toEqual([]);
    });

    it.each([null, undefined, ""])("renvoie une liste vide pour %j", (html) => {
        expect(extractMentionedNotionIds(html)).toEqual([]);
    });
});

describe("syncNotionLinks", () => {
    it("crée les liens nouveaux et supprime ceux qui ont disparu du texte", async () => {
        mockPrisma.notionLink.findMany.mockResolvedValue([
            { link_id: "l-a", target_id: A }, // toujours mentionnée
            { link_id: "l-c", target_id: C }, // retirée du texte
        ]);

        await syncNotionLinks(SRC, PROJECT, `<p>${mention(A)} ${mention(B)}</p>`);

        expect(mockPrisma.notionLink.deleteMany).toHaveBeenCalledWith({ where: { link_id: { in: ["l-c"] } } });
        expect(mockPrisma.notionLink.createMany).toHaveBeenCalledWith({
            data: [{ source_id: SRC, target_id: B, project_id: PROJECT }],
        });
    });

    it("ne touche à rien quand les liens sont déjà à jour", async () => {
        mockPrisma.notionLink.findMany.mockResolvedValue([{ link_id: "l-a", target_id: A }]);

        await syncNotionLinks(SRC, PROJECT, mention(A));

        expect(mockPrisma.notionLink.deleteMany).not.toHaveBeenCalled();
        expect(mockPrisma.notionLink.createMany).not.toHaveBeenCalled();
    });

    it("ignore une notion qui se mentionne elle-même", async () => {
        await syncNotionLinks(SRC, PROJECT, mention(SRC));
        expect(mockPrisma.notionLink.createMany).not.toHaveBeenCalled();
    });

    it("tolère un lien créé en même temps par un autre enregistrement", async () => {
        mockPrisma.notionLink.createMany.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
        await expect(syncNotionLinks(SRC, PROJECT, mention(A))).resolves.toBeUndefined();
    });

    it("laisse remonter les autres erreurs", async () => {
        mockPrisma.notionLink.createMany.mockRejectedValue(new Error("base indisponible"));
        await expect(syncNotionLinks(SRC, PROJECT, mention(A))).rejects.toThrow("base indisponible");
    });
});

describe("getNotionMentions", () => {
    it("renvoie les mentions (rompues comprises) et les notions qui mentionnent", async () => {
        mockPrisma.notionLink.findMany
            .mockResolvedValueOnce([{ target_id: A }, { target_id: B }]) // sortants
            .mockResolvedValueOnce([{ source_id: C }]); // entrants
        mockPrisma.notion.findMany.mockResolvedValue([
            { notion_id: A, notion_name: "Récursivité" },
            { notion_id: C, notion_name: "Pile" },
        ]);

        const result = await getNotionMentions(SRC, PROJECT);

        expect(result).toEqual({
            mentions: [
                { notion_id: A, notion_name: "Récursivité", broken: false },
                { notion_id: B, notion_name: null, broken: true },
            ],
            mentioned_by: [{ notion_id: C, notion_name: "Pile" }],
        });
    });

    it("ne résout les noms qu'à l'intérieur du projet", async () => {
        mockPrisma.notionLink.findMany.mockResolvedValueOnce([{ target_id: A }]).mockResolvedValueOnce([]);

        await getNotionMentions(SRC, PROJECT);

        expect(mockPrisma.notion.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ paragraph: { chapter: { part: { parent_pr: PROJECT } } } }),
        }));
    });

    it("n'interroge pas les notions quand il n'y a aucun lien", async () => {
        const result = await getNotionMentions(SRC, PROJECT);

        expect(result).toEqual({ mentions: [], mentioned_by: [] });
        expect(mockPrisma.notion.findMany).not.toHaveBeenCalled();
    });
});

describe("notionIdsUnderGranule", () => {
    it.each([
        ["notion", { notion_id: A }],
        ["paragraph", { parent_para: A }],
        ["chapter", { paragraph: { parent_chapter: A } }],
        ["part", { paragraph: { chapter: { parent_part: A } } }],
    ] as const)("cherche les notions d'un granule de type %s", async (type, where) => {
        mockPrisma.notion.findMany.mockResolvedValue([{ notion_id: B }]);

        expect(await notionIdsUnderGranule(type, A)).toEqual([B]);
        expect(mockPrisma.notion.findMany).toHaveBeenCalledWith({ where, select: { notion_id: true } });
    });
});

describe("findMentionsBrokenByDeletion", () => {
    it("liste les notions restantes dont des mentions deviennent rompues", async () => {
        mockPrisma.notionLink.findMany.mockResolvedValue([
            { source_id: C, target_id: A },
            { source_id: C, target_id: B },
            { source_id: B, target_id: A }, // B est aussi supprimée : ignorée
        ]);
        mockPrisma.notion.findMany.mockResolvedValue([{ notion_id: C, notion_name: "Pile" }]);

        const result = await findMentionsBrokenByDeletion([A, B], PROJECT);

        expect(result).toEqual([{ notion_id: C, notion_name: "Pile", broken_target_ids: [A, B] }]);
    });

    it("ne fait aucune requête sans notion supprimée", async () => {
        expect(await findMentionsBrokenByDeletion([], PROJECT)).toEqual([]);
        expect(mockPrisma.notionLink.findMany).not.toHaveBeenCalled();
    });
});

describe("getProjectLinks", () => {
    it("marque rompus les liens dont la cible n'existe plus", async () => {
        mockPrisma.notionLink.findMany.mockResolvedValue([
            { source_id: A, target_id: B },
            { source_id: A, target_id: C },
        ]);

        expect(await getProjectLinks(PROJECT, [A, B])).toEqual([
            { source_id: A, target_id: B, broken: false },
            { source_id: A, target_id: C, broken: true },
        ]);
    });

    it("écarte les liens dont la source n'est plus dans le projet", async () => {
        mockPrisma.notionLink.findMany.mockResolvedValue([{ source_id: C, target_id: A }]);
        expect(await getProjectLinks(PROJECT, [A])).toEqual([]);
    });
});
