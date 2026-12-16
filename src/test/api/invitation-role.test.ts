/**
 * PATCH /api/projects/[pr_name]/invitations/[invitationId] — changement de rôle d'un invité.
 *
 * Seul le propriétaire change un rôle, et un changement prend effet tout de suite :
 * les connexions temps réel de l'invité sont fermées pour qu'il se reconnecte avec ses
 * nouveaux droits (un éditeur rétrogradé ne doit plus pouvoir écrire).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma, mockNotify } = vi.hoisted(() => ({
    mockPrisma: {
        project: { findUnique: vi.fn() },
        invitation: { findFirst: vi.fn(), update: vi.fn() },
    },
    mockNotify: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/lib/synapse-notify", () => ({ notifySynapseAccessRevoked: mockNotify }));

import { PATCH } from "@/app/api/projects/[pr_name]/invitations/[invitationId]/route";

const OWNER = "owner-1";
const INVITATION_ID = "bbbbbbbbbbbbbbbbbbbbbbbb";
const GUEST = "guest-1";

function patch(body: unknown, { userId = OWNER, invitationId = INVITATION_ID } = {}) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (userId) headers["x-user-id"] = userId;
    const req = new NextRequest(`http://localhost:3001/api/projects/Cours/invitations/${invitationId}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify(body),
    });
    return PATCH(req, { params: Promise.resolve({ pr_name: "Cours", invitationId }) });
}

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.project.findUnique.mockResolvedValue({ pr_id: "p1" });
    mockPrisma.invitation.findFirst.mockResolvedValue({
        id: INVITATION_ID, guest_id: GUEST, role: "EDITOR", invitation_state: "Accepted",
    });
    mockPrisma.invitation.update.mockImplementation(({ data }: { data: { role: string } }) =>
        Promise.resolve({ id: INVITATION_ID, role: data.role, invitation_state: "Accepted" })
    );
});

describe("PATCH rôle d'un invité — refus", () => {
    it("exige d'être connecté (401)", async () => {
        const res = await patch({ role: "VIEWER" }, { userId: "" });
        expect(res.status).toBe(401);
        expect(mockPrisma.invitation.update).not.toHaveBeenCalled();
    });

    it("refuse un rôle inconnu ou OWNER (422)", async () => {
        for (const role of ["OWNER", "ADMIN", "", 42]) {
            const res = await patch({ role });
            expect(res.status).toBe(422);
        }
        expect(mockPrisma.invitation.update).not.toHaveBeenCalled();
    });

    it("refuse un identifiant d'invitation mal formé (422) sans interroger la base", async () => {
        const res = await patch({ role: "VIEWER" }, { invitationId: "pas-un-id" });
        expect(res.status).toBe(422);
        expect(mockPrisma.project.findUnique).not.toHaveBeenCalled();
    });

    it("refuse (404) à qui n'est pas propriétaire du projet", async () => {
        mockPrisma.project.findUnique.mockResolvedValue(null);
        const res = await patch({ role: "VIEWER" }, { userId: GUEST });
        expect(res.status).toBe(404);
        expect(mockPrisma.project.findUnique).toHaveBeenCalledWith(
            expect.objectContaining({ where: { pr_name_owner_id: { pr_name: "Cours", owner_id: GUEST } } })
        );
        expect(mockPrisma.invitation.update).not.toHaveBeenCalled();
        expect(mockNotify).not.toHaveBeenCalled();
    });

    it("refuse (404) une invitation d'un autre projet", async () => {
        mockPrisma.invitation.findFirst.mockResolvedValue(null);
        const res = await patch({ role: "VIEWER" });
        expect(res.status).toBe(404);
        expect(mockPrisma.invitation.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: INVITATION_ID, pr_id: "p1" } })
        );
        expect(mockPrisma.invitation.update).not.toHaveBeenCalled();
    });
});

describe("PATCH rôle d'un invité — effet en temps réel", () => {
    it("ferme les connexions temps réel de l'invité quand son rôle change", async () => {
        const res = await patch({ role: "VIEWER" });
        expect(res.status).toBe(200);
        expect((await res.json()).data.invitation.role).toBe("VIEWER");
        expect(mockNotify).toHaveBeenCalledWith(GUEST);
    });

    it("ne coupe rien si le rôle est inchangé", async () => {
        await patch({ role: "EDITOR" });
        expect(mockNotify).not.toHaveBeenCalled();
    });

    it("ne coupe rien pour une invitation pas encore acceptée", async () => {
        mockPrisma.invitation.findFirst.mockResolvedValue({
            id: INVITATION_ID, guest_id: GUEST, role: "EDITOR", invitation_state: "Pending",
        });
        await patch({ role: "VIEWER" });
        expect(mockNotify).not.toHaveBeenCalled();
    });
});
