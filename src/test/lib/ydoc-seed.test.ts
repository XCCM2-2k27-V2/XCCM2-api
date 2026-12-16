import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import {
    htmlToYdocBuffer,
    ydocToHtml,
    htmlToTiptapJSON,
    loadYdocFromGranule,
    isYDocEffectivelyEmpty,
} from '@/lib/ydoc-seed';

function decode(buffer: Buffer): Y.Doc {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, buffer);
    return doc;
}

const RICH_HTML = `
<div data-type="note-block" data-variant="attention">
  <div class="note-header"><span>Attention</span></div>
  <div class="note-content"><p>Pensez à vérifier vos hypothèses.</p></div>
</div>
<table><tbody><tr><th>Nom</th><th>Valeur</th></tr><tr><td>A</td><td>1</td></tr></tbody></table>
<figure data-type="media-block" data-media-type="video" data-caption="Démo">
  <video src="https://cdn.example.com/video.mp4" poster="https://cdn.example.com/poster.jpg"></video>
  <figcaption>Démo</figcaption>
</figure>
<figure data-type="media-block" data-media-type="audio" data-caption="Podcast">
  <audio src="https://cdn.example.com/audio.mp3"></audio>
  <figcaption>Podcast</figcaption>
</figure>
<figure data-type="embed-block" data-provider="youtube" data-url="https://youtu.be/dQw4w9WgXcQ"
        data-embed-url="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" data-aspect-ratio="16 / 9">
  <iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" title="Vidéo YouTube"></iframe>
  <figcaption>Capsule</figcaption>
</figure>
<figure data-type="image" class="image-block">
  <img src="https://cdn.example.com/schema.png" alt="Schéma" data-caption="Architecture">
  <figcaption>Architecture</figcaption>
</figure>
<div data-type="quiz-block" data-question="Capitale de la France ?" data-options='["Paris","Lyon"]' data-correct-index="0"></div>
<p>Fin du contenu.</p>
`;

describe('ydoc-seed — schéma serveur complet', () => {
    it('convertit le HTML en JSON ProseMirror avec les nœuds personnalisés', () => {
        const json = htmlToTiptapJSON(RICH_HTML);
        expect(json).not.toBeNull();
        const types = (json?.content ?? []).map((node: any) => node.type);
        expect(types).toContain('noteblock');
        expect(types).toContain('table');
        expect(types).toContain('mediablock');
        expect(types).toContain('embedblock');
        expect(types).toContain('image');
        expect(types).toContain('quizblock');
    });

    it('produit un buffer Y.Doc non vide (plus de fallback silencieux)', () => {
        const buffer = htmlToYdocBuffer(RICH_HTML);
        expect(buffer).not.toBeNull();
        expect(buffer!.length).toBeGreaterThan(100);

        const doc = decode(buffer!);
        expect(isYDocEffectivelyEmpty(doc)).toBe(false);
        doc.destroy();
    });

    it('conserve les blocs, tableaux, médias, embeds et légendes dans le round-trip', () => {
        const buffer = htmlToYdocBuffer(RICH_HTML);
        const doc = decode(buffer!);
        const html = ydocToHtml(doc) ?? '';

        expect(html).toContain('data-variant="attention"');
        expect(html).toContain('<table');
        expect(html).toContain('<th>');
        expect(html).toContain('data-media-type="video"');
        expect(html).toContain('https://cdn.example.com/video.mp4');
        expect(html).toContain('data-media-type="audio"');
        expect(html).toContain('https://cdn.example.com/audio.mp3');
        expect(html).toContain('data-provider="youtube"');
        expect(html).toContain('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
        expect(html).toContain('data-question="Capitale de la France ?"');
        expect(html).toContain('data-correct-index="0"');
        expect(html).toContain('<figcaption>Architecture</figcaption>');
        expect(html).toContain('Fin du contenu.');

        // La légende ne doit pas être dupliquée en paragraphe parasite.
        expect((html.match(/Architecture/g) ?? []).length).toBe(2); // data-caption + figcaption
        doc.destroy();
    });

    it('privilégie un Y.Doc existant plus riche que le HTML', () => {
        const doc = decode(htmlToYdocBuffer('<p>Version collaborative beaucoup plus longue et à jour.</p>')!);
        const loaded = loadYdocFromGranule(Y.encodeStateAsUpdate(doc), '<p>Court.</p>');
        const html = ydocToHtml(loaded) ?? '';
        expect(html).toContain('Version collaborative');
        loaded.destroy();
        doc.destroy();
    });

    it('réamorce depuis le HTML quand le Y.Doc est vide', () => {
        const loaded = loadYdocFromGranule(null, '<p>Contenu initial depuis le HTML.</p>');
        const html = ydocToHtml(loaded) ?? '';
        expect(html).toContain('Contenu initial depuis le HTML.');
        loaded.destroy();
    });
});
