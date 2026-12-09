import { Rest } from 'ably';

/**
 * Client Ably serveur, créé à la première utilisation.
 * Sans ABLY_API_KEY (développement local), le temps réel est désactivé : le
 * constructeur Ably lèverait une erreur au chargement du module et ferait
 * échouer toutes les routes qui importent ce service.
 */
let ablyClient: Rest | null | undefined;

function getAblyClient(): Rest | null {
    if (ablyClient === undefined) {
        const key = process.env.ABLY_API_KEY;
        ablyClient = key ? new Rest({ key }) : null;
        if (!ablyClient) {
            console.warn('[realtime] ABLY_API_KEY absent : diffusion temps réel désactivée.');
        }
    }
    return ablyClient;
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
        const ably = getAblyClient();
        if (!ably) return;
        try {
            const channel = ably.channels.get(`project:${projectName}`);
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
        const ably = getAblyClient();
        if (!ably) {
            throw new Error('Temps réel indisponible : ABLY_API_KEY non configuré');
        }
        try {
            const tokenRequest = await ably.auth.createTokenRequest({ clientId });
            return JSON.stringify(tokenRequest);
        } catch (error) {
            console.error('Error creating Ably token:', error);
            throw error;
        }
    }
}

export const realtimeService = new RealtimeService();
