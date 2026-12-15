/**
 * @fileoverview Langue dans laquelle l'API s'adresse à une personne (courriels).
 *
 * Ordre de choix :
 *   1. la langue enregistrée dans le profil (User.settings.language) ;
 *   2. la langue du navigateur qui a fait la demande (en-tête Accept-Language) ;
 *   3. le français.
 */
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from "@/utils/validation";

export type AppLocale = SupportedLanguage;
export const DEFAULT_LOCALE: AppLocale = "fr";

/** Ramène une valeur ("en-US", "EN", "fr_CA"…) à une langue prise en charge, ou null. */
export function normalizeLocale(value: unknown): AppLocale | null {
    if (typeof value !== "string") return null;
    const base = value.trim().toLowerCase().split(/[-_]/)[0];
    return (SUPPORTED_LANGUAGES as readonly string[]).includes(base) ? (base as AppLocale) : null;
}

/**
 * Première langue prise en charge dans un en-tête Accept-Language,
 * en respectant les poids q (ex. "de-DE,en;q=0.8,fr;q=0.5" → "en").
 */
export function localeFromAcceptLanguage(header: string | null | undefined): AppLocale | null {
    if (!header) return null;
    const ranked = header
        .split(",")
        .map((part, index) => {
            const [tag, ...params] = part.trim().split(";");
            const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
            return { tag, q: q ? Number(q.slice(2)) || 0 : 1, index };
        })
        .filter((entry) => entry.tag && entry.q > 0)
        .sort((a, b) => b.q - a.q || a.index - b.index);
    for (const { tag } of ranked) {
        const locale = normalizeLocale(tag);
        if (locale) return locale;
    }
    return null;
}

/** Langue enregistrée dans les préférences d'un utilisateur (champ JSON settings). */
export function localeFromSettings(settings: unknown): AppLocale | null {
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) return null;
    return normalizeLocale((settings as Record<string, unknown>).language);
}
