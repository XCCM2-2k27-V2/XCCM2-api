/**
 * @fileoverview Module 9 — Export IMS Common Cartridge 1.1 (.imscc)
 *
 * Le paquet produit est importable dans Moodle, Canvas, Brightspace, Blackboard… :
 *  - imsmanifest.xml : métadonnées LOM + organisation Partie → Chapitre → Paragraphe → Notion
 *  - wiki_content/*.html : une page web par granule (intro des parties/chapitres/paragraphes, notions).
 *    Le dossier wiki_content/ est celui que Canvas importe comme « Pages » (ailleurs, il
 *    importe les HTML comme de simples fichiers) ; Moodle et les autres LMS l'acceptent aussi.
 *  - assessments/*   : exercices QCU / QCM / QRO / texte à trous au format QTI 1.2 (profil CC)
 *  - Les liens internes entre notions sont réécrits vers les pages du paquet.
 */
import prisma from "@/lib/prisma";
import { ZipWriter } from "@/lib/zip-writer";

const CC_NS = "http://www.imsglobal.org/xsd/imsccv1p1/imscp_v1p1";
const LOM_NS = "http://ltsc.ieee.org/xsd/imsccv1p1/LOM/manifest";
const LOMR_NS = "http://ltsc.ieee.org/xsd/imsccv1p1/LOM/resource";

function xml(value: unknown): string {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function langCode(language: string | null | undefined): string {
    const l = (language || "").toLowerCase();
    if (l.startsWith("fr")) return "fr";
    if (l.startsWith("en") || l.startsWith("ang")) return "en";
    if (l.startsWith("es")) return "es";
    if (l.startsWith("de") || l.startsWith("all")) return "de";
    return "fr";
}

function htmlPage(title: string, body: string, lang: string): string {
    return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${xml(title)}</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.6;max-width:860px;margin:0 auto;padding:24px;color:#1f2937}
h1{color:#99334C;font-size:1.6rem}img{max-width:100%;height:auto}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:4px 8px}
pre,code{background:#f3f4f6;border-radius:4px}pre{padding:12px;overflow:auto}
</style>
</head>
<body>
<h1>${xml(title)}</h1>
${body || "<p></p>"}
</body>
</html>`;
}

type Exercise = {
    id: string;
    type: "QCU" | "QCM" | "QRO" | "QROA" | "CODE" | "FILL_BLANKS";
    title: string;
    description: string | null;
    parameters: any;
    order: number;
};

/** Convertit un exercice en item QTI 1.2 (profil Common Cartridge), ou null si non représentable. */
function exerciseToQtiItem(ex: Exercise, index: number): string | null {
    const p = (ex.parameters ?? {}) as any;
    const ident = `Q${index}_${ex.id}`;
    const stem = xml(p.question || p.text || ex.description || ex.title);
    const meta = (profile: string) =>
        `<itemmetadata><qtimetadata><qtimetadatafield><fieldlabel>cc_profile</fieldlabel><fieldentry>${profile}</fieldentry></qtimetadatafield></qtimetadata></itemmetadata>`;

    if ((ex.type === "QCU" || ex.type === "QCM") && Array.isArray(p.options) && p.options.length > 0) {
        const multiple = ex.type === "QCM";
        const options = p.options.map((o: any, i: number) => ({ id: `o${i + 1}`, text: o.text, correct: !!o.isCorrect }));
        const labels = options
            .map((o: any) => `<response_label ident="${o.id}"><material><mattext texttype="text/html">${xml(o.text)}</mattext></material></response_label>`)
            .join("");
        const correct = options.filter((o: any) => o.correct);
        const wrong = options.filter((o: any) => !o.correct);
        const condition = multiple
            ? `<and>${correct.map((o: any) => `<varequal respident="response1">${o.id}</varequal>`).join("")}${wrong
                  .map((o: any) => `<not><varequal respident="response1">${o.id}</varequal></not>`)
                  .join("")}</and>`
            : `<varequal respident="response1">${correct[0]?.id ?? "o1"}</varequal>`;
        return `<item ident="${ident}" title="${xml(ex.title)}">${meta(multiple ? "cc.multiple_response.v0p1" : "cc.multiple_choice.v0p1")}
<presentation><material><mattext texttype="text/html">${stem}</mattext></material>
<response_lid ident="response1" rcardinality="${multiple ? "Multiple" : "Single"}"><render_choice>${labels}</render_choice></response_lid></presentation>
<resprocessing><outcomes><decvar maxvalue="100" minvalue="0" varname="SCORE" vartype="Decimal"/></outcomes>
<respcondition continue="No"><conditionvar>${condition}</conditionvar><setvar action="Set" varname="SCORE">100</setvar></respcondition></resprocessing></item>`;
    }

    if (ex.type === "FILL_BLANKS" && Array.isArray(p.blanks) && p.blanks.length === 1) {
        const blank = p.blanks[0];
        const answers = [blank.answer, ...(blank.alternatives || [])].filter(Boolean);
        const text = xml(String(p.text || "").replace(/\{\{blank:[^}]+\}\}/g, "_____"));
        return `<item ident="${ident}" title="${xml(ex.title)}">${meta("cc.fib.v0p1")}
<presentation><material><mattext texttype="text/html">${text}</mattext></material>
<response_str ident="response1" rcardinality="Single"><render_fib><response_label ident="answer1"/></render_fib></response_str></presentation>
<resprocessing><outcomes><decvar maxvalue="100" minvalue="0" varname="SCORE" vartype="Decimal"/></outcomes>
<respcondition continue="No"><conditionvar>${answers
            .map((a: string) => `<varequal respident="response1" case="No">${xml(a)}</varequal>`)
            .join("")}</conditionvar><setvar action="Set" varname="SCORE">100</setvar></respcondition></resprocessing></item>`;
    }

    if (ex.type === "QRO" || ex.type === "QROA") {
        return `<item ident="${ident}" title="${xml(ex.title)}">${meta("cc.essay.v0p1")}
<presentation><material><mattext texttype="text/html">${stem}</mattext></material>
<response_str ident="response1" rcardinality="Single"><render_fib><response_label ident="answer1" rshuffle="No"/></render_fib></response_str></presentation>
<resprocessing><outcomes><decvar maxvalue="100" minvalue="0" varname="SCORE" vartype="Decimal"/></outcomes></resprocessing></item>`;
    }

    return null; // CODE ou texte à trous multiple : exporté en page HTML
}

function exerciseToHtml(ex: Exercise): string {
    const p = (ex.parameters ?? {}) as any;
    let body = `<h2>${xml(ex.title)}</h2>`;
    if (ex.description) body += `<p>${xml(ex.description)}</p>`;
    if (p.question) body += `<p>${xml(p.question)}</p>`;
    if (p.text) body += `<p>${xml(String(p.text).replace(/\{\{blank:[^}]+\}\}/g, "_____"))}</p>`;
    if (p.starterCode) body += `<pre><code>${xml(p.starterCode)}</code></pre>`;
    return body;
}

export interface ImsccResult {
    buffer: Buffer;
    fileName: string;
}

/** Construit le paquet .imscc d'un projet. */
export async function generateImscc(projectId: string): Promise<ImsccResult | null> {
    const project = await prisma.project.findUnique({
        where: { pr_id: projectId },
        include: {
            owner: { select: { firstname: true, lastname: true } },
            parts: {
                orderBy: { part_number: "asc" },
                include: {
                    chapters: {
                        orderBy: { chapter_number: "asc" },
                        include: {
                            paragraphs: {
                                orderBy: { para_number: "asc" },
                                include: { notions: { orderBy: { notion_number: "asc" } } },
                            },
                        },
                    },
                },
            },
        },
    });
    if (!project) return null;

    const exercises = (await prisma.exercise.findMany({
        where: {
            OR: [
                { project_id: project.pr_id },
                { part_id: { in: project.parts.map((p) => p.part_id) } },
                { chapter_id: { in: project.parts.flatMap((p) => p.chapters.map((c) => c.chapter_id)) } },
                {
                    para_id: {
                        in: project.parts.flatMap((p) => p.chapters.flatMap((c) => c.paragraphs.map((pa) => pa.para_id))),
                    },
                },
                {
                    notion_id: {
                        in: project.parts.flatMap((p) =>
                            p.chapters.flatMap((c) => c.paragraphs.flatMap((pa) => pa.notions.map((n) => n.notion_id)))
                        ),
                    },
                },
            ],
        },
        orderBy: { order: "asc" },
    })) as unknown as (Exercise & { project_id: string | null; part_id: string | null; chapter_id: string | null; para_id: string | null; notion_id: string | null })[];

    const lang = langCode(project.language);
    const zip = new ZipWriter();
    const resources: string[] = [];
    let counter = 0;
    const nextId = (prefix: string) => `${prefix}${++counter}`;

    // Pages : granuleId → fichier, pour réécrire les liens internes
    const pageFile = new Map<string, string>();
    for (const part of project.parts) {
        pageFile.set(part.part_id, `wiki_content/part_${part.part_id}.html`);
        for (const ch of part.chapters) {
            pageFile.set(ch.chapter_id, `wiki_content/chapter_${ch.chapter_id}.html`);
            for (const pa of ch.paragraphs) {
                pageFile.set(pa.para_id, `wiki_content/paragraph_${pa.para_id}.html`);
                for (const n of pa.notions) pageFile.set(n.notion_id, `wiki_content/notion_${n.notion_id}.html`);
            }
        }
    }
    const rewriteLinks = (html: string) =>
        html.replace(/href="([^"]*)"/g, (all, href: string) => {
            for (const [id, file] of pageFile) {
                // Seules les notions ont toujours une page ; les intros vides n'en ont pas
                if (file.startsWith("wiki_content/notion_") && href.includes(id)) return `href="${file.replace("wiki_content/", "")}"`;
            }
            return all;
        });

    const addPage = (granuleId: string, title: string, html: string | null | undefined) => {
        const file = pageFile.get(granuleId)!;
        const resId = nextId("R_");
        zip.add(file, htmlPage(title, rewriteLinks(html || ""), lang));
        resources.push(`<resource identifier="${resId}" type="webcontent" href="${file}"><file href="${file}"/></resource>`);
        return resId;
    };

    const addExercises = (filter: (e: (typeof exercises)[number]) => boolean, label: string): string => {
        const list = exercises.filter(filter);
        if (list.length === 0) return "";
        let items = "";
        const qti: string[] = [];
        const htmlFallback: string[] = [];
        list.forEach((ex, i) => {
            const item = exerciseToQtiItem(ex, i + 1);
            if (item) qti.push(item);
            else htmlFallback.push(exerciseToHtml(ex));
        });
        if (qti.length > 0) {
            const resId = nextId("R_quiz_");
            const file = `assessments/${resId}/assessment.xml`;
            zip.add(
                file,
                `<?xml version="1.0" encoding="UTF-8"?>
<questestinterop xmlns="http://www.imsglobal.org/xsd/ims_qtiasiv1p2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.imsglobal.org/xsd/ims_qtiasiv1p2 http://www.imsglobal.org/profile/cc/ccv1p1/ccv1p1_qtiasiv1p2p1_v1p0.xsd">
<assessment ident="A_${resId}" title="${xml(`Exercices — ${label}`)}">
<qtimetadata>
<qtimetadatafield><fieldlabel>cc_profile</fieldlabel><fieldentry>cc.exam.v0p1</fieldentry></qtimetadatafield>
<qtimetadatafield><fieldlabel>qmd_assessmenttype</fieldlabel><fieldentry>Examination</fieldentry></qtimetadatafield>
<qtimetadatafield><fieldlabel>cc_maxattempts</fieldlabel><fieldentry>unlimited</fieldentry></qtimetadatafield>
</qtimetadata>
<section ident="S_${resId}">
${qti.join("\n")}
</section>
</assessment>
</questestinterop>`
            );
            resources.push(`<resource identifier="${resId}" type="imsqti_xmlv1p2/imscc_xmlv1p1/assessment"><file href="${file}"/></resource>`);
            items += `<item identifier="I_${resId}" identifierref="${resId}"><title>${xml(`Exercices — ${label}`)}</title></item>`;
        }
        if (htmlFallback.length > 0) {
            const resId = nextId("R_ex_");
            const file = `wiki_content/exercises_${resId}.html`;
            zip.add(file, htmlPage(`Exercices pratiques — ${label}`, htmlFallback.join("<hr>"), lang));
            resources.push(`<resource identifier="${resId}" type="webcontent" href="${file}"><file href="${file}"/></resource>`);
            items += `<item identifier="I_${resId}" identifierref="${resId}"><title>${xml(`Exercices pratiques — ${label}`)}</title></item>`;
        }
        return items;
    };

    // ── Organisation hiérarchique ──
    let org = addExercises((e) => !!e.project_id && !e.part_id && !e.chapter_id && !e.para_id && !e.notion_id, project.pr_name);
    for (const part of project.parts) {
        const partTitle = `${part.part_number}. ${part.part_title}`;
        let partItems = "";
        if (part.part_intro) {
            const r = addPage(part.part_id, partTitle, part.part_intro);
            partItems += `<item identifier="I_${r}" identifierref="${r}"><title>Introduction</title></item>`;
        }
        for (const ch of part.chapters) {
            const chTitle = `${part.part_number}.${ch.chapter_number} ${ch.chapter_title}`;
            let chItems = "";
            if (ch.chapter_intro) {
                const r = addPage(ch.chapter_id, chTitle, ch.chapter_intro);
                chItems += `<item identifier="I_${r}" identifierref="${r}"><title>Introduction</title></item>`;
            }
            for (const pa of ch.paragraphs) {
                const paTitle = `${part.part_number}.${ch.chapter_number}.${pa.para_number} ${pa.para_name}`;
                let paItems = "";
                if (pa.para_intro) {
                    const r = addPage(pa.para_id, paTitle, pa.para_intro);
                    paItems += `<item identifier="I_${r}" identifierref="${r}"><title>Introduction</title></item>`;
                }
                for (const n of pa.notions) {
                    const r = addPage(n.notion_id, n.notion_name, n.notion_content);
                    paItems += `<item identifier="I_${r}" identifierref="${r}"><title>${xml(n.notion_name)}</title></item>`;
                    paItems += addExercises((e) => e.notion_id === n.notion_id, n.notion_name);
                }
                paItems += addExercises((e) => e.para_id === pa.para_id && !e.notion_id, pa.para_name);
                chItems += `<item identifier="${nextId("I_pa_")}"><title>${xml(paTitle)}</title>${paItems}</item>`;
            }
            chItems += addExercises((e) => e.chapter_id === ch.chapter_id && !e.para_id && !e.notion_id, ch.chapter_title);
            partItems += `<item identifier="${nextId("I_ch_")}"><title>${xml(chTitle)}</title>${chItems}</item>`;
        }
        partItems += addExercises((e) => e.part_id === part.part_id && !e.chapter_id && !e.para_id && !e.notion_id, part.part_title);
        org += `<item identifier="${nextId("I_part_")}"><title>${xml(partTitle)}</title>${partItems}</item>`;
    }

    const author = [project.author, `${project.owner.firstname} ${project.owner.lastname}`.trim()].filter(Boolean)[0];
    const keywords = (project.tags || "")
        .split(/[,;]/)
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t) => `<lomimscc:keyword><lomimscc:string language="${lang}">${xml(t)}</lomimscc:string></lomimscc:keyword>`)
        .join("");

    const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="M_${project.pr_id}" xmlns="${CC_NS}" xmlns:lomimscc="${LOM_NS}" xmlns:lom="${LOMR_NS}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="${CC_NS} http://www.imsglobal.org/profile/cc/ccv1p1/ccv1p1_imscp_v1p2_v1p0.xsd ${LOM_NS} http://www.imsglobal.org/profile/cc/ccv1p1/LOM/ccv1p1_lommanifest_v1p0.xsd">
<metadata>
<schema>IMS Common Cartridge</schema>
<schemaversion>1.1.0</schemaversion>
<lomimscc:lom>
<lomimscc:general>
<lomimscc:title><lomimscc:string language="${lang}">${xml(project.pr_name)}</lomimscc:string></lomimscc:title>
<lomimscc:language>${lang}</lomimscc:language>
${project.description ? `<lomimscc:description><lomimscc:string language="${lang}">${xml(project.description)}</lomimscc:string></lomimscc:description>` : ""}
${keywords}
</lomimscc:general>
<lomimscc:lifeCycle><lomimscc:contribute><lomimscc:entity>${xml(author)}</lomimscc:entity><lomimscc:date><lomimscc:dateTime>${new Date().toISOString().slice(0, 10)}</lomimscc:dateTime></lomimscc:date></lomimscc:contribute></lomimscc:lifeCycle>
<lomimscc:rights><lomimscc:copyrightAndOtherRestrictions><lomimscc:value>yes</lomimscc:value></lomimscc:copyrightAndOtherRestrictions><lomimscc:description><lomimscc:string language="${lang}">Exporté depuis XCCM2</lomimscc:string></lomimscc:description></lomimscc:rights>
</lomimscc:lom>
</metadata>
<organizations>
<organization identifier="O_1" structure="rooted-hierarchy">
<item identifier="I_root">${org}</item>
</organization>
</organizations>
<resources>
${resources.join("\n")}
</resources>
</manifest>`;

    zip.add("imsmanifest.xml", manifest);

    return {
        buffer: zip.toBuffer(),
        fileName: `${project.pr_name.replace(/[^a-z0-9]/gi, "_")}.imscc`,
    };
}
