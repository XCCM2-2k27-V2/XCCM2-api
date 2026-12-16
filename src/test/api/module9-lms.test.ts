/**
 * Module 9 — tests : archive ZIP, export IMSCC, rôles LTI, accès LMS
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { inflateRawSync } from "zlib";

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        project: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
        exercise: { findMany: vi.fn() },
        invitation: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn() },
        ltiResourceLink: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
        lmsLinkUse: { create: vi.fn(), count: vi.fn() },
        user: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
        lmsIdentity: { findUnique: vi.fn(), create: vi.fn(), delete: vi.fn(), count: vi.fn() },
    },
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/lib/synapse-notify", () => ({ notifySynapseAccessRevoked: vi.fn() }));
vi.mock("@/services/cache-service", () => ({ cacheService: { del: vi.fn() } }));

import { ZipWriter } from "@/lib/zip-writer";
import { generateImscc } from "@/lib/imscc-generator";
import { isInstructor } from "@/lib/lti";
import {
    accessToRole,
    embedViewForRole,
    grantProjectAccess,
    resolveLmsUser,
    createLinkRequest,
    linkLmsIdentity,
    LmsAccountError,
} from "@/lib/lms-access";
import { notifySynapseAccessRevoked } from "@/lib/synapse-notify";
import { NextRequest } from "next/server";
import { GET as exportProject } from "@/app/api/projects/[pr_name]/export/route";
import { GET as describeLink, POST as confirmLink } from "@/app/api/lms/link/route";

/** Lit une archive ZIP (entrées deflate) → { nom: contenu }. */
function readZip(buf: Buffer): Record<string, string> {
    const files: Record<string, string> = {};
    let offset = 0;
    while (buf.readUInt32LE(offset) === 0x04034b50) {
        const compressedSize = buf.readUInt32LE(offset + 18);
        const nameLength = buf.readUInt16LE(offset + 26);
        const extraLength = buf.readUInt16LE(offset + 28);
        const name = buf.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
        const start = offset + 30 + nameLength + extraLength;
        files[name] = inflateRawSync(buf.subarray(start, start + compressedSize)).toString("utf8");
        offset = start + compressedSize;
    }
    expect(buf.readUInt32LE(offset)).toBe(0x02014b50); // répertoire central
    return files;
}

/** Erreur Prisma d'index unique (création simultanée). */
const uniqueViolation = () => Object.assign(new Error("Unique constraint failed"), { code: "P2002" });

beforeEach(() => {
    vi.resetAllMocks();
    mockPrisma.lmsLinkUse.count.mockResolvedValue(0);
    mockPrisma.lmsLinkUse.create.mockResolvedValue({});
    mockPrisma.ltiResourceLink.findMany.mockResolvedValue([]);
    mockPrisma.invitation.count.mockResolvedValue(0);
});

describe("ZipWriter", () => {
    it("produit une archive lisible avec noms UTF-8", () => {
        const zip = new ZipWriter();
        zip.add("a.txt", "bonjour");
        zip.add("dossier/é.html", "<p>accentué</p>");
        const files = readZip(zip.toBuffer());
        expect(files).toEqual({ "a.txt": "bonjour", "dossier/é.html": "<p>accentué</p>" });
    });
});

describe("generateImscc", () => {
    const project = {
        pr_id: "p1",
        pr_name: "Cours Algo",
        description: "Introduction <à> l'algorithmique",
        language: "Français",
        tags: "algo, débutant",
        author: null,
        owner: { firstname: "Ada", lastname: "Lovelace" },
        parts: [
            {
                part_id: "pa1",
                part_number: 1,
                part_title: "Bases",
                part_intro: "<p>Intro partie</p>",
                chapters: [
                    {
                        chapter_id: "c1",
                        chapter_number: 1,
                        chapter_title: "Variables",
                        chapter_intro: null,
                        paragraphs: [
                            {
                                para_id: "pr1",
                                para_number: 1,
                                para_name: "Types",
                                para_intro: null,
                                notions: [
                                    { notion_id: "n1", notion_name: "Entiers", notion_content: '<p>Voir <a href="/edit?notion=n2">réels</a></p>' },
                                    { notion_id: "n2", notion_name: "Réels", notion_content: "<p>Flottants</p>" },
                                ],
                            },
                        ],
                    },
                ],
            },
        ],
    };

    it("retourne null si le projet n'existe pas", async () => {
        mockPrisma.project.findUnique.mockResolvedValue(null);
        expect(await generateImscc("nope")).toBeNull();
    });

    it("génère manifeste, pages, QTI et réécrit les liens internes", async () => {
        mockPrisma.project.findUnique.mockResolvedValue(project);
        mockPrisma.exercise.findMany.mockResolvedValue([
            {
                id: "e1", type: "QCU", title: "Quiz entiers", description: null, order: 0, notion_id: "n1",
                parameters: { question: "2+2 ?", options: [{ text: "3", isCorrect: false }, { text: "4", isCorrect: true }] },
            },
            {
                id: "e2", type: "CODE", title: "Programme", description: "Écrire une boucle", order: 1, notion_id: "n1",
                parameters: { language: "python", starterCode: "for i in range(3):" },
            },
        ]);

        const result = await generateImscc("p1");
        expect(result?.fileName).toBe("Cours_Algo.imscc");
        const files = readZip(result!.buffer);

        const manifest = files["imsmanifest.xml"];
        expect(manifest).toContain("<schemaversion>1.1.0</schemaversion>");
        expect(manifest).toContain("Introduction &lt;à&gt; l&apos;algorithmique"); // échappement XML
        expect(manifest).toContain('<lomimscc:language>fr</lomimscc:language>');
        expect(manifest).toContain("imsqti_xmlv1p2/imscc_xmlv1p1/assessment");
        expect(manifest).toContain("<title>Entiers</title>");

        expect(files["wiki_content/notion_n1.html"]).toContain('href="notion_n2.html"');
        expect(files["wiki_content/part_pa1.html"]).toContain("Intro partie");
        expect(files["wiki_content/chapter_c1.html"]).toBeUndefined(); // pas d'intro → pas de page

        const qtiFile = Object.keys(files).find((f) => f.endsWith("assessment.xml"))!;
        expect(files[qtiFile]).toContain("cc.multiple_choice.v0p1");
        expect(files[qtiFile]).toContain('<varequal respident="response1">o2</varequal>');
        // L'exercice CODE n'a pas d'équivalent QTI : page HTML d'exercice pratique
        const practice = Object.keys(files).find((f) => f.startsWith("wiki_content/exercises_"))!;
        expect(files[practice]).toContain("for i in range(3):");
    });
});

describe("rôles LTI et accès LMS", () => {
    it("reconnaît les rôles enseignant LTI 1.3", () => {
        expect(isInstructor(["http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor"])).toBe(true);
        expect(isInstructor(["http://purl.imsglobal.org/vocab/lis/v2/institution/person#Administrator"])).toBe(true);
        expect(isInstructor(["http://purl.imsglobal.org/vocab/lis/v2/membership#Learner"])).toBe(false);
        expect(isInstructor(undefined)).toBe(false);
    });

    it("convertit l'accès LMS en rôle et en vue", () => {
        expect(accessToRole("editor")).toBe("EDITOR");
        expect(accessToRole("commentator")).toBe("COMMENTATOR");
        expect(accessToRole("n'importe quoi")).toBe("VIEWER");
        expect(embedViewForRole("OWNER")).toBe("editor");
        expect(embedViewForRole("COMMENTATOR")).toBe("reader");
    });

    it("le propriétaire n'a pas besoin d'invitation", async () => {
        const role = await grantProjectAccess({ pr_id: "p1", owner_id: "u1" }, "u1", "VIEWER");
        expect(role).toBe("OWNER");
        expect(mockPrisma.invitation.create).not.toHaveBeenCalled();
    });

    it("crée une invitation acceptée pour un étudiant", async () => {
        mockPrisma.invitation.findUnique.mockResolvedValue(null);
        const role = await grantProjectAccess({ pr_id: "p1", owner_id: "u1" }, "u2", "COMMENTATOR");
        expect(role).toBe("COMMENTATOR");
        expect(mockPrisma.invitation.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ pr_id: "p1", guest_id: "u2", host_id: "u1", role: "COMMENTATOR", invitation_state: "Accepted" }),
        });
    });

    it("met à jour le rôle si l'enseignant a changé l'accès dans le LMS", async () => {
        mockPrisma.invitation.findUnique.mockResolvedValue({ id: "i1", role: "VIEWER", invitation_state: "Accepted" });
        await grantProjectAccess({ pr_id: "p1", owner_id: "u1" }, "u2", "EDITOR");
        expect(mockPrisma.invitation.update).toHaveBeenCalledWith({
            where: { id: "i1" },
            data: expect.objectContaining({ role: "EDITOR", invitation_state: "Accepted" }),
        });
    });

    it("ferme les connexions temps réel quand le LMS change le rôle d'un invité", async () => {
        mockPrisma.invitation.findUnique.mockResolvedValue({ id: "i1", role: "EDITOR", invitation_state: "Accepted" });
        await grantProjectAccess({ pr_id: "p1", owner_id: "u1" }, "u2", "VIEWER");
        expect(notifySynapseAccessRevoked).toHaveBeenCalledWith("u2");
    });
});

describe("identité LMS (iss + sub, jamais le seul e-mail)", () => {
    const MOODLE = { issuer: "https://moodle.ecole.test", subject: "42", email: "Ada@Ecole.fr", firstname: "Ada", lastname: "L", source: "lti" };
    const user = (over: object = {}) => ({
        user_id: "u9", email: "ada@ecole.fr", firstname: "Ada", lastname: "L", role: "user", password: null, org: "lti", ...over,
    });

    async function expectError(promise: Promise<unknown>, code: string) {
        const err = (await promise.catch((e: unknown) => e)) as LmsAccountError;
        expect(err).toBeInstanceOf(LmsAccountError);
        expect(err.code).toBe(code);
    }

    it("retrouve le compte déjà lié à cette identité", async () => {
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue({ id: "li1", user_id: "u9" });
        mockPrisma.user.findUnique.mockResolvedValue(user());
        const found = await resolveLmsUser(MOODLE);
        expect(found.user_id).toBe("u9");
        expect(mockPrisma.lmsIdentity.findUnique).toHaveBeenCalledWith({
            where: { issuer_subject: { issuer: MOODLE.issuer, subject: "42" } },
        });
        expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
    });

    it("crée un compte sans mot de passe et lie l'identité si l'e-mail est inconnu", async () => {
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.user.create.mockResolvedValue(user({ user_id: "new" }));
        const created = await resolveLmsUser(MOODLE);
        expect(created.user_id).toBe("new");
        expect(mockPrisma.user.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ email: "ada@ecole.fr", password: null, role: "user", org: "lti" }),
        });
        expect(mockPrisma.lmsIdentity.create).toHaveBeenCalledWith({
            data: { issuer: MOODLE.issuer, subject: "42", user_id: "new", email: "ada@ecole.fr" },
        });
    });

    it("refuse un compte administrateur trouvé par e-mail", async () => {
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(user({ role: "admin" }));
        await expectError(resolveLmsUser(MOODLE), "ADMIN_ACCOUNT");
        expect(mockPrisma.lmsIdentity.create).not.toHaveBeenCalled();
    });

    it("refuse un compte administrateur même déjà lié", async () => {
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue({ id: "li1", user_id: "u9" });
        mockPrisma.user.findUnique.mockResolvedValue(user({ role: "admin" }));
        await expectError(resolveLmsUser(MOODLE), "ADMIN_ACCOUNT");
    });

    it("exige une liaison explicite pour un compte avec mot de passe (même e-mail, majuscules comprises)", async () => {
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(user({ password: "hash", org: null }));
        await expectError(resolveLmsUser(MOODLE), "LINK_REQUIRED");
        expect(mockPrisma.user.findFirst).toHaveBeenCalledWith({ where: { email: { in: ["Ada@Ecole.fr", "ada@ecole.fr"] } } });
        expect(mockPrisma.lmsIdentity.create).not.toHaveBeenCalled();
    });

    it("exige une liaison explicite pour un compte LMS déjà lié à une autre plateforme", async () => {
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(user());
        mockPrisma.lmsIdentity.count.mockResolvedValue(1);
        await expectError(resolveLmsUser(MOODLE), "LINK_REQUIRED");
        expect(mockPrisma.lmsIdentity.create).not.toHaveBeenCalled();
    });

    it("lie automatiquement un ancien compte LMS sans identité s'il a déjà servi sur la même plateforme", async () => {
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(user({ org: "lti" }));
        mockPrisma.lmsIdentity.count.mockResolvedValue(0);
        mockPrisma.ltiResourceLink.findMany.mockResolvedValue([{ owner_id: "u-prof", project_id: "p1" }]);
        mockPrisma.invitation.count.mockResolvedValue(1); // invité sur un projet d'une activité de cette plateforme
        const found = await resolveLmsUser(MOODLE);
        expect(found.user_id).toBe("u9");
        expect(mockPrisma.ltiResourceLink.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { platform_iss: MOODLE.issuer } }));
        expect(mockPrisma.invitation.count).toHaveBeenCalledWith({
            where: { guest_id: "u9", invitation_state: "Accepted", pr_id: { in: ["p1"] } },
        });
        expect(mockPrisma.lmsIdentity.create).toHaveBeenCalled();
    });

    it("lie aussi un ancien compte LMS propriétaire d'une activité de la même plateforme", async () => {
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(user({ org: "lti" }));
        mockPrisma.lmsIdentity.count.mockResolvedValue(0);
        mockPrisma.ltiResourceLink.findMany.mockResolvedValue([{ owner_id: "u9", project_id: "p1" }]);
        expect((await resolveLmsUser(MOODLE)).user_id).toBe("u9");
    });

    it("refuse qu'une autre plateforme s'empare d'un ancien compte LMS par son e-mail", async () => {
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(user({ org: "lti" }));
        mockPrisma.lmsIdentity.count.mockResolvedValue(0);
        // Activités de cette plateforme, mais aucune ouverte ou rejointe par ce compte
        mockPrisma.ltiResourceLink.findMany.mockResolvedValue([{ owner_id: "u-prof", project_id: "p1" }]);
        mockPrisma.invitation.count.mockResolvedValue(0);
        await expectError(resolveLmsUser({ ...MOODLE, issuer: "https://autre-moodle.test" }), "LINK_REQUIRED");
        expect(mockPrisma.lmsIdentity.create).not.toHaveBeenCalled();
    });

    it("double lancement simultané d'un nouvel utilisateur : relit le compte créé par l'autre requête", async () => {
        mockPrisma.lmsIdentity.findUnique
            .mockResolvedValueOnce(null) // première lecture : pas encore d'identité
            .mockResolvedValueOnce({ id: "li1", user_id: "u9" }); // après le conflit : liée par l'autre requête
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.user.create.mockRejectedValue(uniqueViolation());
        mockPrisma.user.findUnique.mockResolvedValue(user());
        expect((await resolveLmsUser(MOODLE)).user_id).toBe("u9");
    });

    it("identité liée entre-temps au même compte : pas d'erreur 500", async () => {
        mockPrisma.lmsIdentity.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "li1", user_id: "new" });
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.user.create.mockResolvedValue(user({ user_id: "new" }));
        mockPrisma.lmsIdentity.create.mockRejectedValue(uniqueViolation());
        expect((await resolveLmsUser(MOODLE)).user_id).toBe("new");
    });

    it("refuse une identité incomplète (sans sub)", async () => {
        await expectError(resolveLmsUser({ ...MOODLE, subject: "" }), "IDENTITY_INCOMPLETE");
    });

    it("la liaison explicite n'est possible que par le titulaire de l'e-mail", async () => {
        const token = await createLinkRequest(MOODLE);
        mockPrisma.user.findUnique.mockResolvedValue(user({ user_id: "autre", email: "autre@ecole.fr", password: "hash" }));
        await expectError(linkLmsIdentity(token, "autre"), "LINK_REQUIRED");
        expect(mockPrisma.lmsIdentity.create).not.toHaveBeenCalled();
    });

    it("lie l'identité au compte connecté du titulaire", async () => {
        const token = await createLinkRequest(MOODLE);
        mockPrisma.user.findUnique.mockResolvedValue(user({ password: "hash", org: null }));
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue(null);
        await linkLmsIdentity(token, "u9");
        expect(mockPrisma.lmsIdentity.create).toHaveBeenCalledWith({
            data: { issuer: MOODLE.issuer, subject: "42", user_id: "u9", email: "ada@ecole.fr" },
        });
    });

    it("refuse de lier une identité déjà liée à un autre compte", async () => {
        const token = await createLinkRequest(MOODLE);
        mockPrisma.user.findUnique.mockResolvedValue(user({ password: "hash" }));
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue({ id: "li1", user_id: "quelquun-dautre" });
        await expectError(linkLmsIdentity(token, "u9"), "LINK_REQUIRED");
    });

    it("une demande de liaison ne sert qu'une fois", async () => {
        const token = await createLinkRequest(MOODLE);
        mockPrisma.user.findUnique.mockResolvedValue(user({ password: "hash", org: null }));
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue(null);
        mockPrisma.lmsLinkUse.create.mockResolvedValueOnce({}).mockRejectedValueOnce(uniqueViolation());
        await linkLmsIdentity(token, "u9");
        await expectError(linkLmsIdentity(token, "u9"), "LINK_REQUIRED");
        expect(mockPrisma.lmsIdentity.create).toHaveBeenCalledTimes(1);
    });

    it("refuse une demande de liaison expirée", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));
            const token = await createLinkRequest(MOODLE);
            vi.setSystemTime(new Date("2026-01-01T10:16:00Z")); // 16 min plus tard
            await expect(linkLmsIdentity(token, "u9")).rejects.toThrow(/exp/i);
            expect(mockPrisma.lmsIdentity.create).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it("refuse une demande de liaison falsifiée", async () => {
        await expect(linkLmsIdentity("faux.jeton.signe", "u9")).rejects.toThrow();
    });
});

describe("export IMSCC — réservé au propriétaire et aux éditeurs", () => {
    const exportReq = () =>
        exportProject(
            new NextRequest("http://localhost:3001/api/projects/Cours/export?format=imscc", { headers: { "x-user-id": "u-eleve" } }),
            { params: Promise.resolve({ pr_name: "Cours" }) }
        );

    it("refuse (403) à un lecteur ou un commentateur : le paquet contient les réponses", async () => {
        // accès au projet (lecture), mais aucun projet où il est propriétaire ou éditeur
        mockPrisma.project.findFirst.mockResolvedValueOnce({ pr_id: "p1", pr_name: "Cours", owner_id: "u-prof" }).mockResolvedValueOnce(null);
        const res = await exportReq();
        expect(res.status).toBe(403);
        expect(mockPrisma.exercise.findMany).not.toHaveBeenCalled();
        expect(mockPrisma.project.findUnique).not.toHaveBeenCalled();
        const where = mockPrisma.project.findFirst.mock.calls[1][0].where;
        expect(where.OR).toContainEqual({ invitations: { some: { guest_id: "u-eleve", invitation_state: "Accepted", role: "EDITOR" } } });
    });

    it("refuse (404) sans aucun accès au projet", async () => {
        mockPrisma.project.findFirst.mockResolvedValue(null);
        expect((await exportReq()).status).toBe(404);
    });
});

describe("/api/lms/link — liaison explicite", () => {
    const MOODLE = { issuer: "moodle-plugin:https://moodle.ecole.test", subject: "7", email: "prof@ecole.test" };
    const post = (body: object, userId?: string) =>
        confirmLink(new NextRequest("http://localhost:3001/api/lms/link", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(userId ? { "x-user-id": userId } : {}) },
            body: JSON.stringify(body),
        }));

    it("décrit une demande valide (plateforme lisible, e-mail)", async () => {
        const token = await createLinkRequest(MOODLE);
        const res = await describeLink(new NextRequest(`http://localhost:3001/api/lms/link?request=${encodeURIComponent(token)}`));
        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({ platform: "https://moodle.ecole.test", email: "prof@ecole.test" });
    });

    it("refuse une demande déjà utilisée (400)", async () => {
        const token = await createLinkRequest(MOODLE);
        mockPrisma.lmsLinkUse.count.mockResolvedValue(1);
        const res = await describeLink(new NextRequest(`http://localhost:3001/api/lms/link?request=${encodeURIComponent(token)}`));
        expect(res.status).toBe(400);
    });

    it("refuse une demande falsifiée (400)", async () => {
        const res = await describeLink(new NextRequest("http://localhost:3001/api/lms/link?request=abc.def.ghi"));
        expect(res.status).toBe(400);
    });

    it("exige d'être connecté pour lier (401)", async () => {
        const token = await createLinkRequest(MOODLE);
        expect((await post({ request: token })).status).toBe(401);
        expect(mockPrisma.lmsIdentity.create).not.toHaveBeenCalled();
    });

    it("refuse (403) de lier le compte d'un autre e-mail", async () => {
        const token = await createLinkRequest(MOODLE);
        mockPrisma.user.findUnique.mockResolvedValue({ user_id: "u-x", email: "x@ecole.test", role: "user" });
        expect((await post({ request: token }, "u-x")).status).toBe(403);
        expect(mockPrisma.lmsIdentity.create).not.toHaveBeenCalled();
    });

    it("lie le compte du titulaire connecté", async () => {
        const token = await createLinkRequest(MOODLE);
        mockPrisma.user.findUnique.mockResolvedValue({ user_id: "u-prof", email: "Prof@Ecole.test", role: "user" });
        mockPrisma.lmsIdentity.findUnique.mockResolvedValue(null);
        const res = await post({ request: token }, "u-prof");
        expect(res.status).toBe(200);
        expect(mockPrisma.lmsIdentity.create).toHaveBeenCalledWith({
            data: { issuer: MOODLE.issuer, subject: "7", user_id: "u-prof", email: "prof@ecole.test" },
        });
    });
});
