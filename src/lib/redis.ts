import Redis from 'ioredis';

function createRedisClient(): Redis {
    const url = process.env.REDIS_URL;
    const common = {
        maxRetriesPerRequest: 1,
        connectTimeout: 1000,
        lazyConnect: true,
    };

    if (url) {
        return new Redis(url, common);
    }

    return new Redis({
        host: process.env.REDIS_HOST || '127.0.0.1',
        port: Number(process.env.REDIS_PORT || 6379),
        password: process.env.REDIS_PASSWORD || undefined,
        ...common,
    });
}

const client = createRedisClient();

/**
 * Script Lua du compteur à durée de vie, utilisé par incrWithTtl().
 * KEYS[1] = clé du compteur, ARGV[1] = durée de la fenêtre en secondes.
 *
 * Redis exécute un script Lua d'un seul bloc : aucune autre commande ne peut
 * s'intercaler entre l'incrément et la pose de l'expiration.
 * TTL vaut -1 quand la clé n'a pas d'expiration : c'est le cas au premier incrément,
 * et aussi pour une clé restée sans expiration après une panne. Dans les deux cas,
 * on (re)pose l'expiration, ce qui évite un compteur bloqué pour toujours.
 */
const INCR_WITH_TTL_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

let consecutiveErrors = 0;
const MAX_ERRORS = 3;
let lastErrorTime = 0;
const ERROR_COOLDOWN = 60000;

const redisWrapper = {
    async get(key: string): Promise<string | null> {
        if (consecutiveErrors >= MAX_ERRORS && Date.now() - lastErrorTime < ERROR_COOLDOWN) {
            return null;
        }

        try {
            const timeoutPromise = new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('Redis Timeout')), 1000)
            );
            const result = await Promise.race([client.get(key), timeoutPromise]);
            consecutiveErrors = 0;
            return result;
        } catch (error) {
            this.handleError(error);
            return null;
        }
    },

    async set(key: string, value: string, mode?: string, duration?: number): Promise<string | null> {
        if (consecutiveErrors >= MAX_ERRORS && Date.now() - lastErrorTime < ERROR_COOLDOWN) {
            return null;
        }

        try {
            const timeoutPromise = new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('Redis Timeout')), 1000)
            );

            const command =
                mode === 'EX' && duration
                    ? client.set(key, value, 'EX', duration)
                    : client.set(key, value);

            await Promise.race([command, timeoutPromise]);
            consecutiveErrors = 0;
            return 'OK';
        } catch (error) {
            this.handleError(error);
            return null;
        }
    },

    async del(...keys: string[]): Promise<number> {
        if (keys.length === 0) return 0;

        try {
            const result = await client.del(...keys);
            consecutiveErrors = 0;
            return result;
        } catch (error) {
            this.handleError(error);
            return 0;
        }
    },

    /**
     * Incrémente un compteur et lui fixe une durée de vie, en une seule opération atomique.
     * Utilisé par la limitation de débit (src/lib/rateLimit.ts).
     *
     * Avant, rateLimit faisait une lecture (GET) puis une écriture (SET) séparées :
     * deux requêtes simultanées pouvaient lire la même valeur et dépasser la limite.
     *
     * Suit le même modèle que get() et set() : disjoncteur et délai maximal d'1 seconde.
     *
     * @param key        Clé du compteur
     * @param ttlSeconds Durée de vie posée au premier incrément
     * @returns Le nouveau total et le temps restant avant expiration (en secondes),
     *          ou null si Redis est indisponible : l'appelant décide alors
     *          de laisser passer ou de bloquer.
     */
    async incrWithTtl(key: string, ttlSeconds: number): Promise<{ count: number; ttl: number } | null> {
        if (consecutiveErrors >= MAX_ERRORS && Date.now() - lastErrorTime < ERROR_COOLDOWN) {
            return null;
        }

        try {
            const timeoutPromise = new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('Redis Timeout')), 1000)
            );
            const result = (await Promise.race([
                client.eval(INCR_WITH_TTL_SCRIPT, 1, key, ttlSeconds),
                timeoutPromise,
            ])) as [number, number];
            consecutiveErrors = 0;
            return { count: Number(result[0]), ttl: Number(result[1]) };
        } catch (error) {
            this.handleError(error);
            return null;
        }
    },

    async keys(pattern: string): Promise<string[]> {
        try {
            const result = await client.keys(pattern);
            consecutiveErrors = 0;
            return result;
        } catch (error) {
            this.handleError(error);
            return [];
        }
    },

    handleError(error: unknown) {
        consecutiveErrors++;
        lastErrorTime = Date.now();
        const message = error instanceof Error ? error.message : String(error);
        console.error(`⚠️ Redis Error (${consecutiveErrors}/${MAX_ERRORS}):`, message);

        if (consecutiveErrors === MAX_ERRORS) {
            console.error('🚫 Redis Circuit Breaker: Cache disabled for 1 minute.');
        }
    },

    on(event: string, callback: () => void) {
        if (event === 'connect') callback();
        return this;
    },
};

export default redisWrapper;
