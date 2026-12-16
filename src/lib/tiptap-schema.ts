/**
 * Schéma Tiptap côté serveur.
 *
 * Le client (XCCM2-Web, Tiptap 2.x) et l'API (Tiptap 3.x) doivent partager le
 * même schéma de nœuds pour que la conversion HTML ⇄ JSON ⇄ Y.Doc conserve
 * les blocs de contenu (notes, médias, embeds, tableaux, quiz, etc.).
 *
 * Ce module ne déclare que le schéma et la (dé)sérialisation HTML : pas de
 * NodeView, pas de commandes, aucune dépendance au DOM navigateur.
 */
import { Extension, Node, mergeAttributes, type Extensions } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import { FontFamily } from '@tiptap/extension-font-family';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableHeader } from '@tiptap/extension-table-header';
import { TableCell } from '@tiptap/extension-table-cell';

/* ------------------------------------------------------------------------- */
/* Helpers de (dé)sérialisation                                               */
/* ------------------------------------------------------------------------- */

function readJson<T>(element: HTMLElement, attribute: string, fallback: T): T {
    const raw = element.getAttribute(attribute);
    if (!raw) return fallback;
    try {
        return JSON.parse(raw) as T;
    } catch {
        return fallback;
    }
}

function dataAttr(name: string, value: unknown): Record<string, string> {
    if (value === null || value === undefined) return {};
    if (typeof value === 'string') {
        return value.length > 0 ? { [name]: value } : {};
    }
    return { [name]: JSON.stringify(value) };
}

/* ------------------------------------------------------------------------- */
/* Nœuds personnalisés (miroir du schéma client)                              */
/* ------------------------------------------------------------------------- */

const NoteBlock = Node.create({
    name: 'noteblock',
    group: 'block',
    content: 'block+',
    defining: true,

    addAttributes() {
        return {
            variant: {
                default: 'note',
                parseHTML: (element: HTMLElement) => element.getAttribute('data-variant') || 'note',
                renderHTML: (attributes: Record<string, any>) => ({
                    'data-variant': attributes.variant || 'note',
                }),
            },
        };
    },

    parseHTML() {
        return [
            {
                tag: 'div[data-type="note-block"]',
                contentElement: (element: HTMLElement) =>
                    element.querySelector('.note-content') || element,
            },
        ];
    },

    renderHTML({ HTMLAttributes }) {
        return [
            'div',
            mergeAttributes(HTMLAttributes, {
                'data-type': 'note-block',
                class: 'note-block',
            }),
            ['div', { class: 'note-content' }, 0],
        ];
    },
});

const MediaBlock = Node.create({
    name: 'mediablock',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,

    addAttributes() {
        return {
            src: {
                default: null,
                parseHTML: (element: HTMLElement) =>
                    element.querySelector('video, audio')?.getAttribute('src') ||
                    element.getAttribute('src') ||
                    null,
            },
            mediaType: {
                default: 'video',
                parseHTML: (element: HTMLElement) => {
                    const declared = element.getAttribute('data-media-type');
                    if (declared === 'audio' || declared === 'video') return declared;
                    const media = element.querySelector('audio, video');
                    return media?.tagName.toLowerCase() === 'audio' ? 'audio' : 'video';
                },
                renderHTML: (attributes: Record<string, any>) => ({
                    'data-media-type': attributes.mediaType === 'audio' ? 'audio' : 'video',
                }),
            },
            poster: {
                default: null,
                parseHTML: (element: HTMLElement) =>
                    element.querySelector('video')?.getAttribute('poster') || null,
            },
            caption: {
                default: null,
                parseHTML: (element: HTMLElement) =>
                    element.getAttribute('data-caption') ||
                    element.querySelector('figcaption')?.textContent ||
                    null,
                renderHTML: (attributes: Record<string, any>) =>
                    attributes.caption ? { 'data-caption': attributes.caption } : {},
            },
            title: {
                default: null,
                parseHTML: (element: HTMLElement) =>
                    element.querySelector('video, audio')?.getAttribute('title') ||
                    element.getAttribute('title') ||
                    null,
            },
        };
    },

    parseHTML() {
        return [
            { tag: 'figure[data-type="media-block"]' },
            { tag: 'video[data-type="media-block"]' },
            { tag: 'audio[data-type="media-block"]' },
        ];
    },

    renderHTML({ HTMLAttributes }) {
        const type = HTMLAttributes['data-media-type'] === 'audio' ? 'audio' : 'video';
        const caption = HTMLAttributes['data-caption'];
        const mediaAttributes: Record<string, any> = {
            src: HTMLAttributes.src,
            controls: 'true',
        };
        if (HTMLAttributes.title) mediaAttributes.title = HTMLAttributes.title;
        if (type === 'video' && HTMLAttributes.poster) mediaAttributes.poster = HTMLAttributes.poster;

        return [
            'figure',
            {
                'data-type': 'media-block',
                'data-media-type': type,
                class: `media-block media-block--${type}`,
            },
            [type, mediaAttributes],
            ...(caption ? [['figcaption', {}, caption]] : []),
        ] as any;
    },
});

const EmbedBlock = Node.create({
    name: 'embedblock',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,

    addAttributes() {
        return {
            url: {
                default: null,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-url') || null,
            },
            provider: {
                default: null,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-provider') || null,
                renderHTML: (attributes: Record<string, any>) =>
                    attributes.provider ? { 'data-provider': attributes.provider } : {},
            },
            embedUrl: {
                default: null,
                parseHTML: (element: HTMLElement) =>
                    element.querySelector('iframe')?.getAttribute('src') ||
                    element.getAttribute('data-embed-url') ||
                    null,
                renderHTML: (attributes: Record<string, any>) =>
                    attributes.embedUrl ? { 'data-embed-url': attributes.embedUrl } : {},
            },
            aspectRatio: {
                default: '16 / 9',
                parseHTML: (element: HTMLElement) => element.getAttribute('data-aspect-ratio') || '16 / 9',
                renderHTML: (attributes: Record<string, any>) => ({
                    'data-aspect-ratio': attributes.aspectRatio || '16 / 9',
                }),
            },
            caption: {
                default: null,
                parseHTML: (element: HTMLElement) =>
                    element.getAttribute('data-caption') ||
                    element.querySelector('figcaption')?.textContent ||
                    null,
                renderHTML: (attributes: Record<string, any>) =>
                    attributes.caption ? { 'data-caption': attributes.caption } : {},
            },
            title: {
                default: null,
                parseHTML: (element: HTMLElement) =>
                    element.querySelector('iframe')?.getAttribute('title') || null,
            },
        };
    },

    parseHTML() {
        return [{ tag: 'figure[data-type="embed-block"]' }];
    },

    renderHTML({ HTMLAttributes }) {
        const embedUrl = HTMLAttributes['data-embed-url'];
        if (!embedUrl) {
            return ['figure', { 'data-type': 'embed-block', class: 'embed-block' }] as any;
        }

        const aspectRatio = HTMLAttributes['data-aspect-ratio'] || '16 / 9';
        const caption = HTMLAttributes['data-caption'];
        const title = HTMLAttributes.title || 'Contenu externe';

        return [
            'figure',
            {
                'data-type': 'embed-block',
                'data-provider': HTMLAttributes['data-provider'] || 'external',
                'data-url': HTMLAttributes.url || '',
                'data-embed-url': embedUrl,
                'data-aspect-ratio': aspectRatio,
                class: 'embed-block',
            },
            [
                'div',
                { class: 'embed-frame', style: `aspect-ratio: ${aspectRatio};` },
                [
                    'iframe',
                    {
                        src: embedUrl,
                        title,
                        loading: 'lazy',
                        allow:
                            'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share',
                        allowfullscreen: 'true',
                        referrerpolicy: 'strict-origin-when-cross-origin',
                        sandbox: 'allow-scripts allow-same-origin allow-presentation allow-popups',
                    },
                ],
            ],
            ...(caption ? [['figcaption', {}, caption]] : []),
        ] as any;
    },
});

const CaptureZoneBlock = Node.create({
    name: 'capturezoneblock',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,

    parseHTML() {
        return [{ tag: 'div[data-type="capture-zone"]' }];
    },

    renderHTML({ HTMLAttributes }) {
        return [
            'div',
            mergeAttributes(HTMLAttributes, {
                'data-type': 'capture-zone',
                class: 'capture-zone-block',
                contenteditable: 'false',
            }),
        ];
    },
});

const MathBlock = Node.create({
    name: 'mathblock',
    group: 'block',
    atom: true,

    addAttributes() {
        return {
            tex: {
                default: '',
                parseHTML: (element: HTMLElement) => element.getAttribute('data-tex') || '',
            },
            inline: {
                default: false,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-inline') === 'true',
                renderHTML: (attributes: Record<string, any>) => ({
                    'data-inline': attributes.inline ? 'true' : 'false',
                }),
            },
        };
    },

    parseHTML() {
        return [
            { tag: 'div[data-type="math-block"]' },
            { tag: 'span[data-type="math-inline"]', getAttrs: () => ({ inline: true }) },
        ];
    },

    renderHTML({ node, HTMLAttributes }) {
        const { tex, inline } = node.attrs;
        return [
            inline ? 'span' : 'div',
            mergeAttributes(HTMLAttributes, {
                'data-type': inline ? 'math-inline' : 'math-block',
                'data-tex': tex,
                class: inline ? 'math-inline' : 'math-block',
            }),
            ['span', { class: 'math-render' }, tex],
        ];
    },
});

const QuizBlock = Node.create({
    name: 'quizblock',
    group: 'block',
    atom: true,

    addAttributes() {
        return {
            question: {
                default: '',
                parseHTML: (element: HTMLElement) => element.getAttribute('data-question') || '',
                renderHTML: (attributes: Record<string, any>) => dataAttr('data-question', attributes.question),
            },
            options: {
                default: [],
                parseHTML: (element: HTMLElement) => readJson<string[]>(element, 'data-options', []),
                renderHTML: (attributes: Record<string, any>) => dataAttr('data-options', attributes.options),
            },
            correctIndex: {
                default: 0,
                parseHTML: (element: HTMLElement) => {
                    const value = Number(element.getAttribute('data-correct-index'));
                    return Number.isFinite(value) ? value : 0;
                },
                renderHTML: (attributes: Record<string, any>) => ({
                    'data-correct-index': String(attributes.correctIndex ?? 0),
                }),
            },
        };
    },

    parseHTML() {
        return [{ tag: 'div[data-type="quiz-block"]' }];
    },

    renderHTML({ HTMLAttributes }) {
        return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'quiz-block' })];
    },
});

const DiscoveryHint = Node.create({
    name: 'discoveryhint',
    group: 'block',
    content: 'block+',
    defining: true,

    addAttributes() {
        return {
            title: {
                default: "Afficher l'indice",
                parseHTML: (element: HTMLElement) => element.getAttribute('data-title') || "Afficher l'indice",
                renderHTML: (attributes: Record<string, any>) => ({ 'data-title': attributes.title }),
            },
            isOpen: {
                default: false,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-open') === 'true',
                renderHTML: (attributes: Record<string, any>) => ({
                    'data-open': attributes.isOpen ? 'true' : 'false',
                }),
            },
        };
    },

    parseHTML() {
        return [{ tag: 'div[data-type="discovery-hint"]', contentElement: '.discovery-hint-content' }];
    },

    renderHTML({ HTMLAttributes }) {
        return [
            'div',
            mergeAttributes(HTMLAttributes, {
                'data-type': 'discovery-hint',
                class: 'discovery-hint',
            }),
            ['div', { class: 'discovery-hint-content' }, 0],
        ];
    },
});

const CodeRunnerBlock = Node.create({
    name: 'coderunnerblock',
    group: 'block',
    atom: true,

    addAttributes() {
        return {
            code: {
                default: '',
                parseHTML: (element: HTMLElement) => element.getAttribute('data-code') || '',
                renderHTML: (attributes: Record<string, any>) => dataAttr('data-code', attributes.code),
            },
            language: {
                default: 'javascript',
                parseHTML: (element: HTMLElement) => element.getAttribute('data-language') || 'javascript',
                renderHTML: (attributes: Record<string, any>) => ({
                    'data-language': attributes.language || 'javascript',
                }),
            },
            output: {
                default: '',
                parseHTML: (element: HTMLElement) => element.getAttribute('data-output') || '',
                renderHTML: (attributes: Record<string, any>) => dataAttr('data-output', attributes.output),
            },
        };
    },

    parseHTML() {
        return [{ tag: 'div[data-type="code-runner-block"]' }];
    },

    renderHTML({ HTMLAttributes }) {
        return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'code-runner-block' })];
    },
});

const DiagramBlock = Node.create({
    name: 'diagramblock',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,

    addAttributes() {
        return {
            code: {
                default: '',
                parseHTML: (element: HTMLElement) => element.getAttribute('data-code') || '',
                renderHTML: (attributes: Record<string, any>) => dataAttr('data-code', attributes.code),
            },
            theme: {
                default: 'default',
                parseHTML: (element: HTMLElement) => element.getAttribute('data-theme') || 'default',
                renderHTML: (attributes: Record<string, any>) => ({
                    'data-theme': attributes.theme || 'default',
                }),
            },
        };
    },

    parseHTML() {
        return [{ tag: 'div[data-type="diagram-block"]' }];
    },

    renderHTML({ HTMLAttributes }) {
        return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'diagram-block' })];
    },
});

/**
 * Mention d'une notion (graphe de connaissances) — miroir du client. Sans ce nœud, la
 * mention deviendrait un lien ordinaire et perdrait la notion visée (data-reference-id).
 */
const NotionMention = Node.create({
    name: 'notionMention',
    group: 'inline',
    inline: true,
    atom: true,

    addAttributes() {
        return {
            notionId: {
                default: null,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-reference-id'),
                renderHTML: (attributes: Record<string, any>) => ({ 'data-reference-id': attributes.notionId }),
            },
            label: {
                default: '',
                parseHTML: (element: HTMLElement) => element.textContent?.trim() ?? '',
                rendered: false,
            },
        };
    },

    parseHTML() {
        return [
            {
                tag: 'a[data-type="notion-mention"]',
                // Une ancre sans cible ne peut pas devenir une mention : on garde son texte.
                getAttrs: (element: HTMLElement) => (element.getAttribute('data-reference-id') ? null : false),
            },
        ];
    },

    renderHTML({ node, HTMLAttributes }) {
        return [
            'a',
            mergeAttributes(
                {
                    'data-type': 'notion-mention',
                    href: `#${node.attrs.notionId}`,
                    class: 'notion-mention-link',
                },
                HTMLAttributes,
            ),
            node.attrs.label,
        ];
    },
});

/** Image avec légende (figure/figcaption) — miroir du client. */
const CustomImage = Image.extend({
    parseHTML() {
        return [
            {
                tag: 'figure[data-type="image"]',
                getAttrs: (element: HTMLElement) => {
                    const img = element.querySelector('img');
                    return {
                        src: img?.getAttribute('src') || null,
                        alt: img?.getAttribute('alt') || null,
                        title: img?.getAttribute('title') || null,
                        width: img?.getAttribute('width') || null,
                        style: img?.getAttribute('style') || null,
                        caption:
                            element.querySelector('figcaption')?.textContent ||
                            element.getAttribute('data-caption') ||
                            null,
                    };
                },
            },
            ...((this.parent?.() as any[]) ?? []),
        ];
    },

    addAttributes() {
        return {
            ...this.parent?.(),
            style: {
                default: null,
                parseHTML: (element: HTMLElement) => element.getAttribute('style'),
                renderHTML: (attributes: Record<string, any>) =>
                    attributes.style ? { style: attributes.style } : {},
            },
            width: {
                default: null,
                parseHTML: (element: HTMLElement) => element.getAttribute('width'),
                renderHTML: (attributes: Record<string, any>) =>
                    attributes.width ? { width: attributes.width } : {},
            },
            caption: {
                default: null,
                parseHTML: (element: HTMLElement) =>
                    element.getAttribute('data-caption') ||
                    element.closest('figure')?.querySelector('figcaption')?.textContent ||
                    null,
                renderHTML: (attributes: Record<string, any>) =>
                    attributes.caption ? { 'data-caption': attributes.caption } : {},
            },
        };
    },

    renderHTML({ HTMLAttributes }) {
        const img = ['img', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)];
        const caption = HTMLAttributes['data-caption'];
        if (!caption) return img as any;
        return [
            'figure',
            { 'data-type': 'image', class: 'image-block' },
            img,
            ['figcaption', {}, caption],
        ] as any;
    },
});

/** Extension de taille de police (attribut global sur textStyle). */
const FontSize = Extension.create({
    name: 'fontSize',
    addGlobalAttributes() {
        return [
            {
                types: ['textStyle'],
                attributes: {
                    fontSize: {
                        default: null,
                        parseHTML: (element: HTMLElement) => element.style.fontSize?.replace('pt', '') || null,
                        renderHTML: (attributes: Record<string, any>) =>
                            attributes.fontSize ? { style: `font-size: ${attributes.fontSize}pt` } : {},
                    },
                },
            },
        ];
    },
});

/** Indentation (miroir de l'extension client) : conserve margin-left. */
const Indentation = Extension.create({
    name: 'indentation',
    addGlobalAttributes() {
        return [
            {
                types: ['paragraph', 'heading', 'bulletList', 'orderedList'],
                attributes: {
                    indent: {
                        default: 0,
                        parseHTML: (element: HTMLElement) => {
                            const marginLeft = element.style.marginLeft;
                            return marginLeft ? parseInt(marginLeft, 10) || 0 : 0;
                        },
                        renderHTML: (attributes: Record<string, any>) =>
                            attributes.indent
                                ? { style: `margin-left: ${attributes.indent}px` }
                                : {},
                    },
                },
            },
        ];
    },
});

/**
 * Extensions serveur. Volontairement sans NodeViews ni commandes.
 * Les paquets Tiptap 3 embarquent Link/Underline dans StarterKit.
 *
 * Ne jamais y mettre un nœud ou une marque que l'éditeur n'a pas : en ouvrant le document
 * collaboratif, l'éditeur SUPPRIME tout ce que son schéma ne connaît pas. D'où Link
 * désactivé : l'éditeur n'a pas de liens, leur texte est gardé.
 */
export function getServerExtensions(): Extensions {
    return [
        StarterKit.configure({ link: false }),
        TextStyle,
        Color,
        FontFamily,
        FontSize,
        Indentation,
        Highlight.configure({ multicolor: true }),
        CustomImage.configure({ allowBase64: true }),
        TextAlign.configure({
            types: ['heading', 'paragraph', 'noteblock', 'discoveryhint'],
            alignments: ['left', 'center', 'right', 'justify'],
            defaultAlignment: 'left',
        }),
        Table.configure({ resizable: true, allowTableNodeSelection: true }),
        TableRow,
        TableHeader,
        TableCell,
        NoteBlock,
        MediaBlock,
        EmbedBlock,
        CaptureZoneBlock,
        MathBlock,
        QuizBlock,
        DiscoveryHint,
        CodeRunnerBlock,
        DiagramBlock,
        NotionMention,
    ];
}

let cachedExtensions: Extensions | null = null;

export function getCachedServerExtensions(): Extensions {
    if (!cachedExtensions) cachedExtensions = getServerExtensions();
    return cachedExtensions;
}
