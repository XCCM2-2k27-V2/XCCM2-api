import { Rest } from 'ably';

const ablyApiKey = process.env.ABLY_API_KEY;

// Initialisation du client Ably côté serveur.
// Sans clé (environnement local), le temps réel est désactivé au lieu de faire
// planter au chargement toutes les routes qui importent ce service.
const ably = ablyApiKey ? new Rest({ key: ablyApiKey }) : null;
if (!ably) {
    console.warn('[realtime] ABLY_API_KEY absent : diffusion temps réel désactivée.');
}

/**
 * Service de gestion des événements temps réel via Ably
 */
class RealtimeService {
    /** Vrai si une clé Ably est configurée. */
    get isEnabled(): boolean {
        return ably !== null;
    }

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
