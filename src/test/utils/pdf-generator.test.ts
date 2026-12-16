import { describe, it, expect, afterEach } from 'vitest';
import { generatePrintableHTML } from '@/utils/pdf-generator';

const RICH_HTML = `
<div data-type="note-block" data-variant="exemple" class="note-block note-block--exemple">
  <div class="note-content"><p>Un exemple concret.</p></div>
</div>
<table><tbody><tr><th>A</th></tr><tr><td>1</td></tr></tbody></table>
<figure data-type="media-block" data-media-type="video" data-caption="Démo">
  <video src="https://cdn.example.com/video.mp4" poster="https://cdn.example.com/poster.jpg"></video>
</figure>
<figure data-type="embed-block" data-provider="youtube"
        data-url="https://youtu.be/dQw4w9WgXcQ"
        data-embed-url="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ">
  <iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe>
  <figcaption>Capsule</figcaption>
</figure>
<img src="https://cdn.example.com/schema.png" data-caption="Schéma">
<div data-type="quiz-block" data-question="Capitale ?" data-options='["Paris","Lyon"]' data-correct-index="0"></div>
`;

function project() {
    return {
        pr_name: 'Projet',
        owner: { firstname: 'Ada', lastname: 'Lovelace', email: 'ada@example.com' },
        created_at: new Date('2026-01-01'),
        parts: [
            {
                part_number: 1,
                part_title: 'Partie',
                part_intro: '<p>Introduction</p>',
                chapters: [
                    {
                        chapter_number: 1,
                        chapter_title: 'Chapitre',
                        chapter_intro: '<p>Introduction du chapitre</p>',
                        paragraphs: [
                            {
                                para_number: 1,
                                para_name: 'Paragraphe',
                                para_intro: '<p>Introduction du paragraphe</p>',
                                notions: [
                                    {
                                        notion_number: 1,
                                        notion_name: 'Notion',
                                        notion_content: RICH_HTML,
                                    },
                                ],
                            },
                        ],
                    },
                ],
            },
        ],
    } as any;
}

describe('generatePrintableHTML', () => {
    it('restaure tableaux, encadrés, médias et embeds en fac-similés statiques', () => {
        const html = generatePrintableHTML(project());

        expect(html).toContain('<table');
        expect(html).toContain('Introduction du chapitre');
        expect(html).toContain('Introduction du paragraphe');
        expect(html).toContain('data-variant="exemple"');
        expect(html).toContain('note-block--exemple');
        expect(html).toContain('media-export');
        expect(html).toContain('https://cdn.example.com/video.mp4');
        expect(html).toContain('embed-export');
        expect(html).toContain('https://youtu.be/dQw4w9WgXcQ');
        expect(html).toContain('i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
        expect(html).toContain('quiz-block-export');
        expect(html).toContain('Capitale ?');

        // Aucune iframe/script ne doit subsister dans le document d'impression.
        expect(html).not.toContain('<iframe');
        expect(html).not.toContain('<script>alert');
    });

    it('inclut les styles des variantes et médias', () => {
        const html = generatePrintableHTML(project());
        expect(html).toContain('.note-block--definition');
        expect(html).toContain('.note-block--attention');
        expect(html).toContain('.media-export');
        expect(html).toContain('.embed-export');
    });
});

describe("getBrowserLaunchOptions", () => {
    const saved = process.env.PUPPETEER_EXECUTABLE_PATH;
    afterEach(() => {
        if (saved === undefined) delete process.env.PUPPETEER_EXECUTABLE_PATH;
        else process.env.PUPPETEER_EXECUTABLE_PATH = saved;
    });

    it("utilise le navigateur indiqué par PUPPETEER_EXECUTABLE_PATH", async () => {
        process.env.PUPPETEER_EXECUTABLE_PATH = "/opt/chrome/chrome";
        const { getBrowserLaunchOptions } = await import("@/utils/pdf-generator");
        await expect(getBrowserLaunchOptions()).resolves.toMatchObject({ executablePath: "/opt/chrome/chrome" });
    });

    it.runIf(process.platform === "linux" && process.arch === "x64")(
        "sous Linux, utilise le Chromium du projet (en local aussi, pas seulement en production)",
        async () => {
            delete process.env.PUPPETEER_EXECUTABLE_PATH;
            delete process.env.CHROME_PATH;
            const { getBrowserLaunchOptions } = await import("@/utils/pdf-generator");
            const options = await getBrowserLaunchOptions();
            expect(typeof options.executablePath).toBe("string");
            expect(options.executablePath).toBeTruthy();
        }
    );
});
