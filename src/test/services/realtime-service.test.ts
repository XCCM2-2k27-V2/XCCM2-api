import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { RestMock, publish, createTokenRequest } = vi.hoisted(() => {
    const publish = vi.fn();
    const createTokenRequest = vi.fn();
    // Comme le vrai client Ably, le constructeur refuse une clé absente.
    const RestMock = vi.fn(function (this: unknown, options: { key?: string }) {
        if (!options?.key) throw new Error("No authentication options provided");
        return { channels: { get: vi.fn(() => ({ publish })) }, auth: { createTokenRequest } };
    });
    return { RestMock, publish, createTokenRequest };
});

vi.mock("ably", () => ({ Rest: RestMock }));

const ORIGINAL_KEY = process.env.ABLY_API_KEY;

/** Recharge le module pour rejouer son initialisation avec l'environnement courant. */
async function loadService() {
    vi.resetModules();
    return (await import("@/services/realtime-service")).realtimeService;
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
    process.env.ABLY_API_KEY = ORIGINAL_KEY;
    vi.restoreAllMocks();
});

describe("realtimeService sans ABLY_API_KEY", () => {
    beforeEach(() => {
        delete process.env.ABLY_API_KEY;
    });

    it("se charge sans erreur (les routes qui l'importent restent utilisables)", async () => {
        await expect(loadService()).resolves.toBeDefined();
        expect(RestMock).not.toHaveBeenCalled();
    });

    it("ignore la diffusion sans lever d'erreur", async () => {
        const service = await loadService();

        await expect(service.broadcastStructureChange("demo", "STRUCTURE_CHANGED", {})).resolves.toBeUndefined();
        expect(publish).not.toHaveBeenCalled();
    });

    it("refuse de créer un jeton client avec un message explicite", async () => {
        const service = await loadService();
        await expect(service.createClientToken("u1")).rejects.toThrow(/ABLY_API_KEY/);
    });
});

describe("realtimeService avec ABLY_API_KEY", () => {
    beforeEach(() => {
        process.env.ABLY_API_KEY = "cle.test:secret";
    });

    it("diffuse l'événement sur le canal du projet, avec un seul client", async () => {
        const service = await loadService();

        await service.broadcastStructureChange("demo", "STRUCTURE_CHANGED", { id: "1" });
        await service.broadcastStructureChange("demo", "STRUCTURE_CHANGED", { id: "2" });

        expect(RestMock).toHaveBeenCalledTimes(1);
        expect(RestMock).toHaveBeenCalledWith({ key: "cle.test:secret" });
        expect(publish).toHaveBeenCalledWith("STRUCTURE_CHANGED", { id: "1" });
    });

    it("renvoie le jeton client sérialisé", async () => {
        createTokenRequest.mockResolvedValue({ keyName: "cle.test", clientId: "u1" });
        const service = await loadService();

        expect(JSON.parse(await service.createClientToken("u1"))).toEqual({ keyName: "cle.test", clientId: "u1" });
    });
});
