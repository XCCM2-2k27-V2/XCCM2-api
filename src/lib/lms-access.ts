/**
 * @fileoverview Module 9 — Accès aux projets depuis un LMS (plugin Moodle ou LTI 1.3)
 *
 * Un LMS fait autorité sur les rôles : à chaque lancement, l'utilisateur est retrouvé par
 * son identité dans le LMS (jamais par le seul e-mail) ou créé, puis reçoit sur le projet
 * de l'activité une invitation acceptée dont le rôle (éditeur / commentateur / lecteur)
 * reflète son rôle dans le cours.
 */
import { createHash, randomUUID } from "crypto";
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
 *  - ancien compte créé par un LMS, encore sans identité → lié automatiquement, mais
 *    seulement s'il a déjà été utilisé depuis la même plateforme (même issuer) ;
 *  - créations simultanées (double lancement) → la ligne existante est relue (P2002).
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
        await prisma.lmsIdentity.delete({ where: { id: identity.id } }).catch(() => undefined); // compte supprimé depuis
    }

    // Compatibilité : des comptes plus anciens peuvent avoir un email avec majuscules
    const existing = await prisma.user.findFirst({ where: { email: { in: [...new Set([rawEmail, email])] } } });
    if (!existing) {
        let created;
        try {
            created = await prisma.user.create({
                data: {
                    email,
                    firstname: (input.firstname || "").trim() || email.split("@")[0],
                    lastname: (input.lastname || "").trim(),
                    password: null,
                    role: "user",
                    org: input.source,
                },
            });
        } catch (err) {
            // Double lancement simultané : l'autre requête vient de créer le compte et le lie
            if (isUniqueViolation(err)) return waitForLinkedUser(issuer, subject);
            throw err;
        }
        await linkIdentity({ issuer, subject, email }, created.user_id);
        return created;
    }

    if (existing.role === "admin") throw new LmsAccountError("ADMIN_ACCOUNT", ADMIN_MESSAGE);
    const createdByLms = !existing.password && LMS_ACCOUNT_SOURCES.includes(existing.org ?? "");
    if (!createdByLms) throw new LmsAccountError("LINK_REQUIRED", LINK_REQUIRED_MESSAGE);

    // Ancien compte créé par un LMS, sans identité liée : rattaché seulement si ce compte a
    // déjà été utilisé depuis cette même plateforme (une activité qu'il a ouverte ou rejointe).
    // Une autre plateforme qui présente le même e-mail ne peut pas s'en emparer.
    const otherLinks = await prisma.lmsIdentity.count({ where: { user_id: existing.user_id } });
    if (otherLinks > 0 || !(await usedFromPlatform(existing.user_id, issuer))) {
        throw new LmsAccountError("LINK_REQUIRED", LEGACY_LINK_MESSAGE);
    }
    await linkIdentity({ issuer, subject, email }, existing.user_id);
    return syncNames(existing, input);
}

export const LEGACY_LINK_MESSAGE =
    "Un compte XCCM2 existe déjà avec cette adresse e-mail. Pour le lier à cette plateforme, son titulaire doit s'y connecter (s'il n'a pas de mot de passe : « Mot de passe oublié » sur la page de connexion), puis confirmer la liaison.";

/** Erreur Prisma « valeur déjà prise » sur un index unique (P2002). */
export function isUniqueViolation(err: unknown): boolean {
    return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

/** Le compte a-t-il déjà ouvert ou rejoint une activité de cette plateforme ? */
async function usedFromPlatform(userId: string, issuer: string): Promise<boolean> {
    const links = await prisma.ltiResourceLink.findMany({
        where: { platform_iss: issuer },
        select: { owner_id: true, project_id: true },
    });
    if (links.length === 0) return false;
    if (links.some((l) => l.owner_id === userId)) return true;
    const joined = await prisma.invitation.count({
        where: { guest_id: userId, invitation_state: "Accepted", pr_id: { in: [...new Set(links.map((l) => l.project_id))] } },
    });
    return joined > 0;
}

/** Lie l'identité au compte ; si une requête simultanée l'a déjà fait, relit la ligne existante. */
async function linkIdentity(identity: { issuer: string; subject: string; email: string }, userId: string) {
    try {
        await prisma.lmsIdentity.create({ data: { ...identity, user_id: userId } });
    } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const current = await prisma.lmsIdentity.findUnique({
            where: { issuer_subject: { issuer: identity.issuer, subject: identity.subject } },
        });
        if (current?.user_id !== userId) {
            throw new LmsAccountError("LINK_REQUIRED", "Ce compte de la plateforme est déjà lié à un autre compte XCCM2.");
        }
    }
}

/** Après un conflit de création : attend (2 s max) que l'autre requête ait lié l'identité. */
async function waitForLinkedUser(issuer: string, subject: string) {
    for (let attempt = 0; attempt < 10; attempt++) {
        const identity = await prisma.lmsIdentity.findUnique({ where: { issuer_subject: { issuer, subject } } });
        if (identity) {
            const user = await prisma.user.findUnique({ where: { user_id: identity.user_id } });
            if (user) return user;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new LmsAccountError("LINK_REQUIRED", LINK_REQUIRED_MESSAGE);
}

// ── Liaison explicite d'un compte existant ──────────────────────────────────

const LINK_AUDIENCE = "xccm2-lms-link";

/** Clé dédiée aux demandes de liaison (distincte de la clé des sessions). */
function linkKey(): Uint8Array {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error("JWT_SECRET manquant");
    return new Uint8Array(createHash("sha256").update(`${secret}:${LINK_AUDIENCE}`).digest());
}

/** Demande de liaison signée (15 min, usage unique), transmise à la page /lms-link du front. */
export async function createLinkRequest(input: Pick<LmsIdentityInput, "issuer" | "subject" | "email">): Promise<string> {
    return new SignJWT({ iss_lms: input.issuer, sub_lms: String(input.subject), email: input.email.trim().toLowerCase() })
        .setProtectedHeader({ alg: "HS256" })
        .setAudience(LINK_AUDIENCE)
        .setJti(randomUUID())
        .setIssuedAt()
        .setExpirationTime("15m")
        .sign(linkKey());
}

export type LinkRequest = { issuer: string; subject: string; email: string; jti: string };

export async function readLinkRequest(token: string): Promise<LinkRequest> {
    const { payload } = await jwtVerify(token, linkKey(), { audience: LINK_AUDIENCE, algorithms: ["HS256"] });
    const { iss_lms, sub_lms, email, jti } = payload as Record<string, unknown>;
    if (typeof iss_lms !== "string" || typeof sub_lms !== "string" || typeof email !== "string" || typeof jti !== "string") {
        throw new Error("Demande de liaison invalide");
    }
    return { issuer: iss_lms, subject: sub_lms, email, jti };
}

export const LINK_USED_MESSAGE = "Cette demande de liaison a déjà été utilisée. Rouvrez l'activité depuis la plateforme.";

/** La demande a-t-elle déjà servi ? */
export async function isLinkRequestUsed(jti: string): Promise<boolean> {
    return (await prisma.lmsLinkUse.count({ where: { jti } })) > 0;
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
    // Usage unique : la demande est consommée avant la liaison (deux envois simultanés → un seul passe)
    try {
        await prisma.lmsLinkUse.create({ data: { jti: request.jti, user_id: userId } });
    } catch (err) {
        if (isUniqueViolation(err)) throw new LmsAccountError("LINK_REQUIRED", LINK_USED_MESSAGE);
        throw err;
    }
    if (!existing) {
        await linkIdentity({ issuer: request.issuer, subject: request.subject, email: request.email }, userId);
    }
    return request;
}

/**
 * Enregistre le lien activité → projet ; si un lancement simultané l'a déjà fait,
 * relit le lien existant (index unique platform_iss + resource_link_id).
 */
export async function createResourceLink(data: {
    platform_iss: string;
    resource_link_id: string;
    project_id: string;
    owner_id: string;
    deployment_id?: string | null;
    context_id?: string | null;
    context_title?: string | null;
    title?: string | null;
}) {
    try {
        return await prisma.ltiResourceLink.create({ data });
    } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const existing = await prisma.ltiResourceLink.findUnique({
            where: { platform_iss_resource_link_id: { platform_iss: data.platform_iss, resource_link_id: data.resource_link_id } },
        });
        if (!existing) throw err;
        return existing;
    }
}

/** Retourne (ou crée) le projet `projectName` appartenant à `ownerId`. */
export async function ensureOwnedProject(projectName: string, ownerId: string) {
    const existing = await prisma.project.findFirst({ where: { pr_name: projectName, owner_id: ownerId } });
    if (existing) return existing;
    try {
        const created = await prisma.project.create({ data: { pr_name: projectName, owner_id: ownerId } });
        await cacheService.del(projectListCacheKey(ownerId));
        return created;
    } catch (err) {
        // Double lancement simultané : l'autre requête vient de créer le projet
        if (!isUniqueViolation(err)) throw err;
        const raced = await prisma.project.findFirst({ where: { pr_name: projectName, owner_id: ownerId } });
        if (!raced) throw err;
        return raced;
    }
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
        try {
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
        } catch (err) {
            // Double lancement simultané : l'invitation vient d'être créée avec le même rôle
            if (!isUniqueViolation(err)) throw err;
        }
    }
    // Le projet doit apparaître tout de suite dans la liste de l'utilisateur
    await cacheService.del(projectListCacheKey(userId));
    return role;
}
