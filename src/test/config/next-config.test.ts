import { describe, it, expect } from 'vitest';
import nextConfig from '../../../next.config';

function toBytes(value: string): number {
    const match = /^(\d+(?:\.\d+)?)\s*(kb|mb)$/i.exec(value);
    if (!match) return Number.NaN;
    return Number(match[1]) * (match[2].toLowerCase() === 'mb' ? 1024 * 1024 : 1024);
}

describe('next.config — limite du corps pour /api/upload', () => {
    it('laisse passer une vidéo de 100 Mo (plus l’enveloppe multipart)', () => {
        const limit = nextConfig.experimental?.middlewareClientMaxBodySize;
        expect(limit).toBeDefined();
        expect(toBytes(String(limit))).toBeGreaterThan(100 * 1024 * 1024);
    });
});
