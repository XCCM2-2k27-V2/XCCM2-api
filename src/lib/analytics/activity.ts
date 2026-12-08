/**
 * @fileoverview Constantes du journal d'activité (LearningActivity).
 * Un fichier de route Next.js ne peut exporter que ses handlers HTTP :
 * les valeurs partagées avec les tests vivent donc ici.
 */

/** Temps maximal ajouté par un seul envoi (le lecteur envoie toutes les 30 s). */
export const MAX_DELTA_S = 120;
/** Marge tolérée entre le temps déclaré et le temps réellement écoulé depuis le dernier envoi. */
export const ELAPSED_MARGIN_S = 5;
/** Temps de lecture active cumulé à partir duquel une notion compte comme « lue » (évite de compter un survol). */
export const MIN_NOTION_READ_S = 10;
