/**
 * Conversion HTML (contenu TipTap) → blocs DOCX.
 *
 * Gère les blocs de contenu P3 : encadrés pédagogiques (variantes), tableaux,
 * images avec légende, médias, contenus externes, quiz, exécuteurs de code,
 * diagrammes, formules et zones de capture.
 *
 * Les contenus actifs (iframe, script) ne sont jamais rendus : les médias et
 * embeds deviennent des cartes statiques (titre + lien).
 */
import {
    AlignmentType,
    BorderStyle,
    ExternalHyperlink,
    ImageRun,
    Paragraph,
    ShadingType,
    Table,
    TableCell,
    TableRow,
    TextRun,
    WidthType,
} from 'docx';
import { parse, type HTMLElement, type Node as HtmlNode } from 'node-html-parser';

export type DocxBlock = Paragraph | Table;

interface InlineStyle {
    bold?: boolean;
    italics?: boolean;
    underline?: boolean;
    strike?: boolean;
    code?: boolean;
    color?: string;
    size?: number;
}

type InlineChild = TextRun | ExternalHyperlink;

const FONT = 'Poppins';
const MONO = 'Courier New';

const NOTE_VARIANTS: Record<string, { title: string; icon: string; fill: string; color: string }> = {
    note: { title: 'Note', icon: '📝', fill: 'FDF2F4', color: '99334C' },
    definition: { title: 'Définition', icon: '📘', fill: 'EFF6FF', color: '1D4ED8' },
    exemple: { title: 'Exemple', icon: '💡', fill: 'ECFDF5', color: '047857' },
    attention: { title: 'Attention', icon: '⚠️', fill: 'FFFBEB', color: 'B45309' },
    'a-retenir': { title: 'À retenir', icon: '🎯', fill: 'F5F3FF', color: '6D28D9' },
};

const EMBED_LABELS: Record<string, string> = {
    youtube: 'YouTube',
    vimeo: 'Vimeo',
    dailymotion: 'Dailymotion',
    loom: 'Loom',
    'google-slides': 'Google Slides',
};

function tagName(node: HtmlNode): string {
    return ((node as HTMLElement).rawTagName || '').toLowerCase();
}

function isText(node: HtmlNode): boolean {
    return node.nodeType === 3;
}

function asText(node: HtmlNode): string {
    return (node as any).text ?? node.textContent ?? '';
}

function inlineStyles(style: InlineStyle): Record<string, any> {
    return {
        bold: style.bold || undefined,
        italics: style.italics || undefined,
        underline: style.underline ? {} : undefined,
        strike: style.strike || undefined,
        font: style.code ? MONO : FONT,
        color: style.color || undefined,
        size: style.size || undefined,
        shading: style.code
            ? { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' }
            : undefined,
    };
}

function makeTextRun(text: string, style: InlineStyle): TextRun {
    return new TextRun({ text, ...inlineStyles(style) });
}

/** Convertit une arborescence inline en TextRun / hyperliens. */
function collectInline(
    node: HtmlNode,
    style: InlineStyle,
    out: InlineChild[],
    depth = 0
): void {
    if (isText(node)) {
        const text = asText(node);
        if (text) out.push(makeTextRun(text, style));
        return;
    }

    const tag = tagName(node);
    if (!tag) return;

    if (tag === 'br') {
        out.push(new TextRun({ break: 1 }));
        return;
    }

    if (tag === 'a') {
        const href = (node as HTMLElement).getAttribute('href') || '';
        const safe = /^(https?:|mailto:|tel:)/i.test(href) ? href : '';
        if (safe) {
            const children: TextRun[] = [];
            node.childNodes.forEach((child) =>
                collectInline(child, { ...style, underline: true, color: '1D4ED8' }, children as InlineChild[], depth + 1)
            );
            out.push(
                new ExternalHyperlink({
                    link: safe,
                    children: children.length > 0 ? children : [makeTextRun(href, style)],
                } as any)
            );
            return;
        }
    }

    const next: InlineStyle = { ...style };
    if (tag === 'b' || tag === 'strong') next.bold = true;
    if (tag === 'i' || tag === 'em') next.italics = true;
    if (tag === 'u' || tag === 'ins') next.underline = true;
    if (tag === 's' || tag === 'strike' || tag === 'del') next.strike = true;
    if (tag === 'code') next.code = true;

    if (tag === 'span' && (node as HTMLElement).getAttribute('data-type') === 'math-inline') {
        const tex = (node as HTMLElement).getAttribute('data-tex') || asText(node);
        if (tex) out.push(makeTextRun(` ${tex} `, { ...style, italics: true, font: MONO } as any));
        return;
    }

    node.childNodes.forEach((child) => collectInline(child, next, out, depth + 1));
}

function inlineChildren(element: HTMLElement | HtmlNode, style: InlineStyle = {}): InlineChild[] {
    const runs: InlineChild[] = [];
    element.childNodes.forEach((child) => collectInline(child, style, runs));
    return runs;
}

function paragraphFromInline(
    element: HTMLElement | HtmlNode,
    options: { align?: (typeof AlignmentType)[keyof typeof AlignmentType]; spacing?: { before?: number; after?: number }; indent?: number; style?: InlineStyle } = {}
): Paragraph {
    const children = inlineChildren(element, options.style ?? {});
    return new Paragraph({
        children: children.length > 0 ? children : [new TextRun({ text: '' })],
        alignment: options.align,
        spacing: options.spacing ?? { after: 120 },
        indent: options.indent ? { left: options.indent } : undefined,
    });
}

/* ------------------------------------------------------------------------- */
/* Images                                                                     */
/* ------------------------------------------------------------------------- */

export function imageTypeFrom(contentType: string, url: string): 'png' | 'jpg' | 'gif' | 'bmp' | 'svg' | null {
    const type = contentType.toLowerCase();
    if (type.includes('png')) return 'png';
    if (type.includes('jpeg') || type.includes('jpg')) return 'jpg';
    if (type.includes('gif')) return 'gif';
    if (type.includes('bmp')) return 'bmp';
    if (type.includes('svg')) return 'svg';

    const ext = url.split('?')[0].split('.').pop()?.toLowerCase();
    if (ext === 'png') return 'png';
    if (ext === 'jpg' || ext === 'jpeg') return 'jpg';
    if (ext === 'gif') return 'gif';
    if (ext === 'bmp') return 'bmp';
    if (ext === 'svg') return 'svg';
    return null;
}

async function imageParagraph(element: HTMLElement): Promise<DocxBlock[]> {
    const src = element.getAttribute('src') || '';
    const caption =
        element.getAttribute('data-caption') ||
        element.closest('figure')?.querySelector('figcaption')?.textContent?.trim() ||
        '';
    const widthAttr = Number(element.getAttribute('width'));
    const heightAttr = Number(element.getAttribute('height'));

    const blocks: DocxBlock[] = [];
    if (!src) return blocks;

    try {
        const response = await fetch(src, { signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const contentType = response.headers.get('content-type') || '';
        const type = imageTypeFrom(contentType, src);
        if (!type) throw new Error('Format d’image non pris en charge');

        const data = Buffer.from(await response.arrayBuffer());
        const width = Number.isFinite(widthAttr) && widthAttr > 0 ? Math.min(widthAttr, 480) : 420;
        const height =
            Number.isFinite(heightAttr) && heightAttr > 0
                ? Math.min(heightAttr, 480)
                : Math.round(width * 0.7);

        blocks.push(
            new Paragraph({
                children: [
                    new ImageRun({
                        data,
                        type,
                        transformation: { width, height },
                    } as any),
                ],
                alignment: AlignmentType.CENTER,
                spacing: { before: 200, after: caption ? 60 : 200 },
            })
        );

        if (caption) {
            blocks.push(
                new Paragraph({
                    children: [new TextRun({ text: caption, italics: true, color: '6B7280', size: 18 })],
                    alignment: AlignmentType.CENTER,
                    spacing: { after: 200 },
                })
            );
        }
        return blocks;
    } catch {
        return [
            new Paragraph({
                children: [
                    new TextRun({ text: '🖼️ Image : ', bold: true }),
                    ...(isSafeLink(src)
                        ? [new ExternalHyperlink({ link: src, children: [new TextRun({ text: src, underline: {} })] })]
                        : [new TextRun({ text: src })]),
                ],
                spacing: { after: 200 },
            }),
        ];
    }
}

function isSafeLink(url: string): boolean {
    return /^(https?:\/\/|mailto:|tel:)/i.test(url);
}

/* ------------------------------------------------------------------------- */
/* Blocs personnalisés                                                        */
/* ------------------------------------------------------------------------- */

function cardParagraphs(
    kind: string,
    icon: string,
    url: string,
    caption?: string,
    extra?: string
): DocxBlock[] {
    const blocks: DocxBlock[] = [
        new Paragraph({
            children: [
                new TextRun({ text: `${icon} ${kind}`, bold: true, color: '99334C' }),
                ...(extra ? [new TextRun({ text: ` · ${extra}`, color: '6B7280' })] : []),
            ],
            spacing: { before: 200, after: 40 },
        }),
    ];

    if (url) {
        blocks.push(
            new Paragraph({
                children: isSafeLink(url)
                    ? [new ExternalHyperlink({ link: url, children: [new TextRun({ text: url, underline: {}, color: '1D4ED8' })] })]
                    : [new TextRun({ text: url })],
                spacing: { after: caption ? 40 : 200 },
            })
        );
    }
    if (caption) {
        blocks.push(
            new Paragraph({
                children: [new TextRun({ text: caption, italics: true, color: '6B7280' })],
                spacing: { after: 200 },
            })
        );
    }
    return blocks;
}

async function noteBlock(element: HTMLElement): Promise<DocxBlock[]> {
    const variant = NOTE_VARIANTS[element.getAttribute('data-variant') || 'note'] ?? NOTE_VARIANTS.note;
    const contentRoot = element.querySelector('.note-content');
    let children: DocxBlock[];

    if (contentRoot) {
        children = await htmlToDocxBlocksFromElement(contentRoot);
    } else {
        // Ancien encadré sans conteneur `.note-content` : on retire l'en-tête
        // déjà rendu par le tableau DOCX pour éviter le doublon.
        const clone = element.clone() as HTMLElement;
        clone.querySelectorAll('.note-header').forEach((node) => node.remove());
        children = await htmlToDocxBlocksFromElement(clone);
    }

    return [
        new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
                new TableRow({
                    children: [
                        new TableCell({
                            shading: { type: ShadingType.CLEAR, fill: variant.fill, color: 'auto' },
                            borders: {
                                top: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                bottom: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                right: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                left: { style: BorderStyle.SINGLE, size: 24, color: variant.color },
                            },
                            children: [
                                new Paragraph({
                                    children: [
                                        new TextRun({
                                            text: `${variant.icon} ${variant.title}`,
                                            bold: true,
                                            color: variant.color,
                                            size: 20,
                                        }),
                                    ],
                                    spacing: { after: 80 },
                                }),
                                ...(children.length > 0
                                    ? children
                                    : [new Paragraph({ children: [new TextRun({ text: '' })] })]),
                            ],
                        }),
                    ],
                }),
            ],
        }),
    ];
}

async function discoveryHint(element: HTMLElement): Promise<DocxBlock[]> {
    const title = element.getAttribute('data-title') || "Afficher l'indice";
    const contentRoot = element.querySelector('.discovery-hint-content');
    let children: DocxBlock[];

    if (contentRoot) {
        children = await htmlToDocxBlocksFromElement(contentRoot);
    } else {
        const clone = element.clone() as HTMLElement;
        clone.querySelectorAll('.discovery-hint-header').forEach((node) => node.remove());
        children = await htmlToDocxBlocksFromElement(clone);
    }
    return [
        new Paragraph({
            children: [new TextRun({ text: `📘 ${title}`, bold: true, color: '475569' })],
            spacing: { before: 200, after: 40 },
        }),
        ...(children.length > 0 ? children : []),
    ];
}

function embedBlock(element: HTMLElement): DocxBlock[] {
    const provider = element.getAttribute('data-provider') || 'external';
    const label = EMBED_LABELS[provider] || 'Contenu externe';
    const url = element.getAttribute('data-url') || element.getAttribute('data-embed-url') || '';
    const caption =
        element.querySelector('figcaption')?.textContent?.trim() ||
        element.getAttribute('data-caption') ||
        '';
    return cardParagraphs(label, '🔗', url, caption);
}

function mediaBlock(element: HTMLElement): DocxBlock[] {
    const media = element.querySelector('video, audio');
    const isAudio =
        element.getAttribute('data-media-type') === 'audio' ||
        media?.rawTagName?.toLowerCase() === 'audio';
    const src = media?.getAttribute('src') || element.getAttribute('src') || '';
    const caption =
        element.querySelector('figcaption')?.textContent?.trim() ||
        element.getAttribute('data-caption') ||
        '';
    return cardParagraphs(isAudio ? 'Audio' : 'Vidéo', isAudio ? '🎧' : '🎬', src, caption);
}

function quizBlock(element: HTMLElement): DocxBlock[] {
    const question = element.getAttribute('data-question') || '';
    let options: string[] = [];
    try {
        options = JSON.parse(element.getAttribute('data-options') || '[]');
    } catch {
        options = [];
    }
    const correct = Number(element.getAttribute('data-correct-index') || '0');

    const blocks: DocxBlock[] = [
        new Paragraph({
            children: [new TextRun({ text: `❓ ${question}`, bold: true })],
            spacing: { before: 200, after: 60 },
        }),
    ];

    options.forEach((option, index) => {
        blocks.push(
            new Paragraph({
                children: [
                    new TextRun({
                        text: `${index === correct ? '✅' : '▫️'} ${option}`,
                        bold: index === correct,
                        color: index === correct ? '047857' : undefined,
                    }),
                ],
                indent: { left: 360 },
                spacing: { after: 20 },
            })
        );
    });
    blocks.push(new Paragraph({ children: [new TextRun({ text: '' })], spacing: { after: 120 } }));
    return blocks;
}

function codeBlock(element: HTMLElement, kind: 'code' | 'diagram'): DocxBlock[] {
    const code = element.getAttribute('data-code') || '';
    const language = element.getAttribute('data-language') || (kind === 'diagram' ? 'mermaid' : '');
    return [
        new Paragraph({
            children: [
                new TextRun({
                    text: kind === 'diagram' ? '📊 Diagramme' : '💻 Code',
                    bold: true,
                    color: '99334C',
                }),
                ...(language ? [new TextRun({ text: ` · ${language}`, color: '6B7280' })] : []),
            ],
            spacing: { before: 200, after: 40 },
        }),
        new Paragraph({
            children: code.split('\n').flatMap((line, index) => [
                ...(index > 0 ? [new TextRun({ break: 1 })] : []),
                new TextRun({ text: line, font: MONO, size: 18 }),
            ]),
            shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' },
            spacing: { after: 200 },
        }),
    ];
}

function mathBlock(element: HTMLElement): DocxBlock[] {
    const tex = element.getAttribute('data-tex') || element.textContent || '';
    return [
        new Paragraph({
            children: [new TextRun({ text: tex, font: MONO, italics: true })],
            alignment: AlignmentType.CENTER,
            spacing: { before: 120, after: 200 },
        }),
    ];
}

/* ------------------------------------------------------------------------- */
/* Tableaux                                                                   */
/* ------------------------------------------------------------------------- */

async function tableBlock(element: HTMLElement): Promise<DocxBlock[]> {
    const rowElements = element.querySelectorAll('tr');
    if (rowElements.length === 0) return [];

    const rows: TableRow[] = [];
    for (const rowElement of rowElements) {
        const cellElements = rowElement.querySelectorAll('th, td');
        const cells: TableCell[] = [];

        for (const cellElement of cellElements) {
            const isHeader = tagName(cellElement) === 'th';
            const cellBlocks = await htmlToDocxBlocksFromElement(cellElement);
            const colSpan = Number(cellElement.getAttribute('colspan') || '1');
            const rowSpan = Number(cellElement.getAttribute('rowspan') || '1');

            cells.push(
                new TableCell({
                    children:
                        cellBlocks.length > 0
                            ? cellBlocks
                            : [new Paragraph({ children: [new TextRun({ text: '' })] })],
                    shading: isHeader
                        ? { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' }
                        : undefined,
                    columnSpan: colSpan > 1 ? colSpan : undefined,
                    rowSpan: rowSpan > 1 ? rowSpan : undefined,
                    width: {
                        size: Math.floor(100 / Math.max(cellElements.length, 1)),
                        type: WidthType.PERCENTAGE,
                    },
                })
            );
        }

        if (cells.length > 0) rows.push(new TableRow({ children: cells }));
    }

    if (rows.length === 0) return [];
    return [
        new Table({
            rows,
            width: { size: 100, type: WidthType.PERCENTAGE },
        }),
    ];
}

/* ------------------------------------------------------------------------- */
/* Parcours du document                                                       */
/* ------------------------------------------------------------------------- */

function headingParagraph(element: HTMLElement): Paragraph {
    const level = Number(tagName(element).replace('h', '')) || 1;
    const sizes: Record<number, number> = { 1: 32, 2: 28, 3: 24, 4: 22, 5: 20, 6: 18 };
    return new Paragraph({
        children: inlineChildren(element, { bold: true, color: '111827', size: sizes[level] }),
        spacing: { before: level <= 2 ? 300 : 200, after: 120 },
    });
}

async function listBlocks(element: HTMLElement): Promise<DocxBlock[]> {
    const ordered = tagName(element) === 'ol';
    const items = element.childNodes.filter((child) => tagName(child) === 'li') as HTMLElement[];
    const blocks: DocxBlock[] = [];

    for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        const prefix = ordered ? `${index + 1}. ` : '• ';
        blocks.push(
            new Paragraph({
                children: [new TextRun({ text: prefix }), ...inlineChildren(item)],
                indent: { left: 360, hanging: 180 },
                spacing: { after: 40 },
            })
        );
        // Sous-listes éventuelles
        for (const child of item.childNodes) {
            const tag = tagName(child);
            if (tag === 'ul' || tag === 'ol') {
                blocks.push(...(await listBlocks(child as HTMLElement)));
            }
        }
    }
    return blocks;
}

async function blockquote(element: HTMLElement): Promise<DocxBlock[]> {
    return [
        new Paragraph({
            children: inlineChildren(element, { italics: true, color: '4B5563' }),
            indent: { left: 480 },
            border: {
                left: { style: BorderStyle.SINGLE, size: 12, color: '99334C', space: 8 },
            },
            spacing: { before: 120, after: 200 },
        }),
    ];
}

async function preBlock(element: HTMLElement): Promise<DocxBlock[]> {
    const code = element.textContent || '';
    return [
        new Paragraph({
            children: code.split('\n').flatMap((line, index) => [
                ...(index > 0 ? [new TextRun({ break: 1 })] : []),
                new TextRun({ text: line, font: MONO, size: 18 }),
            ]),
            shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' },
            spacing: { before: 100, after: 200 },
        }),
    ];
}

async function parseBlockNode(node: HtmlNode): Promise<DocxBlock[]> {
    if (isText(node)) {
        const text = asText(node).trim();
        return text ? [new Paragraph({ children: [new TextRun({ text })] })] : [];
    }

    const element = node as HTMLElement;
    const tag = tagName(element);
    const dataType = element.getAttribute('data-type');

    if (tag === 'figure') {
        if (dataType === 'image') {
            const img = element.querySelector('img');
            return img ? imageParagraph(img) : [];
        }
        if (dataType === 'media-block') return mediaBlock(element);
        if (dataType === 'embed-block') return embedBlock(element);
        return htmlToDocxBlocksFromElement(element);
    }

    if (tag === 'img') return imageParagraph(element);
    if (tag === 'table') return tableBlock(element);
    if (tag === 'hr') {
        return [
            new Paragraph({
                border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'E5E7EB' } },
                spacing: { before: 120, after: 120 },
            }),
        ];
    }

    switch (dataType) {
        case 'note-block':
            return noteBlock(element);
        case 'discovery-hint':
            return discoveryHint(element);
        case 'media-block':
            return mediaBlock(element);
        case 'embed-block':
            return embedBlock(element);
        case 'math-block':
        case 'math-inline':
            return mathBlock(element);
        case 'quiz-block':
            return quizBlock(element);
        case 'code-runner-block':
            return codeBlock(element, 'code');
        case 'diagram-block':
            return codeBlock(element, 'diagram');
        case 'capture-zone':
            return cardParagraphs('Zone de capture', '📸', '', 'Emplacement réservé à une capture d’écran.');
        default:
            break;
    }

    if (/^h[1-6]$/.test(tag)) return [headingParagraph(element)];
    if (tag === 'ul' || tag === 'ol') return listBlocks(element);
    if (tag === 'blockquote') return blockquote(element);
    if (tag === 'pre') return preBlock(element);
    if (tag === 'p') {
        return [
            paragraphFromInline(element, {
                align: AlignmentType.JUSTIFIED,
                spacing: { after: 120 },
            }),
        ];
    }

    // Conteneur générique : on descend dans les enfants.
    return htmlToDocxBlocksFromElement(element);
}

async function htmlToDocxBlocksFromElement(element: HTMLElement | HtmlNode): Promise<DocxBlock[]> {
    const blocks: (DocxBlock | Promise<DocxBlock[]>)[] = [];
    for (const child of element.childNodes) {
        blocks.push(parseBlockNode(child));
    }
    const resolved = await Promise.all(blocks);
    return resolved.flat();
}

/** Point d'entrée : HTML TipTap → blocs DOCX. */
export async function htmlToDocxBlocks(html: string | null | undefined): Promise<DocxBlock[]> {
    if (!html) return [];
    const root = parse(html);
    return htmlToDocxBlocksFromElement(root);
}

/** Texte brut d'un nœud HTML (pour les titres / résumés). */
export function htmlToDocxText(html: string | null | undefined): string {
    if (!html) return '';
    return parse(html).textContent.replace(/\s+/g, ' ').trim();
}
