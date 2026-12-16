import { describe, it, expect } from "vitest";
import { sanitizeRichHtml, sanitizeDeep, sanitizeMarketplaceContent } from "@/utils/sanitize-html";
import { createNotionSchema, updateNotionSchema, createPartSchema, updateChapterSchema } from "@/utils/validation";

const XSS = '<p>Cours</p><script>alert(1)</script><img src="x" onerror="alert(2)"><a href="javascript:alert(3)">lien</a>';

describe("sanitizeRichHtml", () => {
    it("retire scripts, attributs d'événement et liens javascript:", () => {
        const out = sanitizeRichHtml(XSS);
        expect(out).toContain("<p>Cours</p>");
        expect(out).not.toMatch(/<script|alert\(1\)|onerror|javascript:/i);
        expect(out).toContain('<img src="x" />');
        expect(out).toContain(">lien</a>");
    });

    it("retire iframes, objets, formulaires et styles", () => {
        const out = sanitizeRichHtml('<iframe src="https://evil.example"></iframe><object data="x"></object><form><input></form><style>p{}</style><p>ok</p>');
        expect(out).toBe("<p>ok</p>");
    });

    it("refuse javascript: déguisé par la casse ou des espaces", () => {
        expect(sanitizeRichHtml('<a href=" JaVaScRiPt:alert(1)">x</a>')).not.toMatch(/javascript/i);
        expect(sanitizeRichHtml('<a href="java\tscript:alert(1)">x</a>')).not.toMatch(/script:/i);
    });

    it("garde les images data: mais pas les autres data:", () => {
        expect(sanitizeRichHtml('<img src="data:image/png;base64,AAAA">')).toContain("data:image/png");
        expect(sanitizeRichHtml('<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>')).not.toContain("data:");
    });

    it("garde les blocs de l'éditeur et leurs attributs", () => {
        const html = '<div data-type="note-block" class="note-block"><div class="note-content"><p>Déf.</p></div></div>'
            + '<span data-type="math-inline" data-tex="x^2" class="math-inline"></span>'
            + '<div data-type="quiz-block" question="Q ?" options="[&quot;a&quot;]"></div>'
            + '<p style="text-align: center"><strong>a</strong> <u>b</u> <mark>c</mark></p>'
            + '<table><tbody><tr><td colspan="2">1</td></tr></tbody></table>';
        const out = sanitizeRichHtml(html);
        for (const attr of ['data-type="note-block"', 'data-tex="x^2"', 'question="Q ?"', 'style="text-align:center"', 'colspan="2"']) {
            expect(out).toContain(attr);
        }
    });

    it("protège les liens ouverts dans un nouvel onglet", () => {
        expect(sanitizeRichHtml('<a href="https://exemple.org" target="_blank">x</a>')).toContain('rel="noopener noreferrer"');
    });
});

describe("sanitizeDeep et sanitizeMarketplaceContent", () => {
    it("assainit chaque chaîne HTML d'une structure, sans toucher au reste", () => {
        const out = sanitizeDeep({ part_title: "A < B", n: 3, chapters: [{ chapter_intro: XSS }] });
        expect(out.part_title).toBe("A < B");
        expect(out.n).toBe(3);
        expect(out.chapters[0].chapter_intro).not.toMatch(/script|onerror/i);
    });

    it("garde la forme du contenu : HTML, objet ou JSON sérialisé", () => {
        expect(sanitizeMarketplaceContent(XSS)).not.toMatch(/script/i);
        const json = sanitizeMarketplaceContent(JSON.stringify({ notion_content: XSS })) as string;
        expect(JSON.parse(json).notion_content).not.toMatch(/onerror/i);
        expect(sanitizeMarketplaceContent(null)).toBeNull();
    });
});

describe("schémas de validation des granules", () => {
    it("assainissent le contenu d'une notion à la création et à la modification", () => {
        const created = createNotionSchema.parse({ notion_name: "Notion", notion_number: 1, notion_content: XSS });
        expect(created.notion_content).not.toMatch(/script|onerror|javascript:/i);
        const updated = updateNotionSchema.parse({ notion_content: XSS });
        expect(updated.notion_content).not.toMatch(/script|onerror/i);
    });

    it("assainissent les introductions de partie et de chapitre", () => {
        const part = createPartSchema.parse({ part_title: "Partie", part_number: 1, part_intro: XSS });
        expect(part.part_intro).not.toMatch(/script/i);
        const chapter = updateChapterSchema.parse({ chapter_intro: XSS });
        expect(chapter.chapter_intro).not.toMatch(/onerror/i);
    });

    it("laissent un champ facultatif absent", () => {
        expect(updateNotionSchema.parse({ notion_name: "Nom" }).notion_content).toBeUndefined();
    });
});
