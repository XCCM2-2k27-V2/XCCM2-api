import { Rest } from 'ably';

let client: Rest | null = null;

/** Le temps réel est optionnel : sans ABLY_API_KEY, l'application fonctionne sans diffusion. */
export function isRealtimeConfigured(): boolean {
    return !!process.env.ABLY_API_KEY?.trim();
}

/**
 * Client Ably créé au premier usage. Le créer au chargement du module ferait
 * échouer toutes les routes qui l'importent quand la clé est absente.
 */
function getAbly(): Rest {
    if (!client) {
        client = new Rest({ key: process.env.ABLY_API_KEY });
    }
    return client;
}

/**
 * Service de gestion des événements temps réel via Ably
 */
class RealtimeService {
    /**
     * Broadcast un événement de modification de structure
     * @param projectName - Nom du projet
     * @param event - Type d'événement (NOTION_UPDATED, STRUCTURE_REORDERED, etc.)
     * @param data - Données associées à l'événement
     */
    async broadcastStructureChange(
        projectName: string,
        event: string,
        data: any
    ): Promise<void> {
        if (!isRealtimeConfigured()) return;

        try {
            const channel = getAbly().channels.get(`project:${projectName}`);
            await channel.publish(event, data);
            console.log(`📡 Broadcasted ${event} to project:${projectName}`);
        } catch (error) {
            console.error('Error broadcasting event:', error);
        }
    }

    /**
     * Génère un token Ably pour l'authentification client
     * @param clientId - ID unique du client (userId)
     * @returns Token Ably temporaire
     */
    async createClientToken(clientId: string): Promise<string> {
        try {
            const tokenRequest = await getAbly().auth.createTokenRequest({ clientId });
            return JSON.stringify(tokenRequest);
        } catch (error) {
            console.error('Error creating Ably token:', error);
            throw error;
        }
    }
}

export const realtimeService = new RealtimeService();
