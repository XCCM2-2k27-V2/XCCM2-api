/**
 * Module 9 — tests : archive ZIP, export IMSCC, rôles LTI, accès LMS
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { inflateRawSync } from "zlib";

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        project: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
        exercise: { findMany: vi.fn() },
        invitation: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
        user: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    },
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));

import { ZipWriter } from "@/lib/zip-writer";
import { generateImscc } from "@/lib/imscc-generator";
import { isInstructor } from "@/lib/lti";
import { accessToRole, embedViewForRole, grantProjectAccess, findOrCreateLmsUser } from "@/lib/lms-access";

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

beforeEach(() => vi.clearAllMocks());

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

    it("retrouve un compte existant même si l'email a des majuscules", async () => {
        mockPrisma.user.findFirst.mockResolvedValue({ user_id: "u9", email: "Ada@Ecole.fr", firstname: "Ada", lastname: "L" });
        const user = await findOrCreateLmsUser({ email: "Ada@Ecole.fr", firstname: "Ada", lastname: "L", source: "moodle" });
        expect(user.user_id).toBe("u9");
        expect(mockPrisma.user.findFirst).toHaveBeenCalledWith({ where: { email: { in: ["Ada@Ecole.fr", "ada@ecole.fr"] } } });
        expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });
});
