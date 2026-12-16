/**
 * @fileoverview Module 8 — Comparaison de textes au niveau des mots.
 * Utilisé par le journal d'activité pour résumer une modification
 * (« +12 mots, −3 mots ») et en extraire un court aperçu.
 */

const BLOCK_END = /<\/(p|h[1-6]|li|div|blockquote|pre|tr|td|th)>|<br\s*\/?>/gi;

const ENTITIES: Record<string, string> = {
    "&nbsp;": " ",
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
    "&#x27;": "'",
};

/** Transforme du HTML en liste de mots (sans balises). */
export function htmlToWords(html: string | null | undefined): string[] {
    if (!html) return [];
    const text = html
        .replace(BLOCK_END, " ")
        .replace(/<[^>]*>/g, " ")
        .replace(/&[#a-z0-9]+;/gi, (e) => ENTITIES[e.toLowerCase()] ?? " ");
    return text.split(/\s+/).filter(Boolean);
}

export interface WordDiffSummary {
    added: number;
    removed: number;
    /** Premiers mots ajoutés (aperçu). */
    addedPreview: string;
    /** Premiers mots supprimés (aperçu). */
    removedPreview: string;
}

/** Au-delà, la partie centrale est comptée comme entièrement remplacée (évite un calcul trop lourd). */
const MAX_CELLS = 2_000_000;

/**
 * Compte les mots ajoutés et supprimés entre deux contenus HTML.
 * Préfixe et suffixe communs sont retirés avant le calcul (LCS) sur la partie modifiée.
 */
export function summarizeWordDiff(beforeHtml: string | null | undefined, afterHtml: string | null | undefined): WordDiffSummary {
    const a = htmlToWords(beforeHtml);
    const b = htmlToWords(afterHtml);

    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA--;
        endB--;
    }
    const midA = a.slice(start, endA);
    const midB = b.slice(start, endB);

    const addedWords: string[] = [];
    const removedWords: string[] = [];

    if (midA.length * midB.length > MAX_CELLS) {
        addedWords.push(...midB);
        removedWords.push(...midA);
    } else {
        const m = midA.length;
        const n = midB.length;
        const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
        for (let i = m - 1; i >= 0; i--) {
            for (let j = n - 1; j >= 0; j--) {
                dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
            }
        }
        let i = 0;
        let j = 0;
        while (i < m && j < n) {
            if (midA[i] === midB[j]) {
                i++;
                j++;
            } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                removedWords.push(midA[i++]);
            } else {
                addedWords.push(midB[j++]);
            }
        }
        while (i < m) removedWords.push(midA[i++]);
        while (j < n) addedWords.push(midB[j++]);
    }

    const preview = (words: string[]) => {
        const text = words.slice(0, 12).join(" ");
        return words.length > 12 ? `${text}…` : text;
    };

    return {
        added: addedWords.length,
        removed: removedWords.length,
        addedPreview: preview(addedWords),
        removedPreview: preview(removedWords),
    };
}
