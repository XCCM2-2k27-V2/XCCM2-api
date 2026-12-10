import redis from '@/lib/redis';

/**
 * Service de gestion du cache Redis.
 * Le client (ioredis) ne stocke que des chaînes : les valeurs sont
 * converties en JSON à l'écriture et relues en JSON à la lecture.
 */
class CacheService {
    /**
     * Récupère une valeur du cache
     */
    async get<T>(key: string): Promise<T | null> {
        try {
            const data = await redis.get(key);
            if (!data) return null;
            try {
                return JSON.parse(data) as T;
            } catch {
                // Entrée illisible (écrite avant ce correctif, ex. "[object Object]") : on l'ignore
                await redis.del(key);
                return null;
            }
        } catch (error) {
            console.error(`Error getting cache key ${key}:`, error);
            return null;
        }
    }

    /**
     * Stocke une valeur dans le cache
     * @param key Clé
     * @param value Valeur
     * @param ttl Temps de vie en secondes (défaut 1h)
     */
    async set(key: string, value: any, ttl: number = 3600): Promise<void> {
        try {
            await redis.set(key, JSON.stringify(value), 'EX', ttl);
        } catch (error) {
            console.error(`Error setting cache key ${key}:`, error);
        }
    }

    /**
     * Supprime une clé du cache
     */
    async del(key: string): Promise<void> {
        try {
            await redis.del(key);
        } catch (error) {
            console.error(`Error deleting cache key ${key}:`, error);
        }
    }

    /**
     * Invalide la structure d'un projet pour tous les utilisateurs
     */
    async invalidateProjectStructure(pr_name: string): Promise<void> {
        await this.delByPattern(`project:structure:${pr_name}:*`);
    }

    /**
     * Supprime plusieurs clés correspondant à un pattern
     * Utile pour l'invalidation (ex: "projects:*")
     */
    async delByPattern(pattern: string): Promise<void> {
        try {
            const keys = await redis.keys(pattern);
            if (keys.length > 0) {
                await redis.del(...keys);
            }
        } catch (error) {
            console.error(`Error deleting cache pattern ${pattern}:`, error);
        }
    }
}

export const cacheService = new CacheService();
