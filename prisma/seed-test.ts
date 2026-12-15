/**
 * Jeu de données de test (modules 8 et 9).
 *
 * Usage : DATABASE_URL=<url vers une base dont le nom contient "test"> npx tsx prisma/seed-test.ts
 * La base est VIDÉE avant d'être remplie : le script refuse de tourner si le nom
 * de la base ne contient pas "test".
 *
 * Tous les comptes ont le mot de passe : Test1234!
 */
import { PrismaClient, Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import crypto from "crypto";

const PASSWORD = "Test1234!";
const prisma = new PrismaClient();

function dbNameFromUrl(url: string): string {
    const m = url.match(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]*)/);
    return m?.[1] ?? "";
}

const token = () => crypto.randomBytes(24).toString("hex");
/** Identifiant MongoDB stable dérivé d'une clé : les sessions ouvertes restent valides après un reseed. */
const fixedId = (key: string) => crypto.createHash('sha1').update('xccm-test:' + key).digest('hex').slice(0, 24);
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);

// ─────────────────────────── Contenu pédagogique ───────────────────────────

type NotionSeed = { name: string; html: string };
type ParaSeed = { name: string; intro?: string; notions: NotionSeed[] };
type ChapterSeed = { title: string; intro?: string; paragraphs: ParaSeed[] };
type PartSeed = { title: string; intro?: string; chapters: ChapterSeed[] };

const ALGO_COURSE: PartSeed[] = [
    {
        title: "Les fondamentaux",
        intro: "<p>Cette partie présente les notions de base de l'algorithmique.</p>",
        chapters: [
            {
                title: "Qu'est-ce qu'un algorithme ?",
                intro: "<p>Définitions et premiers exemples.</p>",
                paragraphs: [
                    {
                        name: "Définition",
                        notions: [
                            {
                                name: "Algorithme",
                                html: "<p>Un <strong>algorithme</strong> est une suite finie et non ambiguë d'instructions permettant de résoudre un problème.</p><p>Exemple : une recette de cuisine.</p>",
                            },
                            {
                                name: "Programme",
                                html: "<p>Un <strong>programme</strong> est la traduction d'un algorithme dans un langage compréhensible par la machine (Python, C, Java…).</p>",
                            },
                        ],
                    },
                    {
                        name: "Propriétés",
                        notions: [
                            {
                                name: "Terminaison",
                                html: "<p>Un algorithme doit <em>toujours</em> s'arrêter après un nombre fini d'étapes.</p>",
                            },
                            {
                                name: "Correction",
                                html: "<p>Un algorithme est <strong>correct</strong> s'il produit le résultat attendu pour toute entrée valide.</p>",
                            },
                        ],
                    },
                ],
            },
            {
                title: "Variables et types",
                paragraphs: [
                    {
                        name: "Variables",
                        notions: [
                            {
                                name: "Déclaration",
                                html: "<p>Une variable associe un <strong>nom</strong> à une <strong>valeur</strong> stockée en mémoire.</p><pre><code>age = 20</code></pre>",
                            },
                            {
                                name: "Affectation",
                                html: "<p>L'affectation modifie la valeur d'une variable : <code>age = age + 1</code>.</p>",
                            },
                        ],
                    },
                    {
                        name: "Types de base",
                        notions: [
                            {
                                name: "Entiers et réels",
                                html: "<p>Les entiers (<code>int</code>) et les réels (<code>float</code>) représentent des nombres.</p>",
                            },
                            {
                                name: "Chaînes et booléens",
                                html: "<p>Une chaîne (<code>str</code>) contient du texte ; un booléen vaut <code>True</code> ou <code>False</code>.</p>",
                            },
                        ],
                    },
                ],
            },
        ],
    },
    {
        title: "Structures de contrôle",
        intro: "<p>Conditions et boucles permettent de contrôler l'exécution.</p>",
        chapters: [
            {
                title: "Les conditions",
                paragraphs: [
                    {
                        name: "Si / Sinon",
                        notions: [
                            {
                                name: "Instruction if",
                                html: "<p>L'instruction <code>if</code> exécute un bloc uniquement si une condition est vraie.</p><pre><code>if note &gt;= 10:\n    print(\"Admis\")</code></pre>",
                            },
                            {
                                name: "Instruction else",
                                html: "<p><code>else</code> traite le cas où la condition est fausse.</p>",
                            },
                        ],
                    },
                ],
            },
            {
                title: "Les boucles",
                paragraphs: [
                    {
                        name: "Boucle pour",
                        notions: [
                            {
                                name: "Boucle for",
                                html: "<p>La boucle <code>for</code> répète un bloc un nombre connu de fois.</p><pre><code>for i in range(5):\n    print(i)</code></pre>",
                            },
                        ],
                    },
                    {
                        name: "Boucle tant que",
                        notions: [
                            {
                                name: "Boucle while",
                                html: "<p>La boucle <code>while</code> répète un bloc tant qu'une condition reste vraie.</p>",
                            },
                            {
                                name: "Boucle infinie",
                                html: "<p>Attention : si la condition ne devient jamais fausse, la boucle ne s'arrête pas.</p>",
                            },
                        ],
                    },
                ],
            },
        ],
    },
];

const BD_COURSE: PartSeed[] = [
    {
        title: "Modèle relationnel",
        chapters: [
            {
                title: "Tables et clés",
                paragraphs: [
                    {
                        name: "Vocabulaire",
                        notions: [
                            { name: "Table", html: "<p>Une <strong>table</strong> regroupe des lignes de même structure.</p>" },
                            { name: "Clé primaire", html: "<p>La <strong>clé primaire</strong> identifie chaque ligne de façon unique.</p>" },
                        ],
                    },
                ],
            },
        ],
    },
    {
        title: "Langage SQL",
        chapters: [
            {
                title: "Requêtes simples",
                paragraphs: [
                    {
                        name: "SELECT",
                        notions: [
                            { name: "Projection", html: "<p><code>SELECT nom FROM etudiants;</code></p>" },
                            { name: "Sélection", html: "<p><code>SELECT * FROM etudiants WHERE age &gt; 18;</code></p>" },
                        ],
                    },
                ],
            },
        ],
    },
];

const PERSO_COURSE: PartSeed[] = [
    {
        title: "Introduction au Web",
        chapters: [
            {
                title: "HTML",
                paragraphs: [
                    {
                        name: "Balises",
                        notions: [{ name: "Structure d'une page", html: "<p>Une page HTML contient <code>&lt;head&gt;</code> et <code>&lt;body&gt;</code>.</p>" }],
                    },
                ],
            },
        ],
    },
];

// ─────────────────────────── Helpers ───────────────────────────

type CreatedTree = {
    parts: { id: string; title: string }[];
    chapters: { id: string; title: string }[];
    paragraphs: { id: string; name: string }[];
    notions: { id: string; name: string }[];
};

async function createStructure(projectId: string, ownerId: string, course: PartSeed[]): Promise<CreatedTree> {
    const tree: CreatedTree = { parts: [], chapters: [], paragraphs: [], notions: [] };
    for (const [pi, part] of course.entries()) {
        const p = await prisma.part.create({
            data: { part_title: part.title, part_intro: part.intro ?? null, part_number: pi + 1, parent_pr: projectId, owner_id: ownerId },
        });
        tree.parts.push({ id: p.part_id, title: p.part_title });
        for (const [ci, chapter] of part.chapters.entries()) {
            const c = await prisma.chapter.create({
                data: { chapter_title: chapter.title, chapter_intro: chapter.intro ?? null, chapter_number: ci + 1, parent_part: p.part_id, owner_id: ownerId },
            });
            tree.chapters.push({ id: c.chapter_id, title: c.chapter_title });
            for (const [ai, para] of chapter.paragraphs.entries()) {
                const pa = await prisma.paragraph.create({
                    data: { para_name: para.name, para_intro: para.intro ?? null, para_number: ai + 1, parent_chapter: c.chapter_id, owner_id: ownerId },
                });
                tree.paragraphs.push({ id: pa.para_id, name: pa.para_name });
                for (const [ni, notion] of para.notions.entries()) {
                    const n = await prisma.notion.create({
                        data: { notion_name: notion.name, notion_content: notion.html, notion_number: ni + 1, parent_para: pa.para_id, owner_id: ownerId },
                    });
                    tree.notions.push({ id: n.notion_id, name: n.notion_name });
                }
            }
        }
    }
    return tree;
}

/** Même format que src/lib/project-snapshot.ts (buildProjectSnapshot). */
async function snapshot(projectId: string) {
    const project = await prisma.project.findUniqueOrThrow({ where: { pr_id: projectId } });
    const parts = await prisma.part.findMany({
        where: { parent_pr: projectId },
        orderBy: { part_number: "asc" },
        include: {
            chapters: {
                orderBy: { chapter_number: "asc" },
                include: { paragraphs: { orderBy: { para_number: "asc" }, include: { notions: { orderBy: { notion_number: "asc" } } } } },
            },
        },
    });
    const structure = parts.map(({ part_ydoc: _p, ...part }) => ({
        ...part,
        chapters: part.chapters.map(({ chapter_ydoc: _c, ...chapter }) => ({
            ...chapter,
            paragraphs: chapter.paragraphs.map(({ para_ydoc: _pa, ...para }) => ({
                ...para,
                notions: para.notions.map(({ notion_ydoc: _n, ...notion }) => notion),
            })),
        })),
    }));
    return JSON.parse(
        JSON.stringify({
            project: {
                pr_id: project.pr_id,
                pr_name: project.pr_name,
                description: project.description,
                category: project.category,
                level: project.level,
                tags: project.tags,
                author: project.author,
                language: project.language,
            },
            structure,
        })
    ) as Prisma.InputJsonValue;
}

async function wipe() {
    // Ordre : enfants avant parents (MongoDB n'applique pas les cascades Prisma sur deleteMany)
    await prisma.learningActivity.deleteMany();
    await prisma.submission.deleteMany();
    await prisma.exercise.deleteMany();
    await prisma.assignmentSubmission.deleteMany();
    await prisma.assignment.deleteMany();
    await prisma.announcementComment.deleteMany();
    await prisma.announcement.deleteMany();
    await prisma.classroomProject.deleteMany();
    await prisma.enrollment.deleteMany();
    await prisma.classroom.deleteMany();
    await prisma.notification.deleteMany();
    await prisma.ltiResourceLink.deleteMany();
    await prisma.granuleRevision.deleteMany();
    await prisma.projectRevision.deleteMany();
    await prisma.comment.deleteMany({ where: { parent_comment_id: { not: null } } });
    await prisma.comment.deleteMany();
    await prisma.invitation.deleteMany();
    await prisma.projectLike.deleteMany();
    await prisma.view.deleteMany();
    await prisma.like.deleteMany();
    await prisma.document.deleteMany();
    await prisma.notion.deleteMany();
    await prisma.paragraph.deleteMany();
    await prisma.chapter.deleteMany();
    await prisma.part.deleteMany();
    await prisma.marketplaceItem.deleteMany();
    await prisma.vaultItem.deleteMany();
    await prisma.template.deleteMany();
    await prisma.project.deleteMany();
    await prisma.user.deleteMany();
}

// ─────────────────────────── Seed ───────────────────────────

async function main() {
    const url = process.env.DATABASE_URL ?? "";
    const dbName = dbNameFromUrl(url);
    if (!/test/i.test(dbName)) {
        throw new Error(`Refus : la base "${dbName || "(aucune)"}" ne contient pas "test" dans son nom. Ce script vide la base.`);
    }
    console.log(`▶ Base cible : ${dbName}`);

    console.log("• Nettoyage…");
    await wipe();

    // ── Utilisateurs ──
    console.log("• Utilisateurs…");
    const hash = await bcrypt.hash(PASSWORD, 10);
    const mk = (email: string, firstname: string, lastname: string, occupation: string, role = "user") =>
        prisma.user.create({ data: { user_id: fixedId(email), email, firstname, lastname, occupation, password: hash, org: "Université XCCM", role } });

    const prof = await mk("prof.dupont@xccm.test", "Jean", "Dupont", "Enseignant");
    const marie = await mk("marie.editrice@xccm.test", "Marie", "Kamga", "Enseignante");
    const paul = await mk("paul.commentateur@xccm.test", "Paul", "Nana", "Relecteur");
    const lea = await mk("lea.lectrice@xccm.test", "Léa", "Mbida", "Étudiante");
    const attente = await mk("invite.attente@xccm.test", "Hugo", "Essomba", "Enseignant");
    const externe = await mk("externe@xccm.test", "Sarah", "Ngo", "Visiteuse");
    const etu1 = await mk("etudiant1@xccm.test", "Alice", "Fotso", "Étudiante");
    const etu2 = await mk("etudiant2@xccm.test", "Bruno", "Tchoua", "Étudiant");
    const etu3 = await mk("etudiant3@xccm.test", "Chloé", "Abena", "Étudiante");

    // ── Projets ──
    console.log("• Projets et structure…");
    const algo = await prisma.project.create({
        data: {
            pr_id: fixedId("project:Algorithmique 101"),
            pr_name: "Algorithmique 101",
            owner_id: prof.user_id,
            description: "Cours d'introduction à l'algorithmique pour la première année.",
            category: "Informatique",
            level: "Débutant",
            tags: "algorithmique,python,boucles",
            author: "Jean Dupont",
            max_revisions: 10,
        },
    });
    const bd = await prisma.project.create({
        data: {
            pr_id: fixedId("project:Bases de données"),
            pr_name: "Bases de données",
            owner_id: prof.user_id,
            description: "Modèle relationnel et SQL.",
            category: "Informatique",
            level: "Intermédiaire",
            max_revisions: 3,
            revision_retention_days: 30,
        },
    });
    const perso = await prisma.project.create({
        data: { pr_id: fixedId("project:Projet de Marie"), pr_name: "Projet de Marie", owner_id: marie.user_id, description: "Projet personnel de Marie.", category: "Web" },
    });

    const algoTree = await createStructure(algo.pr_id, prof.user_id, ALGO_COURSE);
    const bdTree = await createStructure(bd.pr_id, prof.user_id, BD_COURSE);
    await createStructure(perso.pr_id, marie.user_id, PERSO_COURSE);

    // ── Invitations (Module 8 : rôles) ──
    console.log("• Invitations…");
    const invite = (pr_id: string, host_id: string, guest_id: string, role: "EDITOR" | "COMMENTATOR" | "VIEWER", state: "Pending" | "Accepted" | "Rejected") =>
        prisma.invitation.create({
            data: {
                pr_id,
                host_id,
                guest_id,
                role,
                invitation_state: state,
                invitation_token: token(),
                response_at: state === "Pending" ? null : daysAgo(5),
                invited_at: daysAgo(7),
            },
        });
    await invite(algo.pr_id, prof.user_id, marie.user_id, "EDITOR", "Accepted");
    await invite(algo.pr_id, prof.user_id, paul.user_id, "COMMENTATOR", "Accepted");
    await invite(algo.pr_id, prof.user_id, lea.user_id, "VIEWER", "Accepted");
    await invite(algo.pr_id, prof.user_id, attente.user_id, "EDITOR", "Pending");
    await invite(algo.pr_id, prof.user_id, externe.user_id, "VIEWER", "Rejected");
    await invite(bd.pr_id, prof.user_id, paul.user_id, "EDITOR", "Accepted");
    await invite(perso.pr_id, marie.user_id, prof.user_id, "COMMENTATOR", "Accepted");

    // ── Versions (Module 8) ──
    // v1 = état initial ; puis modifications ; v2 ; puis nouvelle modif ; v3. L'état actuel diffère de v3.
    console.log("• Versions…");
    const notionByName = (name: string) => algoTree.notions.find((n) => n.name === name)!;
    await prisma.projectRevision.create({
        data: { project_id: algo.pr_id, creator_id: prof.user_id, label: "Version initiale", snapshot: await snapshot(algo.pr_id), created_at: daysAgo(10) },
    });
    await prisma.notion.update({
        where: { notion_id: notionByName("Algorithme").id },
        data: {
            notion_content:
                "<p>Un <strong>algorithme</strong> est une suite finie et non ambiguë d'instructions permettant de résoudre un problème ou d'accomplir une tâche.</p><p>Exemples : une recette de cuisine, un itinéraire GPS.</p>",
        },
    });
    await prisma.chapter.update({ where: { chapter_id: algoTree.chapters[1].id }, data: { chapter_title: "Variables et types de données" } });
    await prisma.projectRevision.create({
        data: { project_id: algo.pr_id, creator_id: marie.user_id, label: "Relecture de Marie", snapshot: await snapshot(algo.pr_id), created_at: daysAgo(6) },
    });
    const loopPara = algoTree.paragraphs.find((p) => p.name === "Boucle pour")!;
    const parcours = await prisma.notion.create({
        data: {
            notion_name: "Parcours de liste",
            notion_number: 2,
            parent_para: loopPara.id,
            owner_id: marie.user_id,
            notion_content: "<p>On peut parcourir directement les éléments d'une liste : <code>for x in ma_liste:</code></p>",
        },
    });
    await prisma.projectRevision.create({
        data: { project_id: algo.pr_id, creator_id: prof.user_id, label: "Ajout parcours de liste", snapshot: await snapshot(algo.pr_id), created_at: daysAgo(3) },
    });
    // Modification non versionnée : visible en comparant "Version actuelle" avec la v3
    const infiniteBefore = (await prisma.notion.findUnique({ where: { notion_id: notionByName("Boucle infinie").id } }))!.notion_content;
    await prisma.notion.update({
        where: { notion_id: notionByName("Boucle infinie").id },
        data: { notion_content: "<p><strong>Attention</strong> : si la condition ne devient jamais fausse, la boucle ne s'arrête pas. Utilisez <code>break</code> pour en sortir.</p>" },
    });
    // Projet BD : 3 versions = limite atteinte (max_revisions = 3)
    for (const [i, label] of ["Plan", "Brouillon SQL", "Avant relecture"].entries()) {
        await prisma.projectRevision.create({
            data: { project_id: bd.pr_id, creator_id: prof.user_id, label, snapshot: await snapshot(bd.pr_id), created_at: daysAgo(20 - i * 5) },
        });
    }

    // Historique d'une notion (GranuleRevision)
    await prisma.granuleRevision.create({
        data: {
            notion_id: notionByName("Algorithme").id,
            project_id: algo.pr_id,
            author_id: marie.user_id,
            content_before: "<p>Un <strong>algorithme</strong> est une suite finie et non ambiguë d'instructions permettant de résoudre un problème.</p><p>Exemple : une recette de cuisine.</p>",
            content_after:
                "<p>Un <strong>algorithme</strong> est une suite finie et non ambiguë d'instructions permettant de résoudre un problème ou d'accomplir une tâche.</p><p>Exemples : une recette de cuisine, un itinéraire GPS.</p>",
            created_at: daysAgo(6),
        },
    });

    // Modifications postérieures à la v3, par plusieurs auteurs (« Qui a fait quoi », journal d'activité,
    // comparaison v3 ↔ version actuelle avec « Modifié par »)
    const algoV2 =
        "<p>Un <strong>algorithme</strong> est une suite finie et non ambiguë d'instructions permettant de résoudre un problème ou d'accomplir une tâche.</p><p>Exemples : une recette de cuisine, un itinéraire GPS.</p>";
    const algoV3 = `${algoV2}<p>Un <em>programme</em> est la traduction d'un algorithme dans un langage compris par la machine.</p>`;
    await prisma.notion.update({ where: { notion_id: notionByName("Algorithme").id }, data: { notion_content: algoV3 } });
    await prisma.granuleRevision.create({
        data: { notion_id: notionByName("Algorithme").id, project_id: algo.pr_id, author_id: prof.user_id, content_before: algoV2, content_after: algoV3, created_at: daysAgo(2) },
    });

    const parcoursV2 = `${parcours.notion_content}<p>Pour obtenir aussi la position : <code>for i, x in enumerate(ma_liste):</code></p>`;
    await prisma.notion.update({ where: { notion_id: parcours.notion_id }, data: { notion_content: parcoursV2 } });
    await prisma.granuleRevision.create({
        data: { notion_id: parcours.notion_id, project_id: algo.pr_id, author_id: prof.user_id, content_before: parcours.notion_content, content_after: parcoursV2, created_at: daysAgo(2) },
    });

    await prisma.granuleRevision.create({
        data: {
            notion_id: notionByName("Boucle infinie").id,
            project_id: algo.pr_id,
            author_id: marie.user_id,
            content_before: infiniteBefore,
            content_after: "<p><strong>Attention</strong> : si la condition ne devient jamais fausse, la boucle ne s'arrête pas. Utilisez <code>break</code> pour en sortir.</p>",
            created_at: daysAgo(1),
        },
    });

    // ── Commentaires (Module 8 : fils, statut, ancrage, mentions) ──
    console.log("• Commentaires…");
    const comment = (data: Omit<Prisma.CommentUncheckedCreateInput, "pr_id"> & { pr_id?: string }) =>
        prisma.comment.create({ data: { pr_id: algo.pr_id, ...data } });

    const nAlgo = notionByName("Algorithme");
    const c1 = await comment({
        author_id: paul.user_id,
        content: "La définition pourrait citer un exemple informatique en plus de la recette. @Marie Kamga qu'en penses-tu ?",
        granule_type: "notion",
        granule_id: nAlgo.id,
        anchor_text: "suite finie et non ambiguë",
        anchor_start: 37,
        anchor_end: 63,
        mentions: [marie.user_id],
        created_at: daysAgo(5),
    });
    await comment({ author_id: marie.user_id, content: "Bonne idée, j'ai ajouté l'itinéraire GPS.", parent_comment_id: c1.comment_id, created_at: daysAgo(4) });
    await comment({ author_id: prof.user_id, content: "Parfait, merci à vous deux.", parent_comment_id: c1.comment_id, created_at: daysAgo(4) });

    const nWhile = notionByName("Boucle while");
    await comment({
        author_id: paul.user_id,
        content: "Il manque un exemple de code pour la boucle while.",
        granule_type: "notion",
        granule_id: nWhile.id,
        status: "OPEN",
        created_at: daysAgo(2),
    });
    const c3 = await comment({
        author_id: marie.user_id,
        content: "Faute de frappe corrigée dans « Affectation ».",
        granule_type: "notion",
        granule_id: notionByName("Affectation").id,
        status: "RESOLVED",
        created_at: daysAgo(8),
    });
    await comment({ author_id: prof.user_id, content: "Merci !", parent_comment_id: c3.comment_id, created_at: daysAgo(8) });
    await comment({
        author_id: prof.user_id,
        content: "@Paul Nana peux-tu relire toute la partie « Structures de contrôle » avant vendredi ?",
        granule_type: "part",
        granule_id: algoTree.parts[1].id,
        mentions: [paul.user_id],
        created_at: daysAgo(1),
    });
    await comment({ author_id: prof.user_id, content: "Commentaire général : le cours est presque prêt pour la classe.", created_at: daysAgo(1) });

    await prisma.notification.createMany({
        data: [
            {
                user_id: marie.user_id,
                type: "COMMENT_MENTION",
                message: "Paul Nana vous a mentionné dans un commentaire sur « Algorithmique 101 »",
                link: `/edit?projectName=${encodeURIComponent(algo.pr_name)}&panel=comments`,
                created_at: daysAgo(5),
            },
            {
                user_id: paul.user_id,
                type: "COMMENT_MENTION",
                message: "Jean Dupont vous a mentionné dans un commentaire sur « Algorithmique 101 »",
                link: `/edit?projectName=${encodeURIComponent(algo.pr_name)}&panel=comments`,
                created_at: daysAgo(1),
            },
            {
                user_id: attente.user_id,
                type: "PROJECT_INVITATION",
                message: "Jean Dupont vous invite à collaborer sur « Algorithmique 101 »",
                created_at: daysAgo(7),
            },
        ],
    });

    // ── Exercices (lecteur intégré + export IMSCC) ──
    console.log("• Exercices et soumissions…");
    const ex = (data: Omit<Prisma.ExerciseUncheckedCreateInput, "creator_id">) =>
        prisma.exercise.create({ data: { creator_id: prof.user_id, ...data } });

    const qcu = await ex({
        type: "QCU",
        title: "Définition d'un algorithme",
        notion_id: nAlgo.id,
        order: 1,
        parameters: {
            question: "Un algorithme doit être :",
            options: [
                { id: "a", text: "Fini et non ambigu", isCorrect: true },
                { id: "b", text: "Écrit en Python", isCorrect: false },
                { id: "c", text: "Infini", isCorrect: false },
            ],
        },
        settings: { points: 10, maxAttempts: 3 },
    });
    const qcm = await ex({
        type: "QCM",
        title: "Types de base",
        notion_id: notionByName("Entiers et réels").id,
        order: 1,
        parameters: {
            question: "Lesquels sont des types numériques ?",
            options: [
                { id: "a", text: "int", isCorrect: true },
                { id: "b", text: "float", isCorrect: true },
                { id: "c", text: "str", isCorrect: false },
                { id: "d", text: "bool", isCorrect: false },
            ],
        },
        settings: { points: 10 },
    });
    const qro = await ex({
        type: "QRO",
        title: "Mot-clé de boucle",
        notion_id: notionByName("Boucle for").id,
        order: 1,
        parameters: { question: "Quel mot-clé Python permet de répéter un bloc un nombre connu de fois ?", expectedAnswer: "for", caseSensitive: false },
        settings: { points: 5 },
    });
    const fill = await ex({
        type: "FILL_BLANKS",
        title: "Compléter la condition",
        notion_id: notionByName("Instruction if").id,
        order: 1,
        parameters: { text: "En Python, une condition commence par le mot-clé {{blank:b1}}.", blanks: [{ id: "b1", answer: "if", alternatives: ["IF"] }] },
        settings: { points: 5 },
    });
    await ex({
        type: "FILL_BLANKS",
        title: "Compléter la boucle",
        notion_id: notionByName("Boucle while").id,
        order: 1,
        parameters: {
            text: "La boucle {{blank:b1}} répète tant que la condition est {{blank:b2}}.",
            blanks: [
                { id: "b1", answer: "while" },
                { id: "b2", answer: "vraie", alternatives: ["True"] },
            ],
        },
        settings: { points: 10 },
    });
    await ex({
        type: "CODE",
        title: "Somme de 1 à n",
        chapter_id: algoTree.chapters[3].id,
        order: 1,
        parameters: {
            question: "Écrire une fonction somme(n) qui renvoie 1 + 2 + … + n.",
            language: "python",
            starterCode: "def somme(n):\n    # à compléter\n    pass",
        },
        settings: { points: 10 },
    });
    await ex({
        type: "QROA",
        title: "Expliquer la terminaison",
        notion_id: notionByName("Terminaison").id,
        order: 1,
        parameters: { question: "Pourquoi un algorithme doit-il se terminer ?", expectedAnswer: "Pour produire un résultat en temps fini." },
        settings: { points: 10 },
    });
    await ex({
        type: "QCU",
        title: "Clé primaire",
        notion_id: bdTree.notions.find((n) => n.name === "Clé primaire")!.id,
        order: 1,
        parameters: {
            question: "Une clé primaire doit être :",
            options: [
                { id: "a", text: "Unique", isCorrect: true },
                { id: "b", text: "Facultative", isCorrect: false },
            ],
        },
        settings: { points: 10 },
    });

    await prisma.submission.createMany({
        data: [
            { student_id: etu1.user_id, exercise_id: qcu.id, answers: { selectedOptionId: "a" }, score: 10, feedback: "✅ Bonne réponse !", submitted_at: daysAgo(2) },
            { student_id: etu2.user_id, exercise_id: qcu.id, answers: { selectedOptionId: "b" }, score: 0, feedback: "❌ Mauvaise réponse.", submitted_at: daysAgo(2) },
            { student_id: etu1.user_id, exercise_id: qcm.id, answers: { selectedOptionIds: ["a", "b"] }, score: 10, feedback: "✅ Toutes les bonnes réponses.", submitted_at: daysAgo(1) },
            { student_id: etu3.user_id, exercise_id: qro.id, answers: { text: "for" }, score: 5, feedback: "✅ Correct !", submitted_at: daysAgo(1) },
            { student_id: lea.user_id, exercise_id: fill.id, answers: { blanks: { b1: "if" } }, score: 5, feedback: "1/1 trous correctement remplis.", submitted_at: daysAgo(1) },
        ],
    });

    // ── Classe (LMS interne) ──
    console.log("• Classe, devoirs, annonces…");
    const classroom = await prisma.classroom.create({
        data: { name: "L1 Informatique — Groupe A", description: "Classe de test", join_code: "TEST01", teacher_id: prof.user_id, pass_threshold: 50 },
    });
    for (const s of [etu1, etu2, etu3, lea]) {
        await prisma.enrollment.create({ data: { student_id: s.user_id, classroom_id: classroom.id } });
    }
    await prisma.classroomProject.create({ data: { classroom_id: classroom.id, project_id: algo.pr_id } });
    const assignment = await prisma.assignment.create({
        data: { classroom_id: classroom.id, title: "TP1 — Boucles", description: "Écrire trois programmes utilisant for et while.", due_date: new Date(Date.now() + 7 * 86_400_000), max_points: 20 },
    });
    await prisma.assignmentSubmission.create({
        data: { assignment_id: assignment.id, student_id: etu1.user_id, content: "Voici mes trois programmes…", score: 16, feedback: "Bon travail." },
    });
    const ann = await prisma.announcement.create({
        data: { classroom_id: classroom.id, author_id: prof.user_id, content: "Bienvenue ! Le cours Algorithmique 101 est disponible." },
    });
    await prisma.announcementComment.create({ data: { announcement_id: ann.id, author_id: etu2.user_id, content: "Merci monsieur !" } });

    // ── Lien LTI (Module 9) ──
    await prisma.ltiResourceLink.create({
        data: {
            platform_iss: "https://moodle.exemple.test",
            deployment_id: "1",
            context_id: "course-42",
            context_title: "Algorithmique (Moodle de test)",
            resource_link_id: "rl-algo-101",
            title: "XCCM2 — Algorithmique 101",
            project_id: algo.pr_id,
            owner_id: prof.user_id,
        },
    });

    // ── Résumé ──
    const counts = {
        users: await prisma.user.count(),
        projects: await prisma.project.count(),
        notions: await prisma.notion.count(),
        invitations: await prisma.invitation.count(),
        comments: await prisma.comment.count(),
        revisions: await prisma.projectRevision.count(),
        exercises: await prisma.exercise.count(),
        submissions: await prisma.submission.count(),
    };
    console.log("✔ Terminé :", counts);
}

main()
    .catch((e) => {
        console.error("✖ Échec du seed :", e.message ?? e);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
