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

    it("écarte un passage dont le score est sous le seuil (1 mot sur 4 = 0.25)", async () => {
        prismaMock.coursePassage.findMany.mockResolvedValue([
            { notion_name: "N", para_name: "P", text: "alpha", text_norm: "alpha" },
        ]);
        const out = await searchPassages("proj1", "alpha bravo charlie delta");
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
                text_norm: "bonjour\nmonde",
                content_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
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

    it("supprime les anciens passages sans en créer quand la notion est vide", async () => {
        prismaMock.notion.findUnique.mockResolvedValue(notionFixture(""));
        await indexNotion("n1");
        expect(prismaMock.coursePassage.deleteMany).toHaveBeenCalled();
        expect(prismaMock.coursePassage.createMany.mock.calls[0][0].data).toEqual([]);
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
