/**
 * Préparation du HTML pour les exports (PDF, DOCX, aperçus statiques).
 *
 * - supprime les iframes / scripts et transforme les contenus externes et
 *   médias en fac-similés statiques (vignette + lien) ;
 * - neutralise les URL dangereuses et les gestionnaires d'événements.
 *
 * Le HTML éditeur n'est jamais injecté tel quel dans un navigateur headless.
 */
import { parse, type HTMLElement } from 'node-html-parser';

const PROVIDER_LABELS: Record<string, string> = {
    youtube: 'YouTube',
    vimeo: 'Vimeo',
    dailymotion: 'Dailymotion',
    loom: 'Loom',
    'google-slides': 'Google Slides',
};

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Vignette déterministe pour les fournisseurs qui en exposent une. */
export function getEmbedThumbnail(provider: string | null, embedUrl: string | null): string | null {
    if (provider !== 'youtube' || !embedUrl) return null;
    const match = embedUrl.match(/\/embed\/([A-Za-z0-9_-]{11})/);
    return match ? `https://i.ytimg.com/vi/${match[1]}/hqdefault.jpg` : null;
}

function buildEmbedCard(element: HTMLElement): string {
    const provider = element.getAttribute('data-provider') || 'external';
    const label = PROVIDER_LABELS[provider] || 'Contenu externe';
    const url = element.getAttribute('data-url') || element.getAttribute('data-embed-url') || '';
    const embedUrl = element.getAttribute('data-embed-url') || null;
    const caption =
        element.querySelector('figcaption')?.textContent?.trim() ||
        element.getAttribute('data-caption') ||
        '';
    const thumbnail = getEmbedThumbnail(provider, embedUrl);

    return `
        <div class="embed-export">
            ${thumbnail
            ? `<img class="embed-export-thumb" src="${escapeHtml(thumbnail)}" alt="${escapeHtml(label)}" loading="lazy" />`
            : `<div class="embed-export-thumb embed-export-thumb--placeholder">▶</div>`}
            <div class="embed-export-body">
                <div class="embed-export-provider">${escapeHtml(label)}</div>
                ${url ? `<a class="embed-export-link" href="${escapeHtml(url)}">Ouvrir le contenu externe</a>` : ''}
                ${caption ? `<div class="embed-export-caption">${escapeHtml(caption)}</div>` : ''}
            </div>
        </div>
    `;
}

function buildMediaCard(element: HTMLElement): string {
    const media = element.querySelector('video, audio');
    const isAudio =
        element.getAttribute('data-media-type') === 'audio' ||
        media?.rawTagName?.toLowerCase() === 'audio';
    const src = media?.getAttribute('src') || element.getAttribute('src') || '';
    const poster = media?.getAttribute('poster') || '';
    const caption =
        element.querySelector('figcaption')?.textContent?.trim() ||
        element.getAttribute('data-caption') ||
        '';

    return `
        <div class="media-export ${isAudio ? 'media-export--audio' : 'media-export--video'}">
            ${!isAudio && poster
            ? `<img class="media-export-poster" src="${escapeHtml(poster)}" alt="${escapeHtml(caption || 'Vidéo')}" loading="lazy" />`
            : `<div class="media-export-icon">${isAudio ? '🎧' : '🎬'}</div>`}
            <div class="media-export-body">
                <div class="media-export-kind">${isAudio ? 'Audio' : 'Vidéo'}</div>
                ${src ? `<a class="media-export-link" href="${escapeHtml(src)}">Ouvrir le média</a>` : ''}
                ${caption ? `<div class="media-export-caption">${escapeHtml(caption)}</div>` : ''}
            </div>
        </div>
    `;
}

function buildQuizCard(element: HTMLElement): string {
    const question = element.getAttribute('data-question') || '';
    let options: string[] = [];
    try {
        options = JSON.parse(element.getAttribute('data-options') || '[]');
    } catch {
        options = [];
    }
    const correct = Number(element.getAttribute('data-correct-index') || '0');
    const items = options
        .map(
            (option, index) =>
                `<li>${index === correct ? '✅ ' : ''}${escapeHtml(String(option))}</li>`
        )
        .join('');
    return `
        <div class="quiz-block-export">
            <div class="quiz-question">${escapeHtml(question || 'Question')}</div>
            ${items ? `<ul>${items}</ul>` : ''}
        </div>
    `;
}

function buildCodeCard(element: HTMLElement, kind: 'code' | 'diagram'): string {
    const code = element.getAttribute('data-code') || '';
    const language = element.getAttribute('data-language') || (kind === 'diagram' ? 'mermaid' : '');
    return `
        <div class="${kind === 'diagram' ? 'diagram-export' : 'code-runner-export'}">
            ${language ? `<div class="media-export-kind">${escapeHtml(language)}</div>` : ''}
            <pre>${escapeHtml(code)}</pre>
        </div>
    `;
}

function buildCaptureCard(): string {
    return `
        <div class="media-export">
            <div class="media-export-icon">📸</div>
            <div class="media-export-body">
                <div class="media-export-kind">Zone de capture</div>
                <div class="media-export-caption">Emplacement réservé à une capture d'écran.</div>
            </div>
        </div>
    `;
}

export interface PrepareExportOptions {
    /** Remplace les contenus externes / médias par des cartes statiques. */
    staticMedia?: boolean;
}

/**
 * Nettoie et prépare un fragment HTML pour l'export.
 * Retourne un fragment HTML sûr à insérer dans un document d'impression.
 */
export function prepareHtmlForExport(
    html: string | null | undefined,
    options: PrepareExportOptions = {}
): string {
    if (!html) return '';
    const { staticMedia = true } = options;
    const root = parse(html);

    // 1. Neutraliser les éléments actifs.
    root.querySelectorAll('script, iframe, object, embed').forEach((element) => element.remove());

    // 2. Transformations statiques des médias / contenus externes.
    if (staticMedia) {
        root.querySelectorAll('figure[data-type="embed-block"]').forEach((element) => {
            element.replaceWith(parse(buildEmbedCard(element)) as any);
        });
        root.querySelectorAll('figure[data-type="media-block"]').forEach((element) => {
            element.replaceWith(parse(buildMediaCard(element)) as any);
        });
        root.querySelectorAll('div[data-type="quiz-block"]').forEach((element) => {
            element.replaceWith(parse(buildQuizCard(element)) as any);
        });
        root.querySelectorAll('div[data-type="code-runner-block"]').forEach((element) => {
            element.replaceWith(parse(buildCodeCard(element, 'code')) as any);
        });
        root.querySelectorAll('div[data-type="diagram-block"]').forEach((element) => {
            element.replaceWith(parse(buildCodeCard(element, 'diagram')) as any);
        });
        root.querySelectorAll('div[data-type="capture-zone"]').forEach((element) => {
            element.replaceWith(parse(buildCaptureCard()) as any);
        });
    }

    // 3. Supprimer les attributs actifs et les URL dangereuses.
    root.querySelectorAll('*').forEach((element) => {
        for (const attr of Object.keys(element.attributes)) {
            const lower = attr.toLowerCase();
            if (lower.startsWith('on')) {
                element.removeAttribute(attr);
                continue;
            }
            if (lower === 'href' || lower === 'src' || lower === 'xlink:href') {
                const value = (element.getAttribute(attr) || '').trim().toLowerCase();
                if (value.startsWith('javascript:') || value.startsWith('data:text/html')) {
                    element.removeAttribute(attr);
                }
            }
        }
    });

    return root.toString();
}
