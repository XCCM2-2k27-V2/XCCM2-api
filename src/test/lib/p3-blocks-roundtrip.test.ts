import { describe, it, expect } from 'vitest';
import { sanitizeRichContent } from '@/lib/sanitize-rich-content';
import { htmlToTiptapJSON, tiptapJSONToHtml, htmlToYdocBuffer, ydocToHtml } from '@/lib/ydoc-seed';
import * as Y from 'yjs';

/**
 * Vérification de bout en bout du parcours P3 :
 * HTML éditeur → assainissement → schéma Tiptap serveur → HTML → Y.Doc → HTML.
 */
const EDITOR_HTML = `
<h1>Titre</h1>
<table>
  <tbody>
    <tr><th>Nom</th><th>Valeur</th></tr>
    <tr><td>A</td><td>1</td></tr>
  </tbody>
</table>
<div data-type="note-block" data-variant="definition">
  <div class="note-content"><p>Une définition.</p></div>
</div>
<div data-type="note-block" data-variant="exemple">
  <div class="note-content"><p>Un exemple.</p></div>
</div>
<figure data-type="image" data-caption="Schéma">
  <img src="https://cdn.example.com/schema.png" alt="Schéma" />
  <figcaption>Schéma</figcaption>
</figure>
<figure data-type="media-block" data-media-type="video" data-caption="Démo">
  <video src="https://cdn.example.com/video.mp4" poster="https://cdn.example.com/poster.jpg"></video>
  <figcaption>Démo</figcaption>
</figure>
<figure data-type="media-block" data-media-type="audio" data-caption="Écoute">
  <audio src="https://cdn.example.com/audio.mp3"></audio>
</figure>
<figure data-type="embed-block" data-provider="youtube"
        data-url="https://youtu.be/dQw4w9WgXcQ"
        data-embed-url="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ">
  <figcaption>Capsule</figcaption>
</figure>
<div data-type="quiz-block" data-question="Capitale ?"
     data-options='["Paris","Lyon"]' data-correct-index="0"></div>
`;

describe('P3 — parcours complet contenu riche', () => {
    it('conserve tous les blocs après assainissement et passage par le schéma serveur', () => {
        const sanitized = sanitizeRichContent(EDITOR_HTML);

        const json = htmlToTiptapJSON(sanitized);
        expect(json).not.toBeNull();

        const html = tiptapJSONToHtml(json);
        expect(html).not.toBeNull();

        // Tableau
        expect(html).toContain('<table');
        expect(html).toContain('Valeur');

        // Encadrés (variantes conservées)
        expect(html).toContain('data-variant="definition"');
        expect(html).toContain('data-variant="exemple"');
        expect(html).toContain('note-block');

        // Image + légende
        expect(html).toContain('data-type="image"');
        expect(html).toContain('https://cdn.example.com/schema.png');
        expect(html).toContain('<figcaption>Schéma</figcaption>');

        // Médias
        expect(html).toContain('data-media-type="video"');
        expect(html).toContain('https://cdn.example.com/video.mp4');
        expect(html).toContain('https://cdn.example.com/poster.jpg');
        expect(html).toContain('data-media-type="audio"');
        expect(html).toContain('https://cdn.example.com/audio.mp3');

        // Contenu externe : URL et fournisseur, iframe autorisée
        expect(html).toContain('data-provider="youtube"');
        expect(html).toContain('data-embed-url="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
        expect(html).toContain('youtube-nocookie.com/embed/dQw4w9WgXcQ');

        // Quiz
        expect(html).toContain('quiz-block');
        expect(html).toContain('Capitale ?');
    });

    it('produit un Y.Doc non vide puis restitue le HTML sans perte de blocs', () => {
        const sanitized = sanitizeRichContent(EDITOR_HTML);
        const buffer = htmlToYdocBuffer(sanitized);
        expect(buffer).not.toBeNull();

        const doc = new Y.Doc();
        Y.applyUpdate(doc, new Uint8Array(buffer as Buffer));

        const html = ydocToHtml(doc);
        expect(html).not.toBeNull();
        expect(html).toContain('<table');
        expect(html).toContain('https://cdn.example.com/video.mp4');
        expect(html).toContain('data-provider="youtube"');
    });
});
