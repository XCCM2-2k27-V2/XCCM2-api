/**
 * @fileoverview Générateur de documents DOCX
 * Utilise docx pour créer des fichiers Word avec styles
 */

import {
    Document,
    Packer,
    Paragraph,
    TextRun,
    HeadingLevel,
    AlignmentType,
    TableOfContents,
    PageBreak,
    ImageRun,
    ExternalHyperlink,
    PageOrientation,
} from "docx";
import type { ProjectForExport } from "@/types/document.types";
import { imageTypeFrom, htmlToDocxBlocks } from "./html-to-docx";
import { DEFAULT_EXPORT_LAYOUT, MARGIN_CM, type ExportLayout } from "@/types/document.types";

// Dimensions des pages en twips (1 cm = 567 twips), en portrait
const PAGE_TWIPS = {
    A4: { width: 11906, height: 16838 },
    Letter: { width: 12240, height: 15840 },
} as const;

/**
 * Convertit une introduction (HTML riche ou texte brut) en blocs DOCX.
 */
async function introBlocks(value: string | null | undefined): Promise<any[]> {
    if (!value) return [];
    if (/<[a-z][\s\S]*>/i.test(value)) {
        return htmlToDocxBlocks(value);
    }
    return [
        new Paragraph({
            children: [new TextRun({ text: value, italics: true })],
            spacing: { after: 300 },
            alignment: AlignmentType.JUSTIFIED,
        }),
    ];
}

/**
 * Génère un document DOCX à partir d'un projet
 * @param project - Projet avec toute sa structure
 * @returns Buffer du document DOCX
 */
export async function generateDOCX(project: ProjectForExport, layout: ExportLayout = DEFAULT_EXPORT_LAYOUT): Promise<Buffer> {
    const coverPage: Paragraph[] = [];

    // Ajout de l'image de couverture si présente
    if (project.cover_image) {
        try {
            const response = await fetch(project.cover_image);
            if (response.ok) {
                const imageBuffer = Buffer.from(await response.arrayBuffer());
                const type = imageTypeFrom(response.headers.get('content-type') || '', project.cover_image);

                coverPage.push(
                    new Paragraph({
                        children: [
                            new ImageRun({
                                data: imageBuffer,
                                type: type || 'png',
                                transformation: {
                                    width: 400,
                                    height: 300,
                                },
                            } as any),
                        ],
                        alignment: AlignmentType.CENTER,
                        spacing: { before: 400, after: 400 },
                    })
                );
            }
        } catch (error) {
            console.error("❌ Erreur lors du téléchargement de l'image de couverture pour DOCX:", error);
        }
    }

    coverPage.push(
        new Paragraph({
            text: project.pr_name,
            heading: HeadingLevel.TITLE,
            alignment: AlignmentType.CENTER,
            spacing: { after: 400 },
        }),
        new Paragraph({
            text: `Auteur: ${project.owner.firstname} ${project.owner.lastname}`,
            alignment: AlignmentType.CENTER,
            spacing: { after: 200 },
        }),
        new Paragraph({
            text: `Email: ${project.owner.email}`,
            alignment: AlignmentType.CENTER,
            spacing: { after: 200 },
        }),
        new Paragraph({
            text: `Date: ${new Date(project.created_at).toLocaleDateString("fr-FR")}`,
            alignment: AlignmentType.CENTER,
            spacing: { after: 400 },
        })
    );

    // ===== TABLE DES MATIÈRES =====
    const tableOfContents = new TableOfContents("Sommaire", {
        hyperlink: true,
        headingStyleRange: "1-2",
    });

    // ===== CONTENU =====
    const content: any[] = [];

    for (let partIndex = 0; partIndex < project.parts.length; partIndex += 1) {
        const part = project.parts[partIndex];
        // SAUT DE PAGE AVANT CHAQUE PARTIE (sauf la première)
        if (partIndex > 0) {
            content.push(
                new Paragraph({
                    children: [new PageBreak()],
                })
            );
        }

        // Titre de la partie (souligné)
        content.push(
            new Paragraph({
                children: [
                    new TextRun({
                        text: `Partie ${part.part_number}: ${part.part_title}`,
                        underline: {}, // Le soulignement se met ici
                    }),
                ],
                heading: HeadingLevel.HEADING_1,
                spacing: { before: 400, after: 200 },
            })
        );

        // Introduction de la partie
        content.push(...(await introBlocks(part.part_intro)));

        // Chapitres
        for (let chapterIndex = 0; chapterIndex < part.chapters.length; chapterIndex += 1) {
            const chapter = part.chapters[chapterIndex];
            // SAUT DE PAGE AVANT CHAQUE CHAPITRE (sauf le premier de la partie)
            if (chapterIndex > 0) {
                content.push(
                    new Paragraph({
                        children: [new PageBreak()],
                    })
                );
            }

            // Titre du chapitre (Format: "Chapitre X: Titre", souligné)
            content.push(
                new Paragraph({
                    children: [
                        new TextRun({
                            text: `Chapitre ${chapter.chapter_number}: ${chapter.chapter_title}`,
                            underline: {}, // Le soulignement se met ici
                        }),
                    ],
                    heading: HeadingLevel.HEADING_2,
                    spacing: { before: 300, after: 150 },
                })
            );

            // Introduction du chapitre
            content.push(...(await introBlocks(chapter.chapter_intro)));

            // Paragraphes
            for (const paragraph of chapter.paragraphs) {
                // Titre du paragraphe
                content.push(
                    new Paragraph({
                        children: [
                            new TextRun({
                                text: paragraph.para_name,
                                bold: true,
                                size: 28, // 14pt
                            }),
                        ],
                        spacing: { before: 200, after: 100 },
                    })
                );

                // Introduction du paragraphe
                content.push(...(await introBlocks(paragraph.para_intro)));

                // Notions
                for (const notion of paragraph.notions) {
                    // Nom de la notion (si présent)
                    if (notion.notion_name) {
                        content.push(
                            new Paragraph({
                                children: [
                                    new TextRun({
                                        text: notion.notion_name,
                                        bold: true,
                                        italics: true,
                                        color: "666666",
                                        size: 24, // 12pt
                                    }),
                                ],
                                spacing: { before: 100, after: 50 },
                            })
                        );
                    }

                    // Contenu de la notion (HTML riche → blocs DOCX)
                    content.push(...(await htmlToDocxBlocks(notion.notion_content || '')));
                }
            }
        }
    }

    // ===== CRÉATION DU DOCUMENT =====
    const doc = new Document({
        sections: [
            {
                properties: {
                    page: {
                        size: {
                            width: PAGE_TWIPS[layout.pageSize].width,
                            height: PAGE_TWIPS[layout.pageSize].height,
                            orientation: layout.orientation === "landscape" ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
                        },
                        margin: {
                            top: Math.round(MARGIN_CM[layout.margins] * 567),
                            right: Math.round(MARGIN_CM[layout.margins] * 567),
                            bottom: Math.round(MARGIN_CM[layout.margins] * 567),
                            left: Math.round(MARGIN_CM[layout.margins] * 567),
                        },
                    },
                },
                children: [...coverPage, tableOfContents, ...content],
            },
        ],
    });

    // Générer le buffer
    const buffer = await Packer.toBuffer(doc);
    return buffer;
}
