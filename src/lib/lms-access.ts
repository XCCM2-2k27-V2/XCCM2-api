/**
 * @fileoverview Module 9 — Accès aux projets depuis un LMS (plugin Moodle ou LTI 1.3)
 *
 * Un LMS fait autorité sur les rôles : à chaque lancement, l'utilisateur est retrouvé par
 * son identité dans le LMS (jamais par le seul e-mail) ou créé, puis reçoit sur le projet
 * de l'activité une invitation acceptée dont le rôle (éditeur / commentateur / lecteur)
 * reflète son rôle dans le cours.
 */
import { createHash } from "crypto";
import { SignJWT, jwtVerify } from "jose";
import prisma from "@/lib/prisma";
import { generateInvitationToken } from "@/utils/invitation-helpers";
import { cacheService } from "@/services/cache-service";
import { notifySynapseAccessRevoked } from "@/lib/synapse-notify";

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

/** Valeurs de User.org des comptes créés par un LMS (sans mot de passe). */
export const LMS_ACCOUNT_SOURCES = ["moodle", "moodle_client", "lti", "lms"];

export type LmsAccountErrorCode = "ADMIN_ACCOUNT" | "LINK_REQUIRED" | "IDENTITY_INCOMPLETE";

/** Connexion LMS refusée (compte administrateur, compte à lier explicitement…). */
export class LmsAccountError extends Error {
    constructor(public code: LmsAccountErrorCode, message: string) {
        super(message);
        this.name = "LmsAccountError";
    }
}

const ADMIN_MESSAGE =
    "Les comptes administrateurs XCCM2 ne peuvent pas être ouverts depuis une plateforme d'apprentissage.";
export const LINK_REQUIRED_MESSAGE =
    "Un compte XCCM2 existe déjà avec cette adresse e-mail. Son titulaire doit d'abord le lier à la plateforme d'apprentissage.";

export type LmsIdentityInput = {
    /** LTI : iss ; plugin Moodle : « moodle-plugin:<adresse du site> » */
    issuer: string;
    /** LTI : sub ; plugin Moodle : identifiant de l'utilisateur Moodle */
    subject: string;
    email: string;
    firstname?: string | null;
    lastname?: string | null;
    /** Origine enregistrée dans User.org à la création (moodle, lti…) */
    source: string;
};

async function syncNames<T extends { user_id: string; firstname: string; lastname: string }>(
    user: T,
    input: Pick<LmsIdentityInput, "firstname" | "lastname">
) {
    const firstname = (input.firstname || "").trim();
    const lastname = (input.lastname || "").trim();
    if (firstname && lastname && (user.firstname !== firstname || user.lastname !== lastname)) {
        return prisma.user.update({ where: { user_id: user.user_id }, data: { firstname, lastname } });
    }
    return user;
}

/**
 * Retrouve le compte XCCM2 d'un utilisateur de LMS par son identité (issuer + subject),
 * jamais par le seul e-mail :
 *  - identité déjà liée → son compte ;
 *  - aucun compte avec cet e-mail → compte créé (sans mot de passe) et identité liée ;
 *  - compte administrateur → refusé ;
 *  - compte avec mot de passe, ou déjà lié à un autre LMS → refusé tant que son titulaire
 *    ne l'a pas lié explicitement (voir createLinkRequest / linkLmsIdentity) ;
 *  - ancien compte créé par un LMS, encore sans identité → lié automatiquement.
 */
export async function resolveLmsUser(input: LmsIdentityInput) {
    const issuer = (input.issuer || "").trim();
    const subject = String(input.subject ?? "").trim();
    const rawEmail = (input.email || "").trim();
    const email = rawEmail.toLowerCase();
    if (!issuer || !subject || !email) {
        throw new LmsAccountError("IDENTITY_INCOMPLETE", "Identité transmise par la plateforme incomplète (identifiant ou e-mail manquant).");
    }

    const identity = await prisma.lmsIdentity.findUnique({ where: { issuer_subject: { issuer, subject } } });
    if (identity) {
        const linked = await prisma.user.findUnique({ where: { user_id: identity.user_id } });
        if (linked) {
            if (linked.role === "admin") throw new LmsAccountError("ADMIN_ACCOUNT", ADMIN_MESSAGE);
            return syncNames(linked, input);
        }
        await prisma.lmsIdentity.delete({ where: { id: identity.id } }); // compte supprimé depuis
    }

    // Compatibilité : des comptes plus anciens peuvent avoir un email avec majuscules
    const existing = await prisma.user.findFirst({ where: { email: { in: [...new Set([rawEmail, email])] } } });
    if (!existing) {
        const created = await prisma.user.create({
            data: {
                email,
                firstname: (input.firstname || "").trim() || email.split("@")[0],
                lastname: (input.lastname || "").trim(),
                password: null,
                role: "user",
                org: input.source,
            },
        });
        await prisma.lmsIdentity.create({ data: { issuer, subject, user_id: created.user_id, email } });
        return created;
    }

    if (existing.role === "admin") throw new LmsAccountError("ADMIN_ACCOUNT", ADMIN_MESSAGE);
    const createdByLms = !existing.password && LMS_ACCOUNT_SOURCES.includes(existing.org ?? "");
    const otherLinks = createdByLms ? await prisma.lmsIdentity.count({ where: { user_id: existing.user_id } }) : 1;
    if (!createdByLms || otherLinks > 0) {
        throw new LmsAccountError("LINK_REQUIRED", LINK_REQUIRED_MESSAGE);
    }
    await prisma.lmsIdentity.create({ data: { issuer, subject, user_id: existing.user_id, email } });
    return syncNames(existing, input);
}

// ── Liaison explicite d'un compte existant ──────────────────────────────────

const LINK_AUDIENCE = "xccm2-lms-link";

/** Clé dédiée aux demandes de liaison (distincte de la clé des sessions). */
function linkKey(): Uint8Array {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error("JWT_SECRET manquant");
    return new Uint8Array(createHash("sha256").update(`${secret}:${LINK_AUDIENCE}`).digest());
}

/** Demande de liaison signée (15 min), transmise à la page /lms-link du front. */
export async function createLinkRequest(input: Pick<LmsIdentityInput, "issuer" | "subject" | "email">): Promise<string> {
    return new SignJWT({ iss_lms: input.issuer, sub_lms: String(input.subject), email: input.email.trim().toLowerCase() })
        .setProtectedHeader({ alg: "HS256" })
        .setAudience(LINK_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime("15m")
        .sign(linkKey());
}

export async function readLinkRequest(token: string): Promise<{ issuer: string; subject: string; email: string }> {
    const { payload } = await jwtVerify(token, linkKey(), { audience: LINK_AUDIENCE, algorithms: ["HS256"] });
    const { iss_lms, sub_lms, email } = payload as Record<string, unknown>;
    if (typeof iss_lms !== "string" || typeof sub_lms !== "string" || typeof email !== "string") {
        throw new Error("Demande de liaison invalide");
    }
    return { issuer: iss_lms, subject: sub_lms, email };
}

/**
 * Lie l'identité LMS de la demande au compte connecté. Seul le titulaire du compte
 * (connecté avec son mot de passe) peut le faire, et seulement pour son propre e-mail.
 */
export async function linkLmsIdentity(token: string, userId: string) {
    const request = await readLinkRequest(token);
    const user = await prisma.user.findUnique({ where: { user_id: userId } });
    if (!user) throw new LmsAccountError("LINK_REQUIRED", "Compte introuvable");
    if (user.role === "admin") throw new LmsAccountError("ADMIN_ACCOUNT", ADMIN_MESSAGE);
    if (user.email.toLowerCase() !== request.email) {
        throw new LmsAccountError(
            "LINK_REQUIRED",
            `Cette demande concerne le compte ${request.email}. Connectez-vous avec ce compte pour le lier.`
        );
    }
    const existing = await prisma.lmsIdentity.findUnique({
        where: { issuer_subject: { issuer: request.issuer, subject: request.subject } },
    });
    if (existing && existing.user_id !== userId) {
        throw new LmsAccountError("LINK_REQUIRED", "Ce compte de la plateforme est déjà lié à un autre compte XCCM2.");
    }
    if (!existing) {
        await prisma.lmsIdentity.create({
            data: { issuer: request.issuer, subject: request.subject, user_id: userId, email: request.email },
        });
    }
    return request;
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
            // Rôle changé par le LMS : les connexions temps réel ouvertes gardent l'ancien rôle
            if (existing.invitation_state === "Accepted" && existing.role !== role) {
                await notifySynapseAccessRevoked(userId);
            }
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
