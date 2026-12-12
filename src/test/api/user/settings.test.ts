import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Prisma simulé : on contrôle l'utilisateur lu et on inspecte ce qui est écrit.
const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: { user: { findUnique: vi.fn(), update: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));

import { GET, PUT, PATCH } from "@/app/api/user/settings/route";

const USER_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";

/** Construit une requête authentifiée (en-tête x-user-id posé par le middleware). */
function req(method: string, body?: unknown, userId: string | null = USER_ID) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (userId) headers["x-user-id"] = userId;
    return new NextRequest("http://localhost/api/user/settings", {
        method,
        headers,
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
}

beforeEach(() => {
    mockPrisma.user.findUnique.mockReset();
    mockPrisma.user.update.mockReset();
    // update renvoie ce qu'on lui demande d'écrire
    mockPrisma.user.update.mockImplementation(async ({ data }: any) => ({ settings: data.settings }));
});

describe("PATCH /api/user/settings", () => {
    it("modifie la langue sans effacer les autres préférences", async () => {
        mockPrisma.user.findUnique.mockResolvedValue({
            settings: { theme: "dark", language: "fr", onboarding_state: { done: true } },
        });
        const res = await PATCH(req("PATCH", { language: "en" }));
        expect(res.status).toBe(200);
        const written = mockPrisma.user.update.mock.calls[0][0].data.settings;
        expect(written).toEqual({ theme: "dark", language: "en", onboarding_state: { done: true } });
    });

    it("fonctionne quand l'utilisateur n'a encore aucune préférence", async () => {
        mockPrisma.user.findUnique.mockResolvedValue({ settings: null });
        const res = await PATCH(req("PATCH", { language: "en" }));
        expect(res.status).toBe(200);
        expect(mockPrisma.user.update.mock.calls[0][0].data.settings).toEqual({ language: "en" });
    });

    it("refuse une langue non prise en charge", async () => {
        const res = await PATCH(req("PATCH", { language: "de" }));
        expect(res.status).toBe(400);
        expect((await res.json()).message).toContain("Langue non prise en charge");
        expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it("refuse un corps qui n'est pas un objet", async () => {
        const res = await PATCH(req("PATCH", ["en"]));
        expect(res.status).toBe(400);
        expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it("refuse un JSON mal formé avec 400 (et non 500)", async () => {
        const res = await PATCH(req("PATCH", "{pas du json"));
        expect(res.status).toBe(400);
    });

    it("renvoie 401 sans utilisateur authentifié", async () => {
        const res = await PATCH(req("PATCH", { language: "en" }, null));
        expect(res.status).toBe(401);
    });

    it("renvoie 404 si l'utilisateur n'existe pas", async () => {
        mockPrisma.user.findUnique.mockResolvedValue(null);
        const res = await PATCH(req("PATCH", { language: "en" }));
        expect(res.status).toBe(404);
    });
});

describe("PUT /api/user/settings", () => {
    it("remplace toutes les préférences (comportement inchangé)", async () => {
        const res = await PUT(req("PUT", { theme: "light", language: "fr" }));
        expect(res.status).toBe(200);
        expect(mockPrisma.user.update.mock.calls[0][0].data.settings).toEqual({ theme: "light", language: "fr" });
    });

    it("refuse désormais une langue non prise en charge", async () => {
        const res = await PUT(req("PUT", { language: "xx" }));
        expect(res.status).toBe(400);
        expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it("renvoie 401 sans utilisateur authentifié", async () => {
        const res = await PUT(req("PUT", { language: "fr" }, null));
        expect(res.status).toBe(401);
    });
});

describe("GET /api/user/settings", () => {
    it("renvoie un objet vide si aucune préférence n'est enregistrée", async () => {
        mockPrisma.user.findUnique.mockResolvedValue({ settings: null });
        const res = await GET(req("GET"));
        expect((await res.json()).data.settings).toEqual({});
    });
});
