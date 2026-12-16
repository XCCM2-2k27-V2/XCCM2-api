import { describe, it, expect, vi, beforeEach } from "vitest";

const prismaMock = vi.hoisted(() => ({
    notion: { findUnique: vi.fn(), findMany: vi.fn() },
    coursePassage: {
        findFirst: vi.fn(),
        deleteMany: vi.fn(),
        createMany: vi.fn(),
        findMany: vi.fn(),
    },
    $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ default: prismaMock }));

import {
    normalizeText,
    splitIntoPassages,
    extractKeywords,
    searchPassages,
    indexNotion,
    removeNotionIndex,
    indexNotionSafe,
    indexParagraphSafe,
    indexProjectSafe,
    ensureProjectIndexed,
    passagesFromSnapshot,
    searchSnapshot,
    rankPassages,
    INDEX_VERSION,
} from "@/lib/ai/retrieval";

beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockResolvedValue([]);
    prismaMock.coursePassage.findFirst.mockResolvedValue(null);
});

function notionFixture(content: string) {
    return {
        notion_name: "N1",
        notion_content: content,
        paragraph: { para_name: "P1", chapter: { part: { parent_pr: "proj1" } } },
    };
}

describe("normalizeText", () => {
    it("passe en minuscules et retire les accents", () => {
        expect(normalizeText("Éléphant À L'ÉCOLE")).toBe("elephant a l'ecole");
    });
});

describe("splitIntoPassages", () => {
    it("renvoie une liste vide pour un texte vide", () => {
        expect(splitIntoPassages("")).toEqual([]);
        expect(splitIntoPassages("  \n \n")).toEqual([]);
    });

    it("regroupe les lignes courtes dans un seul passage et ignore les lignes vides", () => {
        expect(splitIntoPassages("a\n\n  \nb\nc")).toEqual(["a\nb\nc"]);
    });

    it("sépare deux lignes qui dépassent ensemble la taille d'un passage", () => {
        const out = splitIntoPassages(`${"x".repeat(500)}\n${"y".repeat(500)}`);
        expect(out).toHaveLength(2);
        expect(out[0]).toBe("x".repeat(500));
        expect(out[1]).toBe("y".repeat(500));
    });

    it("découpe une ligne plus longue qu'un passage (2000 → 800 + 800 + 400)", () => {
        const out = splitIntoPassages("z".repeat(2000));
        expect(out.map((p) => p.length)).toEqual([800, 800, 400]);
    });
});

describe("extractKeywords", () => {
    it("retire les mots vides, les mots courts et les accents", () => {
        expect(extractKeywords("Qu'est-ce que la photosynthèse ?")).toEqual(["photosynthese"]);
    });

    it("ramène les pluriels simples au singulier", () => {
        expect(extractKeywords("les algorithmes récursifs")).toEqual(["algorithme", "recursif"]);
    });

    it("dédoublonne", () => {
        expect(extractKeywords("chat chat chat")).toEqual(["chat"]);
    });

    it("garde au plus 8 mots-clés", () => {
        const q = "alpha bravo charlie delta echo foxtrot golf hotel india juliet";
        expect(extractKeywords(q)).toHaveLength(8);
    });

    it("ne garde aucun mot-clé dans les relances de conversation (jamais refusées)", () => {
        for (const q of [
            "Je ne comprends pas",
            "Et pourquoi ?",
            "Tu peux me donner un exemple ?",
            "Peux-tu reformuler plus simplement ?",
            "Je n'ai pas compris, explique encore",
        ]) {
            expect(extractKeywords(q)).toEqual([]);
        }
    });

    it("garde le sujet d'une relance qui en contient un", () => {
        expect(extractKeywords("Donne un exemple de pile")).toEqual(["pile"]);
    });

    it("renvoie une liste vide quand il ne reste que des mots vides ou courts", () => {
        expect(extractKeywords("ok merci de la")).toEqual([]);
        expect(extractKeywords("le la de ?")).toEqual([]);
    });
});

describe("searchPassages", () => {
    it("ne touche pas à la base quand la question n'a aucun mot-clé", async () => {
        const out = await searchPassages("proj1", "le la de ?");
        expect(out).toEqual([]);
        expect(prismaMock.coursePassage.findMany).not.toHaveBeenCalled();
    });

    it("filtre par projet et cherche chaque mot-clé dans text_norm", async () => {
        prismaMock.coursePassage.findMany.mockResolvedValue([]);
        await searchPassages("proj1", "photosynthèse chlorophylle");
        expect(prismaMock.coursePassage.findMany).toHaveBeenCalledWith({
            where: {
                project_id: "proj1",
                OR: [
                    { text_norm: { contains: "photosynthese" } },
                    { text_norm: { contains: "chlorophylle" } },
                ],
            },
            take: 60,
        });
    });

    it("calcule le score, écarte les passages sans mot-clé, trie et limite à k", async () => {
        const row = (text_norm: string, name: string) => ({
            notion_name: name,
            para_name: "P1",
            text: text_norm,
            text_norm,
        });
        prismaMock.coursePassage.findMany.mockResolvedValue([
            row("la lumiere", "faible"),
            row("rien a voir", "nul"),
            row("la photosynthese et la chlorophylle et la lumiere", "complet"),
            row("photosynthese chlorophylle", "moyen"),
        ]);

        const out = await searchPassages("proj1", "photosynthèse chlorophylle lumière", 2);
        expect(out.map((p) => p.notionName)).toEqual(["complet", "moyen"]);
        expect(out[0].score).toBe(1);
        expect(out[1].score).toBeCloseTo(2 / 3);
    });

    it("garde un passage qui contient 1 mot-clé sur 5 (seuil 0.2)", async () => {
        prismaMock.coursePassage.findMany.mockResolvedValue([
            { notion_name: "N", para_name: "P", text: "alpha", text_norm: "alpha" },
        ]);
        const out = await searchPassages("proj1", "alpha bravo charlie delta echo");
        expect(out).toHaveLength(1);
        expect(out[0].score).toBeCloseTo(0.2);
    });

    it("écarte un passage sous le seuil (1 mot sur 6)", async () => {
        prismaMock.coursePassage.findMany.mockResolvedValue([
            { notion_name: "N", para_name: "P", text: "alpha", text_norm: "alpha" },
        ]);
        const out = await searchPassages("proj1", "alpha bravo charlie delta echo foxtrot");
        expect(out).toEqual([]);
    });
});

describe("indexNotion", () => {
    it("ne fait rien si la notion n'existe pas", async () => {
        prismaMock.notion.findUnique.mockResolvedValue(null);
        await indexNotion("n1");
        expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("remplace les anciens passages par les nouveaux, avec noms et texte normalisé", async () => {
        prismaMock.notion.findUnique.mockResolvedValue(
            notionFixture("<p>Bonjour</p><p>Monde</p>")
        );
        await indexNotion("n1");

        expect(prismaMock.coursePassage.deleteMany).toHaveBeenCalledWith({
            where: { notion_id: "n1" },
        });
        const { data } = prismaMock.coursePassage.createMany.mock.calls[0][0];
        expect(data).toHaveLength(1);
        expect(data[0]).toEqual(
            expect.objectContaining({
                project_id: "proj1",
                notion_id: "n1",
                notion_name: "N1",
                para_name: "P1",
                position: 0,
                text: "Bonjour\nMonde",
                // noms de la notion et du paragraphe inclus : cherchables
                text_norm: "n1\np1\nbonjour\nmonde",
                content_hash: expect.stringMatching(new RegExp(`^${INDEX_VERSION}:[a-f0-9]{64}$`)),
            })
        );
        expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    });

    it("n'écrit rien quand le contenu est identique (même hash)", async () => {
        prismaMock.notion.findUnique.mockResolvedValue(notionFixture("<p>Bonjour</p>"));
        await indexNotion("n1");
        const hash = prismaMock.coursePassage.createMany.mock.calls[0][0].data[0].content_hash;

        prismaMock.$transaction.mockClear();
        prismaMock.coursePassage.findFirst.mockResolvedValue({ content_hash: hash });
        await indexNotion("n1");
        expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("indexe une notion vide par son seul nom (passage vide)", async () => {
        prismaMock.notion.findUnique.mockResolvedValue(notionFixture(""));
        await indexNotion("n1");
        expect(prismaMock.coursePassage.deleteMany).toHaveBeenCalled();
        const { data } = prismaMock.coursePassage.createMany.mock.calls[0][0];
        expect(data).toHaveLength(1);
        expect(data[0]).toEqual(expect.objectContaining({ text: "", text_norm: "n1\np1\n" }));
    });
});

describe("removeNotionIndex", () => {
    it("supprime tous les passages de la notion", async () => {
        await removeNotionIndex("n1");
        expect(prismaMock.coursePassage.deleteMany).toHaveBeenCalledWith({
            where: { notion_id: "n1" },
        });
    });
});

describe("indexNotionSafe", () => {
    it("n'interrompt pas l'appelant quand l'indexation échoue", async () => {
        const spy = vi.spyOn(console, "error").mockImplementation(() => {});
        prismaMock.notion.findUnique.mockRejectedValue(new Error("db down"));
        await expect(indexNotionSafe("n1")).resolves.toBeUndefined();
        expect(spy).toHaveBeenCalled();
        spy.mockRestore();
    });
});

describe("indexParagraphSafe", () => {
    it("réindexe chaque notion du paragraphe", async () => {
        prismaMock.notion.findMany.mockResolvedValue([{ notion_id: "n1" }, { notion_id: "n2" }]);
        prismaMock.notion.findUnique.mockResolvedValue(notionFixture("<p>Texte</p>"));
        await indexParagraphSafe("para1");
        expect(prismaMock.notion.findMany).toHaveBeenCalledWith({
            where: { parent_para: "para1" },
            select: { notion_id: true },
        });
        expect(prismaMock.notion.findUnique).toHaveBeenCalledTimes(2);
    });

    it("n'interrompt pas l'appelant en cas d'erreur", async () => {
        const spy = vi.spyOn(console, "error").mockImplementation(() => {});
        prismaMock.notion.findMany.mockRejectedValue(new Error("db down"));
        await expect(indexParagraphSafe("para1")).resolves.toBeUndefined();
        spy.mockRestore();
    });
});

describe("indexProjectSafe", () => {
    it("réindexe les notions du projet et retire les passages des notions disparues", async () => {
        prismaMock.notion.findMany.mockResolvedValue([{ notion_id: "n1" }, { notion_id: "n2" }]);
        prismaMock.notion.findUnique.mockResolvedValue(notionFixture("<p>Texte</p>"));
        await indexProjectSafe("proj1");

        expect(prismaMock.notion.findMany).toHaveBeenCalledWith({
            where: { paragraph: { chapter: { part: { parent_pr: "proj1" } } } },
            select: { notion_id: true },
        });
        expect(prismaMock.notion.findUnique).toHaveBeenCalledTimes(2);
        expect(prismaMock.coursePassage.deleteMany).toHaveBeenCalledWith({
            where: { project_id: "proj1", notion_id: { notIn: ["n1", "n2"] } },
        });
    });

    it("n'interrompt pas l'appelant en cas d'erreur", async () => {
        const spy = vi.spyOn(console, "error").mockImplementation(() => {});
        prismaMock.notion.findMany.mockRejectedValue(new Error("db down"));
        await expect(indexProjectSafe("proj1")).resolves.toBeUndefined();
        spy.mockRestore();
    });
});

describe("recherche en début de mot", () => {
    const row = (text: string) => ({ notion_name: "N", para_name: "P", text, text_norm: text });

    it("trouve un mot-clé au début d'un mot, pluriel compris", () => {
        expect(rankPassages([row("les piles et files")], ["pile"])).toHaveLength(1);
    });

    it("ne trouve pas un mot-clé au milieu d'un mot (coupe / découpe, cher / recherche)", () => {
        expect(rankPassages([row("le tri decoupe le tableau")], ["coupe"])).toEqual([]);
        expect(rankPassages([row("arbre binaire de recherche")], ["cher"])).toEqual([]);
    });
});

describe("recherche dans les noms", () => {
    it("« Qu'est-ce qu'une pile ? » trouve la notion « Pile » même si le texte ne dit pas « pile »", () => {
        const rows = [
            { notion_name: "Pile", para_name: "Structures", text: "Dernier entré, premier sorti.",
              text_norm: "pile\nstructures\ndernier entre, premier sorti." },
            { notion_name: "File", para_name: "Structures", text: "Premier entré, premier sorti.",
              text_norm: "file\nstructures\npremier entre, premier sorti." },
        ];
        const out = rankPassages(rows, ["pile"]);
        expect(out.map((p) => p.notionName)).toEqual(["Pile"]);
    });
});

describe("ensureProjectIndexed", () => {
    it("ne réindexe rien quand toutes les notions sont au format courant", async () => {
        prismaMock.notion.findMany.mockResolvedValue([{ notion_id: "n1" }, { notion_id: "n2" }]);
        prismaMock.coursePassage.findMany.mockResolvedValue([{ notion_id: "n1" }, { notion_id: "n2" }]);
        expect(await ensureProjectIndexed("proj1")).toBe(true);
        expect(prismaMock.coursePassage.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { project_id: "proj1", content_hash: { startsWith: `${INDEX_VERSION}:` } },
        }));
        expect(prismaMock.notion.findUnique).not.toHaveBeenCalled();
    });

    it("complète un cours indexé en partie : seules les notions manquantes sont indexées", async () => {
        prismaMock.notion.findMany.mockResolvedValue([{ notion_id: "n1" }, { notion_id: "n2" }, { notion_id: "n3" }]);
        prismaMock.coursePassage.findMany.mockResolvedValue([{ notion_id: "n1" }]);
        prismaMock.notion.findUnique.mockResolvedValue(notionFixture("<p>Une file</p>"));
        prismaMock.coursePassage.findFirst
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ passage_id: "x" });
        expect(await ensureProjectIndexed("proj1")).toBe(true);
        expect(prismaMock.notion.findUnique.mock.calls.map(([a]) => a.where.notion_id)).toEqual(["n2", "n3"]);
        expect(prismaMock.coursePassage.createMany).toHaveBeenCalledTimes(2);
    });

    it("indexe à la volée un cours existant jamais indexé", async () => {
        prismaMock.notion.findMany.mockResolvedValue([{ notion_id: "n1" }]);
        prismaMock.coursePassage.findMany.mockResolvedValue([]);
        prismaMock.coursePassage.findFirst
            .mockResolvedValueOnce(null) // indexNotion : pas d'ancien hash
            .mockResolvedValueOnce({ passage_id: "x" }); // après indexation
        prismaMock.notion.findUnique.mockResolvedValue(notionFixture("<p>Une pile</p>"));
        expect(await ensureProjectIndexed("proj1")).toBe(true);
        expect(prismaMock.coursePassage.createMany).toHaveBeenCalledTimes(1);
    });

    it("renvoie false pour un cours sans notion", async () => {
        prismaMock.notion.findMany.mockResolvedValue([]);
        prismaMock.coursePassage.findMany.mockResolvedValue([]);
        expect(await ensureProjectIndexed("proj1")).toBe(false);
    });
});

describe("document publié figé (snapshot)", () => {
    const snapshot = [
        {
            chapters: [
                {
                    paragraphs: [
                        {
                            para_name: "Structures",
                            notions: [
                                { notion_name: "Pile", notion_content: "<p>Dernier entré, premier sorti.</p>" },
                                { notion_name: "Vide", notion_content: "" },
                            ],
                        },
                    ],
                },
            ],
        },
    ];

    it("transforme le snapshot en passages avec noms", () => {
        const rows = passagesFromSnapshot(snapshot);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toEqual({
            notion_name: "Pile",
            para_name: "Structures",
            text: "Dernier entré, premier sorti.",
            text_norm: "pile\nstructures\ndernier entre, premier sorti.",
        });
    });

    it("cherche uniquement dans le contenu publié", () => {
        expect(searchSnapshot(snapshot, "Qu'est-ce qu'une pile ?").map((p) => p.notionName)).toEqual(["Pile"]);
        expect(searchSnapshot(snapshot, "Explique les graphes")).toEqual([]);
        expect(prismaMock.coursePassage.findMany).not.toHaveBeenCalled();
    });

    it("ignore une structure invalide", () => {
        expect(passagesFromSnapshot(null)).toEqual([]);
        expect(passagesFromSnapshot([{ chapters: "x" }])).toEqual([]);
    });
});
