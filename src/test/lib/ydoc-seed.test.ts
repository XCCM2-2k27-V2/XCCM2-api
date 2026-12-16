import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import {
    htmlToYdocBuffer,
    ydocToHtml,
    htmlToTiptapJSON,
    loadYdocFromGranule,
    isYDocEffectivelyEmpty,
    hasLegacyContent,
    YDOC_FIELD,
} from '@/lib/ydoc-seed';
import { getCachedServerExtensions } from '@/lib/tiptap-schema';
import { TiptapTransformer } from '@hocuspocus/transformer';
import { getSchema } from '@tiptap/core';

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

const TARGET = 'a'.repeat(24);
const MENTION = `<a data-type="notion-mention" data-reference-id="${TARGET}" href="#${TARGET}" class="notion-mention-link">Pile</a>`;

describe('ydoc-seed — même contenu que l’éditeur', () => {
    it('lit et écrit le champ de l’éditeur (valeur par défaut de Collaboration), et lui seul', () => {
        const doc = decode(htmlToYdocBuffer('<p>Bonjour</p>')!);
        expect(YDOC_FIELD).toBe('default');
        expect(doc.getXmlFragment('default').toString()).toContain('Bonjour');
        expect([...doc.share.keys()]).toEqual(['default']);
    });

    it('enregistre ce que l’auteur a tapé, pas le texte de départ', () => {
        const doc = loadYdocFromGranule(null, '<p>Texte de départ</p>');
        (doc.getXmlFragment('default').get(0) as Y.XmlElement).insert(0, [new Y.XmlText('Ajout. ')]);
        expect(ydocToHtml(doc)).toContain('Ajout. Texte de départ');
    });

    it('garde les mentions : notion visée, libellé et forme attendue par les lecteurs', () => {
        const html = ydocToHtml(decode(htmlToYdocBuffer(`<p>Voir ${MENTION} ici</p>`)!))!;
        expect(html).toContain(`data-type="notion-mention"`);
        expect(html).toContain(`data-reference-id="${TARGET}"`);
        expect(html).toContain(`href="#${TARGET}"`);
        expect(html).toContain('class="notion-mention-link"');
        expect(html.replace(/<[^>]+>/g, '')).toBe('Voir Pile ici');
    });

    it('n’écrit jamais de lien ordinaire : l’éditeur, qui ne les connaît pas, effacerait le texte', () => {
        expect(getSchema(getCachedServerExtensions()).marks.link).toBeUndefined();
        const html = ydocToHtml(decode(htmlToYdocBuffer('<p>Voir <a href="https://exemple.org">le site</a></p>')!))!;
        expect(html).toContain('Voir le site');
        expect(html).not.toContain('<a');
    });

    it('après un redémarrage, le document recréé ne double pas celui d’un éditeur resté ouvert', () => {
        const before = loadYdocFromGranule(null, `<p>Voir ${MENTION}</p>`);
        const after = loadYdocFromGranule(null, `<p>Voir ${MENTION}</p>`);
        Y.applyUpdate(after, Y.encodeStateAsUpdate(before));
        expect(after.getXmlFragment(YDOC_FIELD).length).toBe(1);
    });
});

describe('ydoc-seed — réparation des documents abîmés (ancien champ « prosemirror »)', () => {
    /** Document tel que l'ancien serveur le laissait : son champ, puis le texte de l'éditeur. */
    function damaged(legacyHtml: string, ...editorCopies: string[]): Uint8Array {
        const doc = new Y.Doc();
        const write = (html: string, field: string) => Y.applyUpdate(doc, Y.encodeStateAsUpdate(
            TiptapTransformer.toYdoc(htmlToTiptapJSON(html), field, getCachedServerExtensions())));
        write(legacyHtml, 'prosemirror');
        for (const copy of editorCopies) write(copy, 'default');
        return Y.encodeStateAsUpdate(doc);
    }
    const textOf = (doc: Y.Doc) => ydocToHtml(doc)!.replace(/<\/p>/g, '|').replace(/<[^>]+>/g, '');

    it('rend à l’auteur son texte et ses mentions quand le HTML est une ancienne version', () => {
        const doc = loadYdocFromGranule(damaged('<p>Ancien</p>', `<p>Nouveau texte, voir ${MENTION}</p>`), '<p>Ancien</p>');
        expect(textOf(doc)).toBe('Nouveau texte, voir Pile|');
        expect(ydocToHtml(doc)).toContain(`data-reference-id="${TARGET}"`);
        expect(hasLegacyContent(doc)).toBe(false);
    });

    it('prend le HTML quand il a été enregistré après (éditeur ou carte mentale)', () => {
        const doc = loadYdocFromGranule(damaged('<p>Ancien</p>', '<p>Ancien</p>'), '<p>Depuis la carte</p>');
        expect(textOf(doc)).toBe('Depuis la carte|');
    });

    it('retire les copies ajoutées à chaque ouverture, sans toucher à un texte non répété', () => {
        const copy = '<p>Un</p><p>Deux</p>';
        expect(textOf(loadYdocFromGranule(damaged(copy, copy, copy, copy), copy))).toBe('Un|Deux|');
        expect(textOf(loadYdocFromGranule(damaged(copy, '<p>Un</p><p>Deux</p><p>Un</p>'), copy))).toBe('Un|Deux|Un|');
    });

    it('remplit l’éditeur depuis le HTML, même court, si seul l’ancien champ existe', () => {
        expect(textOf(loadYdocFromGranule(damaged('<p>Oui</p>'), '<p>Oui</p>'))).toBe('Oui|');
    });

    it('ne touche pas un document sain, même s’il contient deux fois le même texte', () => {
        const saved = Y.encodeStateAsUpdate(decode(htmlToYdocBuffer('<p>Bis</p><p>Bis</p>')!));
        expect(textOf(loadYdocFromGranule(saved, '<p>Bis</p><p>Bis</p>'))).toBe('Bis|Bis|');
    });
});
