/**
 * @fileoverview Assainissement du HTML reçu par l'API avant enregistrement.
 *
 * Le contenu des granules (introductions, notions), les publications du
 * marketplace et le HTML produit par l'IA sont affichés tels quels chez les
 * autres utilisateurs. Un contenu malveillant (`<script>`, `onerror=…`,
 * `javascript:`) y deviendrait une faille XSS stockée. L'interface assainit
 * aussi à l'affichage (lib/sanitizeHtml.ts côté web) : les deux protections se
 * complètent, celle-ci couvre les autres clients (export, plugin Moodle, LMS).
 *
 * Les attributs des blocs de l'éditeur sont gardés : les blocs Tiptap écrivent
 * leurs données dans des attributs libres (data-type, data-tex, question…).
 * Seuls les attributs d'événement (on*) et les URL dangereuses sont retirés.
 */
import sanitize from "sanitize-html";

const ALLOWED_TAGS = [
    ...sanitize.defaults.allowedTags,
    "img", "span", "div", "u", "s", "del", "ins", "mark", "sub", "sup",
    "h1", "h2", "h3", "h4", "h5", "h6", "figure", "figcaption",
    "video", "audio", "source", "track", "details", "summary", "colgroup", "col",
];

const URL_ATTRS = new Set(["href", "src", "action", "formaction", "poster", "xlink:href"]);
const SAFE_SCHEMES = ["http", "https", "mailto", "tel"];

/** Vrai si une URL ne peut pas exécuter de code (javascript:, vbscript:, data: hors image). */
function isSafeUrl(value: string, tag: string): boolean {
    // Les navigateurs ignorent les espaces et caractères de contrôle dans le schéma.
    // eslint-disable-next-line no-control-regex
    const v = value.replace(/[\u0000- ]/g, "").toLowerCase();
    const scheme = /^([a-z][a-z0-9+.-]*):/.exec(v)?.[1];
    if (!scheme) return true; // URL relative, ancre ou chemin
    if (SAFE_SCHEMES.includes(scheme)) return true;
    return scheme === "data" && tag === "img" && /^data:image\/(png|jpe?g|gif|webp|avif);/.test(v);
}

const OPTIONS: sanitize.IOptions = {
    allowedTags: ALLOWED_TAGS,
    // Tous les attributs sont admis ici ; transformTags retire ensuite ceux qui sont dangereux.
    allowedAttributes: false,
    allowedSchemes: SAFE_SCHEMES,
    allowedSchemesByTag: { img: ["http", "https", "data"] },
    allowedSchemesAppliedToAttributes: ["href", "src", "cite", "poster"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    nonTextTags: ["script", "style", "textarea", "option", "noscript", "iframe", "object", "embed"],
    transformTags: {
        "*": (tagName, attribs) => {
            const clean: Record<string, string> = {};
            for (const [name, value] of Object.entries(attribs)) {
                const lower = name.toLowerCase();
                if (lower.startsWith("on")) continue;
                if (lower === "srcdoc" || lower === "formaction") continue;
                if (URL_ATTRS.has(lower) && !isSafeUrl(value, tagName)) continue;
                if (lower === "style" && /expression\s*\(|url\s*\(\s*['"]?\s*javascript:/i.test(value)) continue;
                clean[name] = value;
            }
            if (tagName === "a" && clean.target === "_blank") clean.rel = "noopener noreferrer";
            return { tagName, attribs: clean };
        },
    },
};

/** Renvoie une version sûre du HTML, à enregistrer ou à renvoyer à un client. */
export function sanitizeRichHtml(html: string): string {
    if (!html) return html;
    return sanitize(html, OPTIONS);
}

/**
 * Assainit toutes les chaînes contenant du HTML dans une valeur JSON
 * (structure d'une partie publiée sur le marketplace, actions de l'IA…).
 */
export function sanitizeDeep<T>(value: T): T {
    if (typeof value === "string") {
        // Seules les chaînes qui contiennent une balise sont traitées : « A < B » reste intact.
        return (/<[a-z!/?]/i.test(value) ? sanitizeRichHtml(value) : value) as T;
    }
    if (Array.isArray(value)) return value.map((v) => sanitizeDeep(v)) as T;
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = sanitizeDeep(v);
        return out as T;
    }
    return value;
}

/**
 * Contenu du marketplace : du HTML, une structure JSON, ou du JSON sérialisé
 * dans une chaîne. La forme d'origine est conservée.
 */
export function sanitizeMarketplaceContent(content: unknown): unknown {
    if (typeof content !== "string") return sanitizeDeep(content);
    const trimmed = content.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
            return JSON.stringify(sanitizeDeep(JSON.parse(trimmed)));
        } catch {
            // Pas du JSON : traité comme du HTML.
        }
    }
    return sanitizeRichHtml(content);
}
