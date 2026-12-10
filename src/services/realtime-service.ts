import { Rest } from 'ably';

const ablyApiKey = process.env.ABLY_API_KEY?.trim();

// Client Ably côté serveur. Sans clé (développement local), le temps réel est
// désactivé : les diffusions sont ignorées au lieu de faire échouer les routes.
const ably = ablyApiKey ? new Rest({ key: ablyApiKey }) : null;
if (!ably) {
    console.warn('⚠️ ABLY_API_KEY absente : notifications temps réel (structure, commentaires) désactivées.');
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
        if (!ably) {
            throw new Error('Temps réel indisponible : ABLY_API_KEY non configurée sur le serveur.');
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
