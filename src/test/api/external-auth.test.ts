/**
 * POST /api/auth/external — connexion depuis le plugin Moodle XCCM2.
 *
 * Le compte est retrouvé par l'identité Moodle (site + identifiant), et le projet par le
 * lien activité → projet enregistré côté XCCM2 au premier lancement : le nom envoyé par
 * le plugin ne sert jamais à choisir le projet d'une activité déjà initialisée.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        lmsIdentity: { findUnique: vi.fn(), create: vi.fn(), delete: vi.fn(), count: vi.fn() },
        user: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
        ltiResourceLink: { findUnique: vi.fn(), create: vi.fn() },
        project: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
        invitation: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    },
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/lib/synapse-notify", () => ({ notifySynapseAccessRevoked: vi.fn() }));
vi.mock("@/services/cache-service", () => ({ cacheService: { del: vi.fn() } }));

import { POST } from "@/app/api/auth/external/route";

const SECRET = "secret-du-plugin";
const SITE = "https://moodle.ecole.test";
const ISSUER = `moodle-plugin:${SITE}`;

const baseBody = {
    api_secret: SECRET,
    email: "prof@ecole.test",
    firstname: "Paul",
    lastname: "Prof",
    source: "moodle",
    external_id: "7",
    platform: SITE,
};

function call(body: object) {
    return POST(new NextRequest("http://localhost:3001/api/auth/external", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    }));
}

const teacher = { user_id: "u-prof", email: "prof@ecole.test", firstname: "Paul", lastname: "Prof", role: "user", password: null, org: "moodle" };

beforeEach(() => {
    vi.clearAllMocks();
    process.env.PLUGIN_API_SECRET = SECRET;
    delete process.env.PLUGIN_SITE_SECRETS;
    mockPrisma.lmsIdentity.findUnique.mockResolvedValue({ id: "li1", user_id: "u-prof" });
    mockPrisma.user.findUnique.mockResolvedValue(teacher);
    mockPrisma.invitation.findUnique.mockResolvedValue(null);
});

describe("POST /api/auth/external — refus", () => {
    it("refuse un mauvais secret (401)", async () => {
        const res = await call({ ...baseBody, api_secret: "devine" });
        expect(res.status).toBe(401);
        expect(mockPrisma.lmsIdentity.findUnique).not.toHaveBeenCalled();
    });

    it("exige l'identifiant Moodle de l'utilisateur (422)", async () => {
        const { external_id: _ignored, ...body } = baseBody;
        expect((await call(body)).status).toBe(422);
    });

    it("exige l'identifiant de l'activité quand un projet est demandé (422)", async () => {
        const res = await call({ ...baseBody, project: { name: "Cours", is_teacher: true } });
        expect(res.status).toBe(422);
    });

    it("demande une liaison explicite (409 + lien) pour un compte XCCM2 avec mot de passe", async () => {
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue({ ...teacher, password: "hash", org: null });
        const res = await call(baseBody);
        expect(res.status).toBe(409);
        const json = await res.json();
        expect(json.code).toBe("LMS_LINK_REQUIRED");
        expect(json.data.link_url).toContain("/lms-link?request=");
        expect(json.data.token).toBeUndefined();
    });

    it("refuse un compte administrateur (403)", async () => {
        mockPrisma.user.findUnique.mockResolvedValue({ ...teacher, role: "admin" });
        expect((await call(baseBody)).status).toBe(403);
    });

    it("refuse qu'un étudiant initialise une activité collaborative (409)", async () => {
        mockPrisma.ltiResourceLink.findUnique.mockResolvedValue(null);
        const res = await call({ ...baseBody, project: { name: "Cours", activity_id: 12, mode: "collaborative", access: "viewer", is_teacher: false } });
        expect(res.status).toBe(409);
        expect(mockPrisma.project.create).not.toHaveBeenCalled();
        expect(mockPrisma.ltiResourceLink.create).not.toHaveBeenCalled();
    });
});

describe("POST /api/auth/external — projet lié à l'activité", () => {
    it("cherche l'identité par site Moodle + identifiant", async () => {
        await call(baseBody);
        expect(mockPrisma.lmsIdentity.findUnique).toHaveBeenCalledWith({
            where: { issuer_subject: { issuer: ISSUER, subject: "7" } },
        });
    });

    it("au premier lancement de l'enseignant, crée le projet et enregistre le lien activité → projet", async () => {
        mockPrisma.ltiResourceLink.findUnique.mockResolvedValue(null);
        mockPrisma.project.findFirst.mockResolvedValue(null);
        mockPrisma.project.create.mockResolvedValue({ pr_id: "p-new", pr_name: "Cours", owner_id: "u-prof" });
        mockPrisma.ltiResourceLink.create.mockResolvedValue({ project_id: "p-new" });
        mockPrisma.project.findUnique.mockResolvedValue({ pr_id: "p-new", pr_name: "Cours", owner_id: "u-prof" });

        const res = await call({ ...baseBody, project: { name: "Cours", activity_id: 12, mode: "collaborative", is_teacher: true } });
        expect(res.status).toBe(200);
        expect(mockPrisma.ltiResourceLink.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ platform_iss: ISSUER, resource_link_id: "12", project_id: "p-new", owner_id: "u-prof" }),
        });
        expect((await res.json()).data.project).toEqual({ name: "Cours", role: "OWNER", view: "editor" });
    });

    it("ensuite, ouvre le projet lié même si le nom envoyé par le plugin est différent", async () => {
        const student = { ...teacher, user_id: "u-eleve", email: "eleve@ecole.test" };
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue({ id: "li2", user_id: "u-eleve" });
        mockPrisma.user.findUnique.mockResolvedValue(student);
        mockPrisma.ltiResourceLink.findUnique.mockResolvedValue({ project_id: "p-lie" });
        mockPrisma.project.findUnique.mockResolvedValue({ pr_id: "p-lie", pr_name: "Cours", owner_id: "u-prof" });

        const res = await call({
            ...baseBody, email: student.email, external_id: "8",
            project: { name: "Projet secret d'un autre", activity_id: 12, mode: "collaborative", access: "commentator", is_teacher: false },
        });
        expect(res.status).toBe(200);
        expect(mockPrisma.project.findFirst).not.toHaveBeenCalled(); // jamais de recherche par nom
        expect(mockPrisma.project.findUnique).toHaveBeenCalledWith({ where: { pr_id: "p-lie" } });
        expect((await res.json()).data.project).toEqual({ name: "Cours", role: "COMMENTATOR", view: "reader" });
    });

    it("en mode individuel, chaque étudiant a son propre lien et son propre projet", async () => {
        mockPrisma.ltiResourceLink.findUnique.mockResolvedValue(null);
        mockPrisma.project.findFirst.mockResolvedValue(null);
        mockPrisma.project.create.mockResolvedValue({ pr_id: "p-perso", pr_name: "Cours", owner_id: "u-prof" });
        mockPrisma.ltiResourceLink.create.mockResolvedValue({ project_id: "p-perso" });
        mockPrisma.project.findUnique.mockResolvedValue({ pr_id: "p-perso", pr_name: "Cours", owner_id: "u-prof" });

        await call({ ...baseBody, project: { name: "Cours", activity_id: 12, mode: "individual", is_teacher: false } });
        expect(mockPrisma.ltiResourceLink.findUnique).toHaveBeenCalledWith({
            where: { platform_iss_resource_link_id: { platform_iss: ISSUER, resource_link_id: "12:user:7" } },
        });
    });
});

describe("POST /api/auth/external — un secret par site Moodle", () => {
    beforeEach(() => {
        delete process.env.PLUGIN_API_SECRET;
        process.env.PLUGIN_SITE_SECRETS = JSON.stringify({
            "https://moodle.ecole-a.test/": "secret-du-site-a",
            "https://moodle.ecole-b.test": "secret-du-site-b",
        });
    });

    it("déduit le site du secret et ignore l'adresse envoyée par le plugin", async () => {
        const res = await call({ ...baseBody, api_secret: "secret-du-site-a", platform: "https://moodle.ecole-b.test" });
        expect(res.status).toBe(200);
        expect(mockPrisma.lmsIdentity.findUnique).toHaveBeenCalledWith({
            where: { issuer_subject: { issuer: "moodle-plugin:https://moodle.ecole-a.test", subject: "7" } },
        });
    });

    it("refuse un secret qui n'appartient à aucun site (401)", async () => {
        const res = await call({ ...baseBody, api_secret: SECRET });
        expect(res.status).toBe(401);
        expect(mockPrisma.lmsIdentity.findUnique).not.toHaveBeenCalled();
    });

    it("le secret commun ne sert plus quand des secrets par site sont configurés", async () => {
        process.env.PLUGIN_API_SECRET = SECRET;
        expect((await call(baseBody)).status).toBe(401);
    });
});

afterAll(() => {
    delete process.env.PLUGIN_SITE_SECRETS;
    delete process.env.PLUGIN_API_SECRET;
});
