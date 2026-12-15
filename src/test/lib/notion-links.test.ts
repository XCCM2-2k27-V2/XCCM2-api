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
    linksBetweenNotions,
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

/** Notions du projet telles que la base les renvoie (le contenu fait foi). */
const notion = (notion_id: string, notion_name: string, notion_content = "<p></p>") =>
    ({ notion_id, notion_name, notion_content });

describe("getNotionMentions", () => {
    it("lit les mentions (rompues comprises) et les notions qui mentionnent dans le contenu", async () => {
        mockPrisma.notion.findMany.mockResolvedValue([
            notion(SRC, "Source", `<p>${mention(A)} ${mention(B)}</p>`), // B n'existe plus
            notion(A, "Récursivité"),
            notion(C, "Pile", `<p>${mention(SRC)}</p>`),
        ]);

        const result = await getNotionMentions(SRC, PROJECT);

        expect(result).toEqual({
            mentions: [
                { notion_id: A, notion_name: "Récursivité", broken: false },
                { notion_id: B, notion_name: null, broken: true },
            ],
            mentioned_by: [{ notion_id: C, notion_name: "Pile" }],
        });
        // L'index NotionLink n'est plus lu : il pouvait être en retard sur le contenu
        expect(mockPrisma.notionLink.findMany).not.toHaveBeenCalled();
    });

    it("ne lit que les notions du projet", async () => {
        await getNotionMentions(SRC, PROJECT);

        expect(mockPrisma.notion.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { paragraph: { chapter: { part: { parent_pr: PROJECT } } } },
        }));
    });

    it("ignore une notion qui se mentionne elle-même", async () => {
        mockPrisma.notion.findMany.mockResolvedValue([notion(SRC, "Source", mention(SRC))]);
        expect(await getNotionMentions(SRC, PROJECT)).toEqual({ mentions: [], mentioned_by: [] });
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
        mockPrisma.notion.findMany.mockResolvedValue([
            notion(A, "Supprimée"),
            notion(B, "Supprimée aussi", mention(A)), // B est aussi supprimée : ignorée
            notion(C, "Pile", `<p>${mention(A)} ${mention(B)} ${mention(SRC)}</p>`),
            notion(SRC, "Sans lien"),
        ]);

        const result = await findMentionsBrokenByDeletion([A, B], PROJECT);

        expect(result).toEqual([{ notion_id: C, notion_name: "Pile", broken_target_ids: [A, B] }]);
        expect(mockPrisma.notionLink.findMany).not.toHaveBeenCalled();
    });

    it("ne fait aucune requête sans notion supprimée", async () => {
        expect(await findMentionsBrokenByDeletion([], PROJECT)).toEqual([]);
        expect(mockPrisma.notion.findMany).not.toHaveBeenCalled();
    });
});

describe("linksBetweenNotions", () => {
    it("calcule les arêtes depuis le contenu et marque rompues celles dont la cible n'existe plus", () => {
        expect(linksBetweenNotions([
            { notion_id: A, notion_content: `<p>${mention(B)} ${mention(C)}</p>` },
            { notion_id: B, notion_content: "<p>rien</p>" },
        ])).toEqual([
            { source_id: A, target_id: B, broken: false },
            { source_id: A, target_id: C, broken: true },
        ]);
    });

    it("ignore une notion qui se mentionne elle-même", () => {
        expect(linksBetweenNotions([{ notion_id: A, notion_content: mention(A) }])).toEqual([]);
    });
});
