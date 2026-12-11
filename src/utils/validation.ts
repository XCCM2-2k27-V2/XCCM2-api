/**
 * @fileoverview Schémas de validation avec Zod
 * Définit les règles de validation pour toutes les entrées utilisateur
 */

import { z } from "zod";

/**
 * Schéma de validation pour l'inscription d'un utilisateur
 */
export const registerSchema = z.object({
    email: z
        .string()
        .min(1, "L'email est requis")
        .email("Format d'email invalide")
        .toLowerCase()
        .trim(),

    password: z
        .string()
        .min(8, "Le mot de passe doit contenir au moins 8 caractères")
        .regex(
            /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/,
            "Le mot de passe doit contenir au moins une majuscule, une minuscule et un chiffre"
        ),

    lastname: z
        .string()
        .min(2, "Le nom doit contenir au moins 2 caractères")
        .trim(),

    firstname: z
        .string()
        .min(2, "Le prénom doit contenir au moins 2 caractères")
        .trim(),

    org: z.string().trim().optional(),

    occupation: z.string().trim().optional(),
});

/**
 * Schéma de validation pour la connexion d'un utilisateur
 */
export const loginSchema = z.object({
    email: z
        .string()
        .min(1, "L'email est requis")
        .email("Format d'email invalide")
        .toLowerCase()
        .trim(),

    password: z
        .string()
        .min(6, "Le mot de passe doit avoir au moins 6 caractères"),
});

/**
 * Type inféré du schéma d'inscription
 */
export type RegisterInput = z.infer<typeof registerSchema>;

/**
 * Type inféré du schéma de connexion
 */
export type LoginInput = z.infer<typeof loginSchema>;

/**
 * Nom de projet : lettres de toutes les langues, chiffres, espaces et ponctuation
 * courante, y compris typographique (’ « » – …) que les claviers et le copier-coller insèrent.
 */
const projectNameSchema = z
    .string()
    .trim()
    .min(3, "Le nom du projet doit contenir au moins 3 caractères")
    .max(100, "Le nom du projet ne peut pas dépasser 100 caractères")
    .regex(
        /^[\p{L}\p{M}\p{N}\s.\-_()!?:;,'"/&#@[\]+°’‘“”«»–—…]+$/u,
        "Le nom du projet contient un caractère non autorisé (évitez par exemple % * < > { } | \\ et les émojis)"
    );

/**
 * Schéma de validation pour la création d'un projet
 */
export const createProjectSchema = z.object({
    pr_name: projectNameSchema,
    overwrite: z.boolean().optional(),
});

/**
 * Schéma de validation pour la modification d'un projet
 */
export const updateProjectSchema = z.object({
    pr_name: projectNameSchema.optional(),

    description: z.string().trim().optional(),
    category: z.string().trim().optional(),
    level: z.string().trim().optional(),
    tags: z.string().trim().optional(),
    author: z.string().trim().optional(),
    language: z.string().trim().optional(),
    is_published: z.boolean().optional(),
    styles: z.any().optional(),
}).refine(
    (data) => Object.keys(data).length > 0,
    {
        message: "Au moins un champ doit être fourni pour la modification",
    }
);

/**
 * Schéma de validation pour la création d'un commentaire
 */
export const createCommentSchema = z.object({
    content: z.string().min(1, "Le commentaire ne peut pas être vide").trim(),
});

/**
 * Type inféré du schéma de création de projet
 */
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

/**
 * Type inféré du schéma de modification de projet
 */
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

// ==========================================
// SCHÉMAS DE VALIDATION POUR LES GRANULES
// ==========================================

/**
 * Schéma de validation pour la création d'une Partie (Part)
 */
export const createPartSchema = z.object({
    part_title: z
        .string()
        .min(3, "Le titre doit contenir au moins 3 caractères")
        .max(200, "Le titre ne peut pas dépasser 200 caractères")
        .trim(),

    part_intro: z
        .string()//.max(1000, "L'introduction ne peut pas dépasser 1000 caractères")
        .trim()
        .optional(),

    part_number: z
        .number()
        .int("Le numéro doit être un entier")
        .positive("Le numéro doit être positif"),
});

/**
 * Schéma de validation pour la modification d'une Partie
 */
export const updatePartSchema = z.object({
    part_title: z
        .string()
        .min(3, "Le titre doit contenir au moins 3 caractères")
        .max(200, "Le titre ne peut pas dépasser 200 caractères")
        .trim()
        .optional(),

    part_intro: z
        .string()//.max(1000, "L'introduction ne peut pas dépasser 1000 caractères")
        .trim()
        .optional(),

    part_number: z
        .number()
        .int("Le numéro doit être un entier")
        .positive("Le numéro doit être positif")
        .optional(),
}).refine(
    (data) => data.part_title || data.part_intro !== undefined || data.part_number,
    {
        message: "Au moins un champ doit être fourni pour la modification",
    }
);

/**
 * Schéma de validation pour la création d'un Chapitre (Chapter)
 */
export const createChapterSchema = z.object({
    chapter_title: z
        .string()
        .min(3, "Le titre doit contenir au moins 3 caractères")
        .max(200, "Le titre ne peut pas dépasser 200 caractères")
        .trim(),

    chapter_intro: z
        .string()
        .trim()
        .optional(),

    chapter_number: z
        .number()
        .int("Le numéro doit être un entier")
        .positive("Le numéro doit être positif"),
});

/**
 * Schéma de validation pour la modification d'un Chapitre
 */
export const updateChapterSchema = z.object({
    chapter_title: z
        .string()
        .min(3, "Le titre doit contenir au moins 3 caractères")
        .max(200, "Le titre ne peut pas dépasser 200 caractères")
        .trim()
        .optional(),

    chapter_intro: z
        .string()
        .trim()
        .optional(),

    chapter_number: z
        .number()
        .int("Le numéro doit être un entier")
        .positive("Le numéro doit être positif")
        .optional(),
}).refine(
    (data) => data.chapter_title !== undefined || data.chapter_intro !== undefined || data.chapter_number !== undefined,
    {
        message: "Au moins un champ doit être fourni pour la modification",
    }
);

/**
 * Schéma de validation pour la création d'un Paragraphe (Paragraph)
 */
export const createParagraphSchema = z.object({
    para_name: z
        .string()
        .min(3, "Le nom doit contenir au moins 3 caractères")
        .max(200, "Le nom ne peut pas dépasser 200 caractères")
        .trim(),

    para_intro: z
        .string()
        .trim()
        .optional(),

    para_number: z
        .number()
        .int("Le numéro doit être un entier")
        .positive("Le numéro doit être positif"),
});

/**
 * Schéma de validation pour la modification d'un Paragraphe
 */
export const updateParagraphSchema = z.object({
    para_name: z
        .string()
        .min(3, "Le nom doit contenir au moins 3 caractères")
        .max(200, "Le nom ne peut pas dépasser 200 caractères")
        .trim()
        .optional(),

    para_intro: z
        .string()
        .trim()
        .optional(),

    para_number: z
        .number()
        .int("Le numéro doit être un entier")
        .positive("Le numéro doit être positif")
        .optional(),
}).refine(
    (data) => data.para_name !== undefined || data.para_intro !== undefined || data.para_number !== undefined,
    {
        message: "Au moins un champ doit être fourni pour la modification",
    }
);

/**
 * Schéma de validation pour la création d'une Notion
 */
export const createNotionSchema = z.object({
    notion_name: z
        .string()
        .min(3, "Le nom doit contenir au moins 3 caractères")
        .max(200, "Le nom ne peut pas dépasser 200 caractères")
        .trim(),

    notion_number: z
        .number()
        .int("Le numéro doit être un entier")
        .positive("Le numéro doit être positif"),

    notion_content: z
        .string()
        .trim(),
});

/**
 * Schéma de validation pour la modification d'une Notion
 */
export const updateNotionSchema = z.object({
    notion_name: z
        .string()
        .min(3, "Le nom doit contenir au moins 3 caractères")
        .max(200, "Le nom ne peut pas dépasser 200 caractères")
        .trim()
        .optional(),

    notion_number: z
        .number()
        .int("Le numéro doit être un entier")
        .positive("Le numéro doit être positif")
        .optional(),

    notion_content: z
        .string()
        .trim()
        .optional(),
}).refine(
    (data) => data.notion_name || data.notion_number || data.notion_content,
    {
        message: "Au moins un champ doit être fourni pour la modification",
    }
);

/**
 * Types inférés des schémas
 */
export type CreatePartInput = z.infer<typeof createPartSchema>;
export type UpdatePartInput = z.infer<typeof updatePartSchema>;
export type CreateChapterInput = z.infer<typeof createChapterSchema>;
export type UpdateChapterInput = z.infer<typeof updateChapterSchema>;
export type CreateParagraphInput = z.infer<typeof createParagraphSchema>;
export type UpdateParagraphInput = z.infer<typeof updateParagraphSchema>;
export type CreateNotionInput = z.infer<typeof createNotionSchema>;
export type UpdateNotionInput = z.infer<typeof updateNotionSchema>;

// ==========================================
// SCHÉMAS DE VALIDATION POUR NEWSLETTER & CONTACT
// ==========================================

/**
 * Schéma de validation pour l'abonnement à la newsletter
 */
export const newsletterSubscribeSchema = z.object({
    email: z
        .string()
        .min(1, "L'email est requis")
        .email("Format d'email invalide")
        .toLowerCase()
        .trim(),
});

/**
 * Schéma de validation pour le formulaire de contact
 */
export const contactSchema = z.object({
    email: z
        .string()
        .min(1, "L'email est requis")
        .email("Format d'email invalide")
        .toLowerCase()
        .trim(),

    name: z
        .string()
        .min(2, "Le nom doit contenir au moins 2 caractères")
        .trim(),

    subject: z
        .string()
        .min(5, "Le sujet doit contenir au moins 5 caractères")
        .max(200, "Le sujet ne peut pas dépasser 200 caractères")
        .trim(),

    message: z
        .string()
        .min(10, "Le message doit contenir au moins 10 caractères")
        .max(5000, "Le message ne peut pas dépasser 5000 caractères")
        .trim(),
});

/**
 * Types inférés pour newsletter et contact
 */
export type NewsletterSubscribeInput = z.infer<typeof newsletterSubscribeSchema>;
export type ContactInput = z.infer<typeof contactSchema>;

// ==========================================
// SCHÉMAS DE VALIDATION POUR INVITATIONS
// ==========================================
export const sendInvitationSchema = z.object({
    guestEmail: z
        .string()
        .min(1, "L'email est requis")
        .email("Format d'email invalide")
        .toLowerCase()
        .trim(),
});

export type SendInvitationInput = z.infer<typeof sendInvitationSchema>;

// ==========================================
// SCHÉMAS DE VALIDATION POUR LMS (CLASSES & EXERCICES)
// ==========================================

export const createClassroomSchema = z.object({
    name: z.string().min(3, "Le nom doit contenir au moins 3 caractères").max(100).trim(),
    description: z.string().max(500).trim().optional(),
});

export const updateClassroomSchema = z.object({
    name: z.string().min(3).max(100).trim().optional(),
    description: z.string().max(500).trim().optional(),
    /** Seuil de réussite de la classe en % (null = revenir au défaut de 50 %). */
    pass_threshold: z.number().int("Le seuil doit être un nombre entier").min(1, "Le seuil doit être d'au moins 1 %").max(100, "Le seuil ne peut pas dépasser 100 %").nullable().optional(),
}).refine(data => data.name !== undefined || data.description !== undefined || data.pass_threshold !== undefined, {
    message: "Au moins un champ doit être fourni pour la modification",
});

export const enrollClassroomSchema = z.object({
    join_code: z.string().trim().min(3, "Le code est trop court").max(12, "Le code est trop long"),
});

/**
 * Réglages d'un exercice : barème (points) et seuil de réussite propre (%), les autres clés
 * (isBlocking, maxAttempts…) restant libres.
 */
export const exerciseSettingsSchema = z.object({
    points: z.number().positive("Le barème doit être positif").max(1000, "Le barème ne peut pas dépasser 1000 points").optional(),
    passThreshold: z.number().int("Le seuil doit être un nombre entier").min(1, "Le seuil doit être d'au moins 1 %").max(100, "Le seuil ne peut pas dépasser 100 %").nullable().optional(),
}).passthrough();

export const createExerciseSchema = z.object({
    type: z.enum(["QCU", "QCM", "QRO", "QROA", "CODE", "FILL_BLANKS"]),
    title: z.string().min(3).max(200).trim(),
    description: z.string().trim().optional(),
    parameters: z.any(), // Flexible depends on type
    settings: exerciseSettingsSchema.optional(),
    // Target constraints
    project_id: z.string().optional(),
    part_id: z.string().optional(),
    chapter_id: z.string().optional(),
    para_id: z.string().optional(),
    notion_id: z.string().optional(),
}).refine(data => 
    !!data.project_id || !!data.part_id || !!data.chapter_id || !!data.para_id || !!data.notion_id, {
    message: "L'exercice doit être rattaché à au moins un granule (projet, partie, chapitre, paragraphe ou notion)",
});

export type CreateClassroomInput = z.infer<typeof createClassroomSchema>;
export type UpdateClassroomInput = z.infer<typeof updateClassroomSchema>;
export type EnrollClassroomInput = z.infer<typeof enrollClassroomSchema>;
export type CreateExerciseInput = z.infer<typeof createExerciseSchema>;

// ============================================================================
// PRÉFÉRENCES DE L'UTILISATEUR (champ User.settings)
// ============================================================================

/**
 * Langues prises en charge, identiques aux fichiers messages/*.json du front.
 * Référence unique côté serveur : elle servira aussi pour rendre messages d'erreur,
 * courriels et notifications dans la langue de l'utilisateur.
 */
export const SUPPORTED_LANGUAGES = ["fr", "en"] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

/**
 * Préférences de l'utilisateur.
 * Seules les clés dont la valeur doit être contrôlée sont décrites ici ;
 * les autres (theme, notifications, onboarding_state…) restent libres (passthrough).
 */
export const userSettingsSchema = z.object({
    language: z
        .enum(SUPPORTED_LANGUAGES, "Langue non prise en charge (valeurs possibles : fr, en)")
        .optional(),
}).passthrough();

// ============================================================================
// INTÉGRATION XCSM (MODULE 10 / P9)
// ============================================================================

/**
 * Identifiants externes possibles envoyés par XCSM sur un élément de structure
 */
export const xcsmExternalIdentifiersSchema = z.object({
    xcsm_id: z.string().trim().min(1).optional(),
    externalId: z.string().trim().min(1).optional(),
    external_id: z.string().trim().min(1).optional(),
    source: z.string().trim().min(1).optional(),
}).passthrough();

export const xcsmNotionSchema = z.object({
    notion_name: z.string().trim().min(1, "Le nom de la notion est requis").max(200),
    notion_number: z.number().int().positive().optional(),
    notion_content: z.string().trim().optional(),
    xcsm_id: z.string().trim().min(1).optional(),
    externalId: z.string().trim().min(1).optional(),
    external_id: z.string().trim().min(1).optional(),
}).passthrough();

export const xcsmParagraphSchema = z.object({
    para_name: z.string().trim().min(1, "Le nom du paragraphe est requis").max(200),
    para_intro: z.string().trim().optional(),
    para_number: z.number().int().positive().optional(),
    xcsm_id: z.string().trim().min(1).optional(),
    externalId: z.string().trim().min(1).optional(),
    external_id: z.string().trim().min(1).optional(),
    notions: z.array(xcsmNotionSchema).optional(),
}).passthrough();

export const xcsmChapterSchema = z.object({
    chapter_title: z.string().trim().min(1, "Le titre du chapitre est requis").max(200),
    chapter_intro: z.string().trim().optional(),
    chapter_number: z.number().int().positive().optional(),
    xcsm_id: z.string().trim().min(1).optional(),
    externalId: z.string().trim().min(1).optional(),
    external_id: z.string().trim().min(1).optional(),
    paragraphs: z.array(xcsmParagraphSchema).optional(),
}).passthrough();

export const xcsmPartSchema = z.object({
    part_title: z.string().trim().min(1, "Le titre de la partie est requis").max(200),
    part_intro: z.string().trim().optional(),
    part_number: z.number().int().positive().optional(),
    xcsm_id: z.string().trim().min(1).optional(),
    externalId: z.string().trim().min(1).optional(),
    external_id: z.string().trim().min(1).optional(),
    chapters: z.array(xcsmChapterSchema).optional(),
}).passthrough();

/**
 * Payload d'importation / création en masse depuis XCSM
 */
export const xcsmBulkImportSchema = z.object({
    source: z.string().trim().min(1).optional(),
    xcsm_id: z.string().trim().min(1).optional(),
    externalId: z.string().trim().min(1).optional(),
    external_id: z.string().trim().min(1).optional(),
    overwrite: z.boolean().optional(),
    parts: z.array(xcsmPartSchema).min(1, "Au moins une partie est requise pour l'import XCSM"),
}).passthrough();

export type XcsmBulkImportInput = z.infer<typeof xcsmBulkImportSchema>;