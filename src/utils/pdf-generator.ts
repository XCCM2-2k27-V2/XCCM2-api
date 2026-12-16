import puppeteer from "puppeteer-core";
import chromium from "@sparticuz/chromium";
import { PassThrough } from "stream";
import type { ProjectForExport } from "@/types/document.types";
import { getEmbeddedPoppinsCss } from "@/lib/local-fonts";
import { prepareHtmlForExport } from "./export-html";
import { DEFAULT_EXPORT_LAYOUT, MARGIN_CM, PAGE_CM, type ExportLayout } from "@/types/document.types";

/**
 * Génère le contenu HTML complet d'un projet, en s'inspirant du style de la page de prévisualisation.
 * @param project - Les données complètes du projet.
 * @returns Une chaîne de caractères contenant le HTML complet du document.
 */
export function generatePrintableHTML(project: ProjectForExport, layout: ExportLayout = DEFAULT_EXPORT_LAYOUT): string {
    const { pr_name, owner, parts, styles } = project;

    // Mise en page choisie : marges et hauteur de la page de couverture
    const marginCm = MARGIN_CM[layout.margins];
    const pageCm = PAGE_CM[layout.pageSize];
    const isLandscape = layout.orientation === "landscape";
    const coverHeightCm = Math.round(((isLandscape ? pageCm.width : pageCm.height) - 2 * marginCm) * 10) / 10;

    const getCssFromStyleConfig = (config: any) => {
        if (!config) return "";
        let css = "";
        if (config.fontFamily)
            css += `font-family: "${config.fontFamily}", sans-serif !important; `;
        if (config.fontSize) css += `font-size: ${config.fontSize}px !important; `;
        if (config.color) css += `color: ${config.color} !important; `;
        if (config.fontWeight) css += `font-weight: ${config.fontWeight} !important; `;
        if (config.fontStyle) css += `font-style: ${config.fontStyle} !important; `;
        return css;
    };

    const css = `
        <style>
            ${getEmbeddedPoppinsCss()}
            @import url('https://cdn.jsdelivr.net/npm/katex@0.16.8/dist/katex.min.css');

            @media print {
                @page {
                    margin: ${marginCm}cm;
                    size: ${layout.pageSize} ${layout.orientation};
                }
                body {
                    margin: 0;
                    -webkit-print-color-adjust: exact;
                }
            }
            
            * {
                margin: 0;
                padding: 0;
                box-sizing: border-box;
            }

            body {
                font-family: 'Poppins', ui-sans-serif, system-ui, sans-serif;
                background-color: #ffffff;
                color: #111827;
                line-height: 1.6;
                font-size: 11pt;
            }

            .page-break {
                page-break-before: always;
            }

            .cover-page {
                height: ${coverHeightCm}cm; /* hauteur de la page moins les marges */
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                text-align: center;
                border: 1px solid #f3f4f6;
                position: relative;
            }

            .cover-logo {
                width: 120px;
                height: 120px;
                background-color: rgba(153, 51, 76, 0.05);
                border-radius: 24px;
                display: flex;
                align-items: center;
                justify-content: center;
                margin-bottom: 2rem;
            }

            .cover-logo span {
                font-size: 64px;
                color: #99334C;
            }

            .cover-title {
                font-size: 42pt;
                font-weight: 800;
                color: #111827;
                margin-bottom: 1rem;
                line-height: 1.1;
                letter-spacing: -0.02em;
            }

            .cover-subtitle {
                font-size: 18pt;
                color: #4B5563;
                margin-bottom: 3rem;
                font-weight: 400;
            }

            .cover-meta {
                display: flex;
                gap: 2rem;
                margin-bottom: 4rem;
                color: #6B7280;
                font-size: 12pt;
            }

            .cover-footer {
                position: absolute;
                bottom: 2rem;
                width: 100%;
                border-top: 1px solid #f3f4f6;
                padding-top: 1.5rem;
                color: #9CA3AF;
                font-size: 10pt;
                text-transform: uppercase;
                letter-spacing: 0.1em;
            }

            .toc-title {
                font-size: 24pt;
                font-weight: 700;
                color: #99334C;
                margin-bottom: 2rem;
                border-bottom: 2px solid rgba(153, 51, 76, 0.1);
                padding-bottom: 1rem;
            }

            .toc-item {
                display: flex;
                justify-content: space-between;
                align-items: baseline;
                margin-bottom: 0.8rem;
            }

            .toc-item.part {
                font-weight: 700;
                font-size: 14pt;
                margin-top: 2rem;
                color: #111827;
            }

            .toc-item.chapter {
                margin-left: 1.5rem;
                font-size: 12pt;
                color: #4B5563;
            }

            .part-header {
                margin-bottom: 3rem;
                padding-bottom: 1.5rem;
                border-bottom: 3px solid rgba(153, 51, 76, 0.2);
            }

            .part-badge {
                display: inline-block;
                background-color: #99334C;
                color: white;
                padding: 4px 16px;
                border-radius: 9999px;
                font-size: 10pt;
                font-weight: 700;
                text-transform: uppercase;
                margin-bottom: 1rem;
            }

            .part-title {
                font-size: 32pt;
                font-weight: 800;
                color: #111827;
                ${getCssFromStyleConfig(styles?.part?.title)}
            }

            .part-intro {
                font-size: 14pt;
                color: #4B5563;
                font-style: italic;
                line-height: 1.7;
                margin-bottom: 3rem;
                border-left: 4px solid rgba(153, 51, 76, 0.2);
                padding-left: 1.5rem;
                ${getCssFromStyleConfig(styles?.part?.intro)}
            }

            .chapter-intro,
            .para-intro {
                font-size: 13pt;
                color: #4B5563;
                line-height: 1.7;
                margin-bottom: 1.5rem;
                border-left: 4px solid rgba(153, 51, 76, 0.15);
                padding-left: 1.25rem;
            }

            .chapter-title {
                font-size: 24pt;
                font-weight: 700;
                color: #111827;
                margin: 3rem 0 1.5rem 0;
                display: flex;
                align-items: center;
                gap: 0.5rem;
                ${getCssFromStyleConfig(styles?.chapter?.title)}
            }

            .chapter-number {
                color: rgba(153, 51, 76, 0.3);
                font-weight: 400;
            }

            .paragraph-title {
                font-size: 18pt;
                font-weight: 700;
                color: #1F2937;
                margin: 2rem 0 1rem 0;
            }

            .notion-header {
                font-size: 9pt;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.05em;
                color: #6B7280;
                margin-bottom: 0.8rem;
                border-bottom: 1px solid #f3f4f6;
                padding-bottom: 0.3rem;
                display: inline-block;
            }

            /* Prose-like styling for content */
            .prose-content {
                color: #374151;
                margin-bottom: 2.5rem;
            }

            .prose-content p {
                margin-bottom: 1.2rem;
            }

            .prose-content ul, .prose-content ol {
                margin-left: 1.5rem;
                margin-bottom: 1.2rem;
            }

            .prose-content li {
                margin-bottom: 0.5rem;
            }

            .prose-content blockquote {
                border-left: 4px solid rgba(153, 51, 76, 0.2);
                padding-left: 1.2rem;
                font-style: italic;
                color: #4B5563;
                margin: 1.5rem 0;
            }

            .prose-content strong {
                font-weight: 700;
                color: #111827;
            }

            .prose-content pre {
                background: #f9fafb;
                border: 1px solid #e5e7eb;
                border-radius: 8px;
                padding: 1rem;
                font-family: monospace;
                font-size: 9pt;
                overflow-x: auto;
                margin: 1.5rem 0;
            }

            .prose-content table {
                width: 100%;
                border-collapse: collapse;
                margin: 1.5rem 0;
            }

            .prose-content th, .prose-content td {
                border: 1px solid #e5e7eb;
                padding: 0.8rem;
                text-align: left;
            }

            .prose-content th {
                background: #f9fafb;
                font-weight: 600;
            }

            .prose-content img {
                max-width: 100%;
                height: auto;
                border-radius: 8px;
                margin: 1.5rem 0;
            }

            /* Pedagogical Blocks Styling */
            .note-block {
                background: #fdf2f4;
                border-left: 4px solid #99334C;
                padding: 1.5rem;
                margin: 1.5rem 0;
                border-radius: 0 8px 8px 0;
                page-break-inside: avoid;
            }
            .note-block--note {
                background: #fdf2f4;
                border-left-color: #99334C;
            }
            .note-block--definition {
                background: #eff6ff;
                border-left-color: #2563eb;
            }
            .note-block--exemple {
                background: #ecfdf5;
                border-left-color: #059669;
            }
            .note-block--attention {
                background: #fffbeb;
                border-left-color: #d97706;
            }
            .note-block--a-retenir {
                background: #f5f3ff;
                border-left-color: #7c3aed;
            }
            .note-block--definition .note-header { color: #1d4ed8; }
            .note-block--exemple .note-header { color: #047857; }
            .note-block--attention .note-header { color: #b45309; }
            .note-block--a-retenir .note-header { color: #6d28d9; }
            /* Variantes appliquées par attribut (contenus générés par l'IA) */
            .note-block[data-variant="definition"] {
                background: #eff6ff;
                border-left-color: #2563eb;
            }
            .note-block[data-variant="exemple"] {
                background: #ecfdf5;
                border-left-color: #059669;
            }
            .note-block[data-variant="attention"] {
                background: #fffbeb;
                border-left-color: #d97706;
            }
            .note-block[data-variant="a-retenir"] {
                background: #f5f3ff;
                border-left-color: #7c3aed;
            }
            .note-header {
                font-weight: bold;
                color: #99334C;
                font-size: 0.8rem;
                text-transform: uppercase;
                margin-bottom: 0.5rem;
                display: flex;
                align-items: center;
                gap: 0.35rem;
            }
            .note-block-header {
                font-weight: bold;
                color: #99334C;
                font-size: 0.8rem;
                text-transform: uppercase;
                margin-bottom: 0.5rem;
            }
            .note-content p:last-child {
                margin-bottom: 0;
            }
            .math-block {
                display: flex;
                justify-content: center;
                margin: 2rem 0;
                padding: 1rem;
                background: #f8fafc;
                border-radius: 8px;
            }
            .discovery-hint {
                border: 1px solid #e2e8f0;
                border-radius: 8px;
                margin: 1.5rem 0;
                overflow: hidden;
                page-break-inside: avoid;
            }
            .discovery-hint-header {
                background: #f8fafc;
                padding: 0.75rem 1rem;
                font-weight: bold;
                color: #475569;
                font-size: 0.9rem;
                border-bottom: 1px solid #e2e8f0;
            }
            .discovery-hint-content {
                padding: 1rem;
            }

            /* Médias et contenus externes (fac-similés statiques) */
            .media-export,
            .embed-export {
                display: flex;
                gap: 1rem;
                align-items: flex-start;
                border: 1px solid #e5e7eb;
                border-radius: 8px;
                padding: 1rem;
                margin: 1.5rem 0;
                background: #f9fafb;
                page-break-inside: avoid;
            }
            .media-export-icon,
            .embed-export-thumb--placeholder {
                width: 64px;
                height: 64px;
                flex: 0 0 64px;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 1.75rem;
                border-radius: 8px;
                background: #99334C;
                color: #fff;
            }
            .media-export-poster,
            .embed-export-thumb {
                width: 160px;
                max-height: 120px;
                object-fit: cover;
                border-radius: 8px;
                flex: 0 0 160px;
            }
            .media-export-kind,
            .embed-export-provider {
                font-size: 0.75rem;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.05em;
                color: #99334C;
                margin-bottom: 0.25rem;
            }
            .media-export-link,
            .embed-export-link {
                display: block;
                color: #1d4ed8;
                text-decoration: underline;
                word-break: break-all;
                margin-bottom: 0.25rem;
            }
            .media-export-caption,
            .embed-export-caption {
                font-size: 0.85rem;
                color: #6b7280;
                font-style: italic;
            }
            .prose-content figure {
                margin: 1.5rem 0;
                text-align: center;
            }
            .prose-content figcaption {
                font-size: 0.85rem;
                color: #6b7280;
                font-style: italic;
                margin-top: 0.4rem;
            }
            .prose-content figure img {
                margin: 0 auto 0.25rem auto;
            }

            /* Quiz / runner / diagramme */
            .quiz-block-export,
            .code-runner-export,
            .diagram-export {
                border: 1px solid #e5e7eb;
                border-radius: 8px;
                padding: 1rem;
                margin: 1.5rem 0;
                background: #f9fafb;
                page-break-inside: avoid;
            }
            .quiz-block-export .quiz-question {
                font-weight: 700;
                color: #111827;
                margin-bottom: 0.5rem;
            }
            .quiz-block-export ul {
                margin-left: 1.25rem;
            }
            .code-runner-export pre,
            .diagram-export pre {
                background: #111827;
                color: #f9fafb;
                border-radius: 6px;
                padding: 0.75rem;
                font-size: 9pt;
                overflow-x: auto;
            }
        </style>
        <script src="https://cdn.jsdelivr.net/npm/katex@0.16.8/dist/katex.min.js"></script>
        <script>
            document.addEventListener("DOMContentLoaded", function() {
                // Render MathBlocks
                const mathNodes = document.querySelectorAll('[data-type="math-block"], [data-type="math-inline"], .math-block, .math-inline');
                mathNodes.forEach(node => {
                    const tex = node.getAttribute('data-tex') || node.textContent || '';
                    const inline = node.getAttribute('data-type') === 'math-inline' || node.classList.contains('math-inline');
                    
                    try {
                        node.innerHTML = katex.renderToString(tex, {
                            throwOnError: false,
                            displayMode: !inline
                        });
                    } catch (e) {
                        console.error('KaTeX rendering error:', e);
                    }
                });
            });
        </script>
    `;

    let bodyContent = "";

    // 1. Page de garde (Cover Page)
    bodyContent += `
        <div class="cover-page">
            <div class="cover-logo" style="${project.cover_image ? 'width: 100%; height: auto; max-height: 400px; background: none; margin-top: -2rem; margin-bottom: 2rem;' : ''}">
                ${project.cover_image
            ? `<img src="${project.cover_image}" style="max-width: 100%; max-height: 400px; object-fit: contain; border-radius: 16px; box-shadow: 0 10px 15px -3px rgb(0 0 0 / 0.1);" />`
            : '<span>📖</span>'
        }
            </div>
            <h1 class="cover-title">${pr_name.toUpperCase()}</h1>
            <p class="cover-subtitle">Document de Composition de Cours</p>
            
            <div class="cover-meta">
                <div><strong>Auteur:</strong> ${owner.firstname} ${owner.lastname}</div>
                <div><strong>Date:</strong> ${new Date().toLocaleDateString("fr-FR")}</div>
            </div>

            <div class="cover-footer">
                XCCM 2 • Système de Gestion de Contenu de Cours
            </div>
        </div>
    `;

    // 2. Table des matières (TOC)
    if (parts.length > 0) {
        bodyContent += `
            <div class="page-break">
                <h2 class="toc-title">Table des matières</h2>
                <div class="toc-container">
                    ${parts
                .map(
                    (part, pIdx) => `
                        <div class="toc-item part">
                            <span>Partie ${pIdx + 1}: ${part.part_title}</span>
                        </div>
                        ${part.chapters
                            ?.map(
                                (chap) => `
                            <div class="toc-item chapter">
                                <span>${chap.chapter_title}</span>
                            </div>
                        `
                            )
                            .join("") || ""
                        }
                    `
                )
                .join("")}
                </div>
            </div>
        `;
    }

    // 3. Contenu principal (Main Content)
    parts.forEach((part, partIndex) => {
        // Chaque partie commence sur une nouvelle page
        bodyContent += `<div class="page-break">`;

        // Header de partie
        bodyContent += `
            <div class="part-header">
                <span class="part-badge">Partie ${part.part_number}</span>
                <h2 class="part-title">${part.part_title}</h2>
            </div>
        `;

        // Intro de partie
        if (part.part_intro) {
            bodyContent += `<div class="part-intro">${prepareHtmlForExport(part.part_intro)}</div>`;
        }

        // Chapitres
        part.chapters?.forEach((chapter) => {
            bodyContent += `
                <h3 class="chapter-title">
                    <span class="chapter-number">#</span>
                    ${chapter.chapter_title}
                </h3>
            `;

            if (chapter.chapter_intro) {
                bodyContent += `<div class="chapter-intro">${prepareHtmlForExport(chapter.chapter_intro)}</div>`;
            }

            // Paragraphes
            chapter.paragraphs?.forEach((para: any) => {
                bodyContent += `<h4 class="paragraph-title">${para.para_name}</h4>`;

                if (para.para_intro) {
                    bodyContent += `<div class="para-intro">${prepareHtmlForExport(para.para_intro)}</div>`;
                }

                // Notions
                para.notions?.forEach((notion: any) => {
                    if (notion.notion_name) {
                        bodyContent += `<h5 class="notion-header">${notion.notion_name}</h5>`;
                    }
                    bodyContent += `<div class="prose-content">${prepareHtmlForExport(notion.notion_content)}</div>`;
                });
            });
        });

        bodyContent += `</div>`;
    });

    return `<!DOCTYPE html><html><head><meta charset="UTF-8">${css}</head><body>${bodyContent}</body></html>`;
}

/** Emplacements habituels de Chrome / Chromium quand le Chromium du projet ne peut pas servir. */
const SYSTEM_BROWSERS: Record<string, string[]> = {
    darwin: [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ],
    win32: [
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    ],
    // Linux hors x64 (ARM) : pas de Chromium du projet, navigateur du système.
    linux: ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"],
};

/**
 * Choisit le navigateur qui fabrique le PDF (puppeteer-core n'en fournit aucun) :
 *  1. PUPPETEER_EXECUTABLE_PATH ou CHROME_PATH s'ils sont définis ;
 *  2. sous Linux x64 (Vercel, serveur, PC des développeurs) : le Chromium livré avec le
 *     projet (@sparticuz/chromium), sans rien installer ;
 *  3. sinon (macOS, Windows) : un Chrome, Chromium ou Edge installé à son emplacement habituel.
 * Avant, le Chromium du projet n'était utilisé qu'en production : en local, la
 * publication en PDF échouait faute de navigateur.
 */
export async function getBrowserLaunchOptions(): Promise<Record<string, unknown>> {
    const explicit = (process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH)?.trim();
    if (explicit) {
        return { headless: true, executablePath: explicit, args: ["--no-sandbox", "--disable-setuid-sandbox"] };
    }
    if (process.platform === "linux" && process.arch === "x64") {
        return {
            args: chromium.args,
            defaultViewport: chromium.defaultViewport,
            executablePath: await chromium.executablePath(),
            headless: true,
        };
    }
    const { existsSync } = await import("fs");
    const found = (SYSTEM_BROWSERS[process.platform] || []).find((p) => existsSync(p));
    if (!found) {
        throw new Error(
            "Could not find Chrome : installez Google Chrome ou indiquez son chemin dans PUPPETEER_EXECUTABLE_PATH."
        );
    }
    return { headless: true, executablePath: found, args: ["--no-sandbox", "--disable-setuid-sandbox"] };
}

/**
 * Génère un document PDF à partir d'un projet en utilisant Puppeteer.
 * @param project - Projet avec toute sa structure.
 * @returns Stream du PDF généré.
 */
export async function generatePDF(project: ProjectForExport, layout: ExportLayout = DEFAULT_EXPORT_LAYOUT): Promise<PassThrough> {
    const htmlContent = generatePrintableHTML(project, layout);
    const stream = new PassThrough();

    (async () => {
        let browser;
        try {
            console.log("🚀 Lancement de Puppeteer pour la génération PDF...");

            const launchOptions = await getBrowserLaunchOptions();
            browser = await puppeteer.launch(launchOptions);
            const page = await browser.newPage();

            await page.setContent(htmlContent, { waitUntil: 'networkidle0' });

            // Génère le PDF en se basant sur le rendu de la page
            const pdfBuffer = await page.pdf({
                format: layout.pageSize === 'Letter' ? 'Letter' : 'A4',
                landscape: layout.orientation === 'landscape',
                printBackground: true,
                margin: { top: '0', right: '0', bottom: '0', left: '0' },
                displayHeaderFooter: false,
            });

            console.log("✅ PDF généré avec succès.");
            stream.end(pdfBuffer);

        } catch (error: any) {
            console.error("❌ Erreur lors de la génération PDF:", error);

            let detailedError = error.message;
            if (/Could not find Chrome|executablePath|Failed to launch/i.test(error.message)) {
                detailedError =
                    "Navigateur introuvable pour fabriquer le PDF. Sous Linux, le Chromium du projet " +
                    "(@sparticuz/chromium) est utilisé ; ailleurs, installez Google Chrome ou indiquez son " +
                    "chemin dans PUPPETEER_EXECUTABLE_PATH. Détail : " + error.message;
            }

            stream.emit('error', new Error(`Erreur Génération PDF: ${detailedError}`));
        } finally {
            if (browser) {
                await browser.close();
            }
        }
    })();

    return stream;
}
