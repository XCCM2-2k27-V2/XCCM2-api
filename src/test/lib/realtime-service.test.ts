import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { publish, Rest } = vi.hoisted(() => {
    const publish = vi.fn();
    // Comme le vrai client Ably : refuse de se construire sans clé.
    const Rest = vi.fn(function (this: any, options: { key?: string }) {
        if (!options.key) throw new Error("No authentication options provided");
        this.channels = { get: () => ({ publish }) };
    });
    return { publish, Rest };
});
vi.mock("ably", () => ({ Rest }));

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
});
afterEach(() => vi.unstubAllEnvs());

describe("realtime-service", () => {
    it("se charge et ignore la diffusion sans ABLY_API_KEY", async () => {
        vi.stubEnv("ABLY_API_KEY", "");
        const { realtimeService, isRealtimeConfigured } = await import("@/services/realtime-service");

        expect(isRealtimeConfigured()).toBe(false);
        await expect(
            realtimeService.broadcastStructureChange("Cours", "STRUCTURE_CHANGED", {})
        ).resolves.toBeUndefined();
        expect(Rest).not.toHaveBeenCalled();
    });

    it("diffuse avec un seul client quand la clé est présente", async () => {
        vi.stubEnv("ABLY_API_KEY", "app.key:secret");
        const { realtimeService } = await import("@/services/realtime-service");

        await realtimeService.broadcastStructureChange("Cours", "A", { n: 1 });
        await realtimeService.broadcastStructureChange("Cours", "B", { n: 2 });

        expect(Rest).toHaveBeenCalledTimes(1);
        expect(publish).toHaveBeenCalledWith("A", { n: 1 });
        expect(publish).toHaveBeenCalledWith("B", { n: 2 });
    });
});
