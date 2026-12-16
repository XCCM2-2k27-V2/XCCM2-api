/**
 * @fileoverview Module 8 — Annonces de l'API au serveur Synapse (collaboration temps réel).
 *
 * - Restauration de version : Synapse garde en mémoire les documents ouverts par les éditeurs
 *   connectés. Sans annonce, l'ancien contenu resterait affiché et serait réenregistré
 *   par-dessus la version restaurée.
 * - Retrait d'un collaborateur : Synapse ferme ses connexions ouvertes ; à la reconnexion,
 *   il n'a plus accès au projet.
 *
 * Les appels sont authentifiés par un jeton court signé avec JWT_SECRET (partagé par l'API
 * et Synapse) et réservé à cet usage (scope "synapse-internal").
 */
import { SignJWT } from "jose";

export const SYNAPSE_RESTORE_PATH = "/internal/restore";
export const SYNAPSE_REVOKE_PATH = "/internal/revoke-access";
export const SYNAPSE_INTERNAL_SCOPE = "synapse-internal";

export type RestoredDocument = { name: string; html: string };

/** Adresse HTTP de Synapse : SYNAPSE_INTERNAL_URL, sinon SYNAPSE_PUBLIC_URL (ws → http). */
export function synapseHttpUrl(): string {
    const raw = process.env.SYNAPSE_INTERNAL_URL || process.env.SYNAPSE_PUBLIC_URL || "ws://localhost:1234";
    return raw.replace(/^ws(s?):\/\//, "http$1://").replace(/\/$/, "");
}

/** Appel interne à Synapse. Ne lève jamais d'erreur ; renvoie false si Synapse n'a pas confirmé. */
async function postToSynapse(path: string, body: unknown): Promise<boolean> {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
        console.warn("[synapse-notify] JWT_SECRET absent : annonce non envoyée à Synapse");
        return false;
    }
    try {
        const token = await new SignJWT({ scope: SYNAPSE_INTERNAL_SCOPE })
            .setProtectedHeader({ alg: "HS256" })
            .setIssuedAt()
            .setExpirationTime("1m")
            .sign(new TextEncoder().encode(secret));
        const res = await fetch(`${synapseHttpUrl()}${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
            console.warn(`[synapse-notify] Synapse a répondu ${res.status} sur ${path}`);
            return false;
        }
        return true;
    } catch (err) {
        console.warn("[synapse-notify] Synapse injoignable :", err instanceof Error ? err.message : err);
        return false;
    }
}

/** Envoie à Synapse le contenu restauré des granules (la restauration en base est déjà faite). */
export async function notifySynapseRestore(documents: RestoredDocument[]): Promise<boolean> {
    if (documents.length === 0) return true;
    return postToSynapse(SYNAPSE_RESTORE_PATH, { documents });
}

/** Demande à Synapse de fermer les connexions d'un collaborateur retiré d'un projet. */
export async function notifySynapseAccessRevoked(userId: string): Promise<boolean> {
    return postToSynapse(SYNAPSE_REVOKE_PATH, { userId });
}
