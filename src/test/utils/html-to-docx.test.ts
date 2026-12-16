import { describe, it, expect } from 'vitest';
import { Table } from 'docx';
import { htmlToDocxBlocks } from '@/utils/html-to-docx';
import { generateDOCX } from '@/utils/docx-generator';
import { prepareHtmlForExport, getEmbedThumbnail } from '@/utils/export-html';

const RICH_HTML = `
<div data-type="note-block" data-variant="attention">
  <div class="note-content"><p>Vérifiez vos hypothèses.</p></div>
</div>
<table>
  <tbody>
    <tr><th>Nom</th><th>Valeur</th></tr>
    <tr><td>A</td><td>1</td></tr>
  </tbody>
</table>
<figure data-type="media-block" data-media-type="video" data-caption="Démo">
  <video src="https://cdn.example.com/video.mp4"></video>
</figure>
<figure data-type="embed-block" data-provider="youtube" data-url="https://youtu.be/dQw4w9WgXcQ"
        data-embed-url="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ">
  <iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe>
  <figcaption>Capsule</figcaption>
</figure>
<div data-type="quiz-block" data-question="Capitale ?" data-options='["Paris","Lyon"]' data-correct-index="0"></div>
<div data-type="code-runner-block" data-code="console.log('ok');" data-language="javascript"></div>
<p>Fin.</p>
`;

describe('htmlToDocxBlocks', () => {
    it('convertit les encadrés et tableaux en objets DOCX', async () => {
        const blocks = await htmlToDocxBlocks(RICH_HTML);
        expect(blocks.some((block) => block instanceof Table)).toBe(true);
        expect(blocks.length).toBeGreaterThan(3);
    });

    it('accepte un HTML vide', async () => {
        expect(await htmlToDocxBlocks('')).toEqual([]);
    });

    it('produit un DOCX valide (signature ZIP) sans erreur', async () => {
        const buffer = await generateDOCX({
            pr_name: 'Projet de test',
            owner: { firstname: 'Ada', lastname: 'Lovelace', email: 'ada@example.com' },
            created_at: new Date('2026-01-01'),
            parts: [
                {
                    part_number: 1,
                    part_title: 'Partie',
                    part_intro: '<p>Introduction de partie.</p>',
                    chapters: [
                        {
                            chapter_number: 1,
                            chapter_title: 'Chapitre',
                            chapter_intro: '<p>Introduction de chapitre.</p>',
                            paragraphs: [
                                {
                                    para_number: 1,
                                    para_name: 'Paragraphe',
                                    para_intro: '<p>Introduction de paragraphe.</p>',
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
        });

        expect(Buffer.isBuffer(buffer)).toBe(true);
        expect(buffer.subarray(0, 2).toString()).toBe('PK');
        expect(buffer.length).toBeGreaterThan(1000);
    });
});

describe('prepareHtmlForExport', () => {
    it('supprime les éléments actifs et transforme les embeds en cartes statiques', () => {
        const html = prepareHtmlForExport(
            `<p onclick="alert(1)">Texte</p>
             <script>alert(1)</script>
             <figure data-type="embed-block" data-provider="youtube"
                     data-url="https://youtu.be/dQw4w9WgXcQ"
                     data-embed-url="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ">
               <iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe>
               <figcaption>Capsule</figcaption>
             </figure>
             <a href="javascript:alert(1)">Lien</a>`
        );

        expect(html).not.toContain('<script');
        expect(html).not.toContain('<iframe');
        expect(html).not.toContain('onclick');
        expect(html).not.toContain('javascript:');
        expect(html).toContain('embed-export');
        expect(html).toContain('https://youtu.be/dQw4w9WgXcQ');
        expect(html).toContain('Capsule');
        expect(html).toContain('i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    });

    it('dérive la vignette YouTube uniquement pour les embeds YouTube', () => {
        expect(
            getEmbedThumbnail('youtube', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')
        ).toContain('i.ytimg.com');
        expect(getEmbedThumbnail('vimeo', 'https://player.vimeo.com/video/123456789')).toBeNull();
    });
});
