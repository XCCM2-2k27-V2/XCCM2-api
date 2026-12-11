/**
 * @fileoverview Module 9 — Accès aux projets depuis un LMS (plugin Moodle ou LTI 1.3)
 *
 * Un LMS fait autorité sur les rôles : à chaque lancement, l'utilisateur est créé
 * si besoin, puis reçoit sur le projet de l'enseignant une invitation acceptée
 * dont le rôle (éditeur / commentateur / lecteur) reflète son rôle dans le cours.
 */
import prisma from "@/lib/prisma";
import { generateInvitationToken } from "@/utils/invitation-helpers";
import { cacheService } from "@/services/cache-service";

/** Clé du cache de la liste des projets d'un utilisateur (voir GET /api/projects). */
const projectListCacheKey = (userId: string) => `projects:user:${userId}`;

export type LmsProjectRole = "OWNER" | "EDITOR" | "COMMENTATOR" | "VIEWER";
export type LmsAccess = "editor" | "commentator" | "viewer";

export function accessToRole(access: string | undefined | null): Exclude<LmsProjectRole, "OWNER"> {
    if (access === "editor") return "EDITOR";
    if (access === "commentator") return "COMMENTATOR";
    return "VIEWER";
}

/** Vue XCCM2 à ouvrir dans l'iframe selon le rôle. */
export function embedViewForRole(role: LmsProjectRole): "editor" | "reader" {
    return role === "OWNER" || role === "EDITOR" ? "editor" : "reader";
}

export async function findOrCreateLmsUser(input: {
    email: string;
    firstname?: string | null;
    lastname?: string | null;
    source: string;
}) {
    const rawEmail = input.email.trim();
    const email = rawEmail.toLowerCase();
    const fallbackName = email.split("@")[0];
    const firstname = (input.firstname || "").trim() || fallbackName;
    const lastname = (input.lastname || "").trim() || "";

    // Compatibilité : des comptes plus anciens peuvent avoir un email avec majuscules
    const existing = await prisma.user.findFirst({ where: { email: { in: [...new Set([rawEmail, email])] } } });
    if (!existing) {
        return prisma.user.create({
            data: { email, firstname, lastname, password: null, role: "user", org: input.source },
        });
    }
    if (input.firstname && input.lastname && (existing.firstname !== firstname || existing.lastname !== lastname)) {
        return prisma.user.update({ where: { user_id: existing.user_id }, data: { firstname, lastname } });
    }
    return existing;
}

/** Retourne (ou crée) le projet `projectName` appartenant à `ownerId`. */
export async function ensureOwnedProject(projectName: string, ownerId: string) {
    const existing = await prisma.project.findFirst({ where: { pr_name: projectName, owner_id: ownerId } });
    if (existing) return existing;
    const created = await prisma.project.create({ data: { pr_name: projectName, owner_id: ownerId } });
    await cacheService.del(projectListCacheKey(ownerId));
    return created;
}

/**
 * Donne à `userId` l'accès `role` au projet (invitation acceptée créée ou mise à jour).
 * Le propriétaire n'a pas besoin d'invitation.
 */
export async function grantProjectAccess(
    project: { pr_id: string; owner_id: string },
    userId: string,
    role: Exclude<LmsProjectRole, "OWNER">
): Promise<LmsProjectRole> {
    if (project.owner_id === userId) return "OWNER";

    const existing = await prisma.invitation.findUnique({
        where: { pr_id_guest_id: { pr_id: project.pr_id, guest_id: userId } },
    });
    if (existing) {
        if (existing.role !== role || existing.invitation_state !== "Accepted") {
            await prisma.invitation.update({
                where: { id: existing.id },
                data: { role, invitation_state: "Accepted", response_at: new Date() },
            });
        }
    } else {
        await prisma.invitation.create({
            data: {
                pr_id: project.pr_id,
                guest_id: userId,
                host_id: project.owner_id,
                role,
                invitation_state: "Accepted",
                invitation_token: generateInvitationToken(),
                response_at: new Date(),
            },
        });
    }
    // Le projet doit apparaître tout de suite dans la liste de l'utilisateur
    await cacheService.del(projectListCacheKey(userId));
    return role;
}
