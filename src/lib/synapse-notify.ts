/**
 * @fileoverview Module 8 — Annonce d'une restauration de version au serveur Synapse.
 *
 * Synapse garde en mémoire les documents ouverts par les éditeurs connectés. Sans cette
 * annonce, l'ancien contenu resterait affiché et serait réenregistré par-dessus la version
 * restaurée. L'appel est authentifié par un jeton court signé avec JWT_SECRET (partagé
 * par l'API et Synapse) et réservé à cet usage (scope "synapse-restore").
 */
import { SignJWT } from "jose";

export const SYNAPSE_RESTORE_PATH = "/internal/restore";
export const SYNAPSE_RESTORE_SCOPE = "synapse-restore";

export type RestoredDocument = { name: string; html: string };

/** Adresse HTTP de Synapse : SYNAPSE_INTERNAL_URL, sinon SYNAPSE_PUBLIC_URL (ws → http). */
export function synapseHttpUrl(): string {
    const raw = process.env.SYNAPSE_INTERNAL_URL || process.env.SYNAPSE_PUBLIC_URL || "ws://localhost:1234";
    return raw.replace(/^ws(s?):\/\//, "http$1://").replace(/\/$/, "");
}

/**
 * Envoie à Synapse le contenu restauré des granules. Ne lève jamais d'erreur :
 * la restauration en base est déjà faite ; renvoie false si Synapse n'a pas confirmé.
 */
export async function notifySynapseRestore(documents: RestoredDocument[]): Promise<boolean> {
    if (documents.length === 0) return true;
    const secret = process.env.JWT_SECRET;
    if (!secret) {
        console.warn("[synapse-notify] JWT_SECRET absent : restauration non annoncée à Synapse");
        return false;
    }
    try {
        const token = await new SignJWT({ scope: SYNAPSE_RESTORE_SCOPE })
            .setProtectedHeader({ alg: "HS256" })
            .setIssuedAt()
            .setExpirationTime("1m")
            .sign(new TextEncoder().encode(secret));
        const res = await fetch(`${synapseHttpUrl()}${SYNAPSE_RESTORE_PATH}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({ documents }),
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
            console.warn(`[synapse-notify] Synapse a répondu ${res.status}`);
            return false;
        }
        return true;
    } catch (err) {
        console.warn("[synapse-notify] Synapse injoignable :", err instanceof Error ? err.message : err);
        return false;
    }
}
