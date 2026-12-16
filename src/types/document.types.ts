/**
 * @fileoverview Types TypeScript pour la génération de documents
 * Définit les interfaces pour l'exportation et la publication
 */

/**
 * Format de document supporté
 */
export type DocumentFormat = "pdf" | "docx";

/**
 * Structure complète d'un projet pour la génération de document
 */
export interface ProjectForExport {
    pr_name: string;
    owner: {
        firstname: string;
        lastname: string;
        email: string;
    };
    created_at: Date;
    styles?: any;
    cover_image?: string | null;
    parts: PartForExport[];
}

/**
 * Structure d'une partie pour l'export
 */
export interface PartForExport {
    part_number: number;
    part_title: string;
    part_intro?: string | null;
    chapters: ChapterForExport[];
}

/**
 * Structure d'un chapitre pour l'export
 */
export interface ChapterForExport {
    chapter_number: number;
    chapter_title: string;
    chapter_intro?: string | null;
    paragraphs: ParagraphForExport[];
}

/**
 * Structure d'un paragraphe pour l'export
 */
export interface ParagraphForExport {
    para_number: number;
    para_name: string;
    para_intro?: string | null;
    notions: NotionForExport[];
}

/**
 * Structure d'une notion pour l'export
 */
export interface NotionForExport {
    notion_number: number;
    notion_name: string;
    notion_content: string; // Format Markdown
}

/**
 * Options de génération de document
 */
export interface DocumentGenerationOptions {
    format: DocumentFormat;
    includeTableOfContents?: boolean;
    includeMetadata?: boolean;
}

/**
 * Résultat de la publication d'un document
 */
export interface PublishResult {
    success: boolean;
    url: string;
    fileName: string;
    size: number;
    format: DocumentFormat;
}
/**
 * Type utilitaire pour le résultat Prisma de getProjectForExport
 */
export type PrismaProjectWithRelations = {
    pr_id: string;
    pr_name: string;
    owner_id: string;
    created_at: Date;
    updated_at: Date;
    styles: any;
    owner: {
        firstname: string;
        lastname: string;
        email: string;
    };
    parts: Array<{
        part_id: string;
        part_number: number;
        part_title: string;
        part_intro: string | null;
        parent_pr: string;
        chapters: Array<{
            chapter_id: string;
            chapter_number: number;
            chapter_title: string;
            chapter_intro: string | null;
            parent_part: string;
            paragraphs: Array<{
                para_id: string;
                para_number: number;
                para_name: string;
                para_intro: string | null;
                parent_chapter: string;
                notions: Array<{
                    notion_id: string;
                    notion_number: number;
                    notion_name: string;
                    notion_content: string;
                    parent_para: string;
                }>;
            }>;
        }>;
    }>;
};

/** Options de mise en page des documents exportés (PDF et DOCX) */
export type PageSize = "A4" | "Letter";
export type PageOrientation = "portrait" | "landscape";
export type PageMargins = "narrow" | "normal" | "wide";

export interface ExportLayout {
    pageSize: PageSize;
    orientation: PageOrientation;
    margins: PageMargins;
}

export const DEFAULT_EXPORT_LAYOUT: ExportLayout = {
    pageSize: "A4",
    orientation: "portrait",
    margins: "normal",
};

/** Marges en centimètres */
export const MARGIN_CM: Record<PageMargins, number> = { narrow: 1, normal: 2, wide: 3 };

/** Dimensions de page en centimètres (portrait) */
export const PAGE_CM: Record<PageSize, { width: number; height: number }> = {
    A4: { width: 21, height: 29.7 },
    Letter: { width: 21.59, height: 27.94 },
};
