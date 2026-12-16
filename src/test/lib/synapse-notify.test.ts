import { describe, it, expect, vi, afterEach } from "vitest";
import { jwtVerify } from "jose";
import {
    notifySynapseAccessRevoked,
    notifySynapseRestore,
    synapseHttpUrl,
    SYNAPSE_INTERNAL_SCOPE,
    SYNAPSE_RESTORE_PATH,
    SYNAPSE_REVOKE_PATH,
} from "@/lib/synapse-notify";

const SECRET = "secret-de-test-assez-long-pour-hs256";

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe("synapse-notify (module 8)", () => {
    it("déduit l'adresse HTTP de Synapse de son adresse WebSocket", () => {
        vi.stubEnv("SYNAPSE_INTERNAL_URL", "");
        vi.stubEnv("SYNAPSE_PUBLIC_URL", "wss://synapse.example/");
        expect(synapseHttpUrl()).toBe("https://synapse.example");
        vi.stubEnv("SYNAPSE_INTERNAL_URL", "http://synapse:1234");
        expect(synapseHttpUrl()).toBe("http://synapse:1234");
    });

    it("annonce une restauration avec un jeton interne signé", async () => {
        vi.stubEnv("JWT_SECRET", SECRET);
        vi.stubEnv("SYNAPSE_INTERNAL_URL", "http://synapse:1234");
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
        vi.stubGlobal("fetch", fetchMock);

        const documents = [{ name: "notion-1", html: "<p>restauré</p>" }];
        await expect(notifySynapseRestore(documents)).resolves.toBe(true);

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe(`http://synapse:1234${SYNAPSE_RESTORE_PATH}`);
        expect(JSON.parse(init.body)).toEqual({ documents });
        const token = init.headers.Authorization.replace("Bearer ", "");
        const { payload } = await jwtVerify(token, new TextEncoder().encode(SECRET));
        expect(payload.scope).toBe(SYNAPSE_INTERNAL_SCOPE);
    });

    it("demande la fermeture des connexions d'un collaborateur retiré", async () => {
        vi.stubEnv("JWT_SECRET", SECRET);
        vi.stubEnv("SYNAPSE_INTERNAL_URL", "http://synapse:1234");
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
        vi.stubGlobal("fetch", fetchMock);

        await expect(notifySynapseAccessRevoked("u1")).resolves.toBe(true);
        expect(fetchMock.mock.calls[0][0]).toBe(`http://synapse:1234${SYNAPSE_REVOKE_PATH}`);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ userId: "u1" });
    });

    it("ne lève jamais d'erreur : renvoie false si Synapse est injoignable ou refuse", async () => {
        vi.stubEnv("JWT_SECRET", SECRET);
        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));
        await expect(notifySynapseRestore([{ name: "notion-1", html: "" }])).resolves.toBe(false);
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401 }));
        await expect(notifySynapseAccessRevoked("u1")).resolves.toBe(false);
    });

    it("n'appelle pas Synapse sans secret ni sans document", async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        await expect(notifySynapseRestore([])).resolves.toBe(true);
        vi.stubEnv("JWT_SECRET", "");
        await expect(notifySynapseAccessRevoked("u1")).resolves.toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
