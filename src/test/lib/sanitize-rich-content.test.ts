import { describe, it, expect } from 'vitest';
import { sanitizeRichContent, hasValidEmbedBlock } from '@/lib/sanitize-rich-content';

describe('sanitizeRichContent', () => {
    it('supprime les scripts et les gestionnaires d’événements', () => {
        const html = sanitizeRichContent(
            '<p onclick="alert(1)">Texte</p><script>alert(1)</script>'
        );
        expect(html).not.toContain('<script');
        expect(html).not.toContain('onclick');
        expect(html).toContain('Texte');
    });

    it('conserve un embed dont le fournisseur et l’URL sont autorisés', () => {
        const html = sanitizeRichContent(
            `<figure data-type="embed-block" data-provider="youtube"
                     data-url="https://youtu.be/dQw4w9WgXcQ"
                     data-embed-url="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ">
               <iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe>
             </figure>`
        );
        expect(html).toContain('data-provider="youtube"');
        expect(html).toContain('data-embed-url="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
        // L'iframe est reconstruite avec des attributs sûrs, jamais reprise telle quelle.
        expect(html).toContain('<iframe');
        expect(html).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
        expect(html).toContain('sandbox=');
        expect(html).toContain('referrerpolicy=');
        expect(html).not.toContain('srcdoc');
    });

    it('complète les attributs d’un embed valide ancien (iframe seule)', () => {
        const html = sanitizeRichContent(
            `<figure data-type="embed-block">
               <iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe>
             </figure>`
        );
        expect(html).toContain('data-provider="youtube"');
        expect(html).toContain('data-embed-url="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
        expect(html).toContain('<iframe');
        expect(html).toContain('sandbox=');
    });

    it('supprime un embed vers un domaine inconnu', () => {
        const html = sanitizeRichContent(
            `<figure data-type="embed-block" data-provider="youtube"
                     data-embed-url="https://evil.example.com/embed/x">
               <iframe src="https://evil.example.com/embed/x"></iframe>
             </figure><p>Suite</p>`
        );
        expect(html).not.toContain('embed-block');
        expect(html).toContain('Suite');
    });

    it('supprime les iframes isolées et les URL javascript:', () => {
        const html = sanitizeRichContent(
            '<iframe src="https://evil.example.com"></iframe><a href="javascript:alert(1)">Lien</a>'
        );
        expect(html).not.toContain('<iframe');
        expect(html).not.toContain('javascript:');
        expect(html).toContain('Lien');
    });

    it('rejette un média avec une source dangereuse', () => {
        const html = sanitizeRichContent(
            `<figure data-type="media-block" data-media-type="video">
               <video src="javascript:alert(1)"></video>
             </figure>`
        );
        expect(html).not.toContain('<video');
    });

    it('préserve les images http(s) et data:image', () => {
        const html = sanitizeRichContent(
            '<img src="https://cdn.example.com/a.png"><img src="data:image/png;base64,AAAA">'
        );
        expect(html.match(/<img/g)?.length).toBe(2);
    });
});

describe('hasValidEmbedBlock', () => {
    it('détecte uniquement les embeds valides', () => {
        expect(
            hasValidEmbedBlock(
                '<figure data-type="embed-block" data-provider="vimeo" data-embed-url="https://player.vimeo.com/video/123456789"></figure>'
            )
        ).toBe(true);
        expect(
            hasValidEmbedBlock(
                '<figure data-type="embed-block" data-provider="vimeo" data-embed-url="https://evil.example.com/x"></figure>'
            )
        ).toBe(false);
    });
});
