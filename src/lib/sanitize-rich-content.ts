/**
 * Assainissement du contenu riche enregistré côté API.
 *
 * Défense en profondeur : même si l'éditeur valide déjà les liens, on ne fait
 * jamais confiance au HTML envoyé par un client. Les iframes arbitraires, les
 * scripts et les URL dangereuses sont supprimés avant persistance.
 */
import { parse, type HTMLElement } from 'node-html-parser';

const DEFAULT_EMBED_ORIGINS = [
    'https://www.youtube-nocookie.com',
    'https://www.youtube.com',
    'https://player.vimeo.com',
    'https://www.dailymotion.com',
    'https://geo.dailymotion.com',
    'https://www.loom.com',
    'https://docs.google.com',
];

const EMBED_PROVIDERS = new Set(['youtube', 'vimeo', 'dailymotion', 'loom', 'google-slides']);

function escapeAttribute(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function buildSafeIframe(embedUrl: string, title?: string | null): string {
    return `<iframe src="${escapeAttribute(embedUrl)}" title="${escapeAttribute(
        title || 'Contenu externe'
    )}" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen="true" referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"></iframe>`;
}

function providerFromEmbedUrl(value: string | null | undefined): string | null {
    if (!value) return null;
    try {
        const host = new URL(value).hostname.replace(/^www\./, '').toLowerCase();
        if (host === 'youtube-nocookie.com' || host === 'youtube.com' || host === 'youtu.be') return 'youtube';
        if (host === 'player.vimeo.com' || host === 'vimeo.com') return 'vimeo';
        if (host === 'dailymotion.com' || host === 'geo.dailymotion.com' || host === 'dai.ly') return 'dailymotion';
        if (host === 'loom.com') return 'loom';
        if (host === 'docs.google.com') return 'google-slides';
    } catch {
        /* URL invalide */
    }
    return null;
}

function allowedEmbedOrigins(): string[] {
    const raw = process.env.ALLOWED_EMBED_ORIGINS;
    const values = raw
        ? raw.split(',').map((value) => value.trim()).filter(Boolean)
        : DEFAULT_EMBED_ORIGINS;
    return values.map((value) => {
        try {
            return new URL(value).origin;
        } catch {
            return value;
        }
    });
}

function isHttpUrl(value: string | null | undefined): boolean {
    if (!value) return false;
    try {
        const url = new URL(value, 'https://local.invalid');
        return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
        return false;
    }
}

function isAllowedEmbedUrl(value: string | null | undefined): boolean {
    if (!isHttpUrl(value)) return false;
    try {
        const origin = new URL(value as string).origin;
        return allowedEmbedOrigins().includes(origin);
    } catch {
        return false;
    }
}

function isSafeMediaUrl(value: string | null | undefined): boolean {
    if (!value) return false;
    if (value.startsWith('/') || value.startsWith('blob:')) return true;
    return isHttpUrl(value);
}

function isSafeLink(value: string | null | undefined): boolean {
    if (!value) return false;
    const trimmed = value.trim();
    if (trimmed.startsWith('#') || trimmed.startsWith('/')) return true;
    if (/^(mailto:|tel:)/i.test(trimmed)) return true;
    return isHttpUrl(trimmed);
}

function isSafeImageUrl(value: string | null | undefined): boolean {
    if (!value) return false;
    if (value.startsWith('data:image/')) return true;
    return isSafeMediaUrl(value);
}

function cleanAttributes(element: HTMLElement): void {
    for (const attr of Object.keys(element.attributes)) {
        const lower = attr.toLowerCase();
        if (lower.startsWith('on')) {
            element.removeAttribute(attr);
            continue;
        }
        if (lower === 'srcdoc' || lower === 'formaction') {
            element.removeAttribute(attr);
            continue;
        }
        if (['href', 'xlink:href'].includes(lower)) {
            if (!isSafeLink(element.getAttribute(attr))) element.removeAttribute(attr);
            continue;
        }
        if (lower === 'src') {
            if (!isSafeImageUrl(element.getAttribute(attr))) element.removeAttribute(attr);
        }
    }
}

export interface SanitizeRichContentOptions {
    /** Supprime les blocs média/embed invalides (par défaut true). */
    dropInvalidMedia?: boolean;
}

/**
 * Nettoie un fragment HTML TipTap avant persistance.
 * Retourne le HTML assaini (jamais null).
 */
export function sanitizeRichContent(
    html: string | null | undefined,
    options: SanitizeRichContentOptions = {}
): string {
    if (!html) return '';
    const { dropInvalidMedia = true } = options;
    const root = parse(html);

    // Éléments actifs interdits.
    root.querySelectorAll('script, object, embed, base, meta, link').forEach((element) => element.remove());

    // Contenus externes : uniquement les fournisseurs en liste blanche.
    const safeEmbeds: Array<{ element: HTMLElement; embedUrl: string }> = [];
    root.querySelectorAll('figure[data-type="embed-block"]').forEach((element) => {
        const rawProvider = element.getAttribute('data-provider') || '';
        const iframe = element.querySelector('iframe');
        const embedUrl =
            element.getAttribute('data-embed-url') || iframe?.getAttribute('src') || null;
        const provider = rawProvider || providerFromEmbedUrl(embedUrl) || '';
        const originalUrl = element.getAttribute('data-url') || '';

        const valid =
            EMBED_PROVIDERS.has(provider) &&
            isAllowedEmbedUrl(embedUrl) &&
            (!originalUrl || isHttpUrl(originalUrl));

        if (!valid) {
            if (dropInvalidMedia) element.remove();
            else if (iframe) iframe.remove();
            return;
        }

        // On ne conserve jamais l'iframe fournie par le client : elle sera
        // reconstruite plus bas avec des attributs sûrs.
        element.setAttribute('data-provider', provider);
        if (embedUrl) element.setAttribute('data-embed-url', embedUrl);
        if (!originalUrl && embedUrl) element.setAttribute('data-url', embedUrl);
        iframe?.remove();
        if (embedUrl) safeEmbeds.push({ element, embedUrl });
    });

    // Iframes hors bloc embed : suppression systématique.
    root.querySelectorAll('iframe').forEach((element) => element.remove());

    // Reconstruction des iframes validées (uniquement les URL en liste blanche).
    for (const { element, embedUrl } of safeEmbeds) {
        const frame = element.querySelector('.embed-frame') || element;
        const iframeNode = parse(buildSafeIframe(embedUrl)).firstChild;
        if (iframeNode) frame.appendChild(iframeNode as any);
    }

    // Médias : source http(s) / relative uniquement.
    root.querySelectorAll('figure[data-type="media-block"]').forEach((element) => {
        const media = element.querySelector('video, audio');
        const src = media?.getAttribute('src') || element.getAttribute('src') || '';
        if (!isSafeMediaUrl(src)) {
            if (dropInvalidMedia) element.remove();
            else {
                media?.removeAttribute('src');
                element.removeAttribute('src');
            }
        }
    });

    // Attributs actifs / URL dangereuses.
    root.querySelectorAll('*').forEach((element) => cleanAttributes(element));

    return root.toString();
}

/** True si le contenu contient au moins un bloc de contenu externe valide. */
export function hasValidEmbedBlock(html: string | null | undefined): boolean {
    if (!html) return false;
    const root = parse(html);
    return root.querySelectorAll('figure[data-type="embed-block"]').some((element) => {
        const iframe = element.querySelector('iframe');
        const embedUrl =
            element.getAttribute('data-embed-url') || iframe?.getAttribute('src') || null;
        const provider =
            element.getAttribute('data-provider') || providerFromEmbedUrl(embedUrl) || '';
        return EMBED_PROVIDERS.has(provider) && isAllowedEmbedUrl(embedUrl);
    });
}
