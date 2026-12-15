import swaggerJSDoc from "swagger-jsdoc";
import path from "path";

/**
 * Options de configuration Swagger/OpenAPI
 */
const swaggerOptions: swaggerJSDoc.Options = {
    definition: {
        openapi: "3.0.0",
        info: {
            title: "XCCM API Documentation",
            version: "1.0.0",
            description: `
        API REST pour la plateforme XCCM (Cross-Cultural Content Management).
        
        ## Authentification
        La plupart des endpoints nécessitent un token JWT.
        Ajoutez le header: \`Authorization: Bearer <votre_token>\`
        
        ## Fonctionnalités principales
        - Gestion des utilisateurs et authentification
        - Gestion des projets collaboratifs
        - Gestion des documents et contenus
        - Système de likes et d'invitations
      `,
            contact: {
                name: "Support XCCM",
                email: "support@xccm.com",
            },
            license: {
                name: "MIT",
                url: "https://opensource.org/licenses/MIT",
            },
        },
        servers: [
            {
                url: "http://localhost:3001",
                description: "Serveur local",
            },
            {
                url: "https://xccm-2-api.vercel.app",
                description: "Serveur Vercel (Staging)",
            },
            {
                url: "https://api.xccm.com",
                description: "Serveur de production",
            },
        ],
        // AJOUT DES TAGS
        tags: [
            {
                name: "Authentication",
                description: "Endpoints d'authentification et gestion de session",
            },
            {
                name: "Projects",
                description: "Gestion des projets collaboratifs",
            },
            {
                name: "Health",
                description: "Endpoints de santé de l'API",
            },
            {
                name: "Parts",
                description: "Gestion des parties (granules de niveau 1)",
            },
            {
                name: "Chapters",
                description: "Gestion des chapitres (granules de niveau 2)",
            },
            {
                name: "Paragraphs",
                description: "Gestion des paragraphes (granules de niveau 3)",
            },
            {
                name: "Notions",
                description: "Gestion des notions (granules de niveau 4)",
            },
            // TAG POUR LES DOCUMENTS
            {
                name: "Documents",
                description: "Gestion des documents PDF (téléchargement, génération)",
            },
            {
                name: "Invitations",
                description: "Gestion des invitations de collaboration",
            },
            {
                name: "Marketplace",
                description: "Marché global de contenus et granules",
            },
            {
                name: "Classrooms",
                description: "Gestion des classes et des cours (LMS)",
            },
            {
                name: "Vault",
                description: "Coffre-fort personnel de l'utilisateur",
            },
            {
                name: "Exercises",
                description: "Système d'exercices et soumissions",
            },
            {
                name: "AI",
                description: "Fonctionnalités basées sur l'intelligence artificielle",
            },
            {
                name: "Community",
                description: "Fonctionnalités sociales et flux communautaire",
            },
            {
                name: "Users",
                description: "Profils publics et gestion des utilisateurs (admin)",
            },
            {
                name: "User",
                description: "Gestion du compte personnel (paramètres, mot de passe, statistiques)",
            },
            {
                name: "Upload",
                description: "Upload de fichiers vers Cloudinary",
            },
            {
                name: "Notifications",
                description: "Système de notifications in-app",
            },
            {
                name: "Realtime",
                description: "Authentification temps réel (Ably)",
            },
        ],
        // CONFIGURATION D'AUTHENTIFICATION GLOBALE
        security: [
            {
                bearerAuth: [], // Applique l'authentification à tous les endpoints par défaut
            },
        ],
        components: {
            securitySchemes: {
                bearerAuth: {
                    type: "http",
                    scheme: "bearer",
                    bearerFormat: "JWT",
                    description: "Entrez votre token JWT",
                },
            },
            schemas: {
                User: {
                    type: "object",
                    properties: {
                        user_id: {
                            type: "string",
                            description: "ID unique de l'utilisateur (MongoDB ObjectId)",
                        },
                        email: {
                            type: "string",
                            format: "email",
                            description: "Adresse email de l'utilisateur",
                        },
                        lastname: {
                            type: "string",
                            description: "Nom de famille",
                        },
                        firstname: {
                            type: "string",
                            description: "Prénom",
                        },
                        org: {
                            type: "string",
                            nullable: true,
                            description: "Organisation de l'utilisateur",
                        },
                        occupation: {
                            type: "string",
                            nullable: true,
                            description: "Métier/Occupation",
                        },
                    },
                },
                ApiSuccess: {
                    type: "object",
                    properties: {
                        success: {
                            type: "boolean",
                            example: true,
                        },
                        message: {
                            type: "string",
                            example: "Opération réussie",
                        },
                        data: {
                            type: "object",
                            description: "Données retournées",
                        },
                    },
                },
                ApiError: {
                    type: "object",
                    properties: {
                        success: {
                            type: "boolean",
                            example: false,
                        },
                        message: {
                            type: "string",
                            example: "Une erreur s'est produite",
                        },
                        error: {
                            type: "string",
                            description: "Détails de l'erreur",
                        },
                        errors: {
                            type: "object",
                            description: "Erreurs de validation par champ",
                            additionalProperties: {
                                type: "array",
                                items: {
                                    type: "string",
                                },
                            },
                        },
                    },
                },
                Project: {
                    type: "object",
                    properties: {
                        pr_id: {
                            type: "string",
                            description: "ID unique du projet (MongoDB ObjectId)",
                        },
                        pr_name: {
                            type: "string",
                            description: "Nom du projet",
                            example: "Mon Super Projet",
                        },
                        owner_id: {
                            type: "string",
                            description: "ID du propriétaire du projet",
                        },
                        created_at: {
                            type: "string",
                            format: "date-time",
                            description: "Date de création du projet",
                        },
                        updated_at: {
                            type: "string",
                            format: "date-time",
                            description: "Date de dernière modification",
                        },
                    },
                },
                ProjectWithOwner: {
                    type: "object",
                    properties: {
                        pr_id: {
                            type: "string",
                            description: "ID unique du projet",
                        },
                        pr_name: {
                            type: "string",
                            description: "Nom du projet",
                        },
                        owner_id: {
                            type: "string",
                            description: "ID du propriétaire",
                        },
                        created_at: {
                            type: "string",
                            format: "date-time",
                        },
                        updated_at: {
                            type: "string",
                            format: "date-time",
                        },
                        owner: {
                            type: "object",
                            properties: {
                                user_id: { type: "string" },
                                email: { type: "string" },
                                firstname: { type: "string" },
                                lastname: { type: "string" },
                            },
                        },
                    },
                },
                Part: {
                    type: "object",
                    properties: {
                        part_id: {
                            type: "string",
                            description: "ID unique de la partie",
                        },
                        part_title: {
                            type: "string",
                            description: "Titre de la partie",
                            example: "Introduction",
                        },
                        part_intro: {
                            type: "string",
                            nullable: true,
                            description: "Introduction de la partie (optionnel)",
                        },
                        part_number: {
                            type: "integer",
                            description: "Numéro de la partie",
                            example: 1,
                        },
                        parent_pr: {
                            type: "string",
                            description: "ID du projet parent",
                        },
                    },
                },
                Chapter: {
                    type: "object",
                    properties: {
                        chapter_id: {
                            type: "string",
                            description: "ID unique du chapitre",
                        },
                        chapter_title: {
                            type: "string",
                            description: "Titre du chapitre",
                            example: "Contexte historique",
                        },
                        chapter_number: {
                            type: "integer",
                            description: "Numéro du chapitre",
                            example: 1,
                        },
                        parent_part: {
                            type: "string",
                            description: "ID de la partie parente",
                        },
                    },
                },
                Paragraph: {
                    type: "object",
                    properties: {
                        para_id: {
                            type: "string",
                            description: "ID unique du paragraphe",
                        },
                        para_name: {
                            type: "string",
                            description: "Nom du paragraphe",
                            example: "Définitions",
                        },
                        para_number: {
                            type: "integer",
                            description: "Numéro du paragraphe",
                            example: 1,
                        },
                        parent_chapter: {
                            type: "string",
                            description: "ID du chapitre parent",
                        },
                    },
                },
                Notion: {
                    type: "object",
                    properties: {
                        notion_id: {
                            type: "string",
                            description: "ID unique de la notion",
                        },
                        notion_name: {
                            type: "string",
                            description: "Nom de la notion",
                            example: "Concept de base",
                        },
                        notion_content: {
                            type: "string",
                            description: "Contenu de la notion",
                            example: "Le contenu détaillé de la notion...",
                        },
                        parent_para: {
                            type: "string",
                            description: "ID du paragraphe parent",
                        },
                    },
                },
                // AJOUT DU SCHÉMA POUR LES DOCUMENTS
                Document: {
                    type: "object",
                    properties: {
                        document_id: {
                            type: "string",
                            description: "ID unique du document",
                        },
                        name: {
                            type: "string",
                            description: "Nom du document",
                        },
                        file_path: {
                            type: "string",
                            description: "Chemin du fichier dans Supabase",
                        },
                        mime_type: {
                            type: "string",
                            description: "Type MIME du fichier",
                            example: "application/pdf",
                        },
                        size: {
                            type: "integer",
                            description: "Taille du fichier en octets",
                        },
                        created_at: {
                            type: "string",
                            format: "date-time",
                            description: "Date de création",
                        },
                    },
                },
                // OPERATION SCHEMAS
                BulkReorderRequest: {
                    type: "object",
                    required: ["type", "items"],
                    properties: {
                        type: {
                            type: "string",
                            enum: ["part", "chapter", "paragraph", "notion"],
                            description: "Type de granule à réordonner",
                        },
                        items: {
                            type: "array",
                            items: {
                                type: "object",
                                properties: {
                                    id: { type: "string" },
                                    number: { type: "integer" },
                                },
                            },
                        },
                    },
                },
                MoveGranuleRequest: {
                    type: "object",
                    required: ["type", "itemId", "newParentId"],
                    properties: {
                        type: {
                            type: "string",
                            enum: ["chapter", "paragraph", "notion"],
                            description: "Type de granule à déplacer",
                        },
                        itemId: { type: "string", description: "UUID du granule à déplacer" },
                        newParentId: { type: "string", description: "UUID du nouveau parent" },
                        newNumber: { type: "integer", description: "Nouvel index (optionnel)" },
                    },
                },
                GranuleUpdate: {
                    type: "object",
                    description: "Champs de mise à jour générique pour tout type de granule",
                    properties: {
                        part_title: { type: "string" },
                        part_intro: { type: "string", nullable: true },
                        chapter_title: { type: "string" },
                        chapter_intro: { type: "string", nullable: true },
                        para_name: { type: "string" },
                        para_intro: { type: "string", nullable: true },
                        notion_name: { type: "string" },
                        notion_content: { type: "string" },
                        number: { type: "integer" },
                        objectives: {
                            type: "array",
                            description: "Partie ou chapitre uniquement : liste complète des objectifs d'apprentissage (remplace l'existante)",
                            items: {
                                type: "object",
                                required: ["id", "label"],
                                properties: { id: { type: "string" }, label: { type: "string" } },
                            },
                        },
                    },
                },
                MarketplaceItem: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        type: { type: "string", enum: ["part", "chapter", "paragraph", "notion"] },
                        title: { type: "string" },
                        description: { type: "string", nullable: true },
                        price: { type: "number", example: 0 },
                        tags: { type: "array", items: { type: "string" } },
                        category: { type: "string", nullable: true },
                        downloads: { type: "integer" },
                        rating: { type: "number", nullable: true },
                        published_at: { type: "string", format: "date-time" },
                        seller_id: { type: "string" },
                    },
                },
                Classroom: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        name: { type: "string" },
                        description: { type: "string", nullable: true },
                        join_code: { type: "string" },
                        teacher_id: { type: "string" },
                        created_at: { type: "string", format: "date-time" },
                    },
                },
                Enrollment: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        student_id: { type: "string" },
                        classroom_id: { type: "string" },
                        enrolled_at: { type: "string", format: "date-time" },
                    },
                },
                VaultItem: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        type: { type: "string" },
                        title: { type: "string" },
                        content: { type: "string", nullable: true },
                        file_url: { type: "string", nullable: true },
                        original_id: { type: "string" },
                        added_at: { type: "string", format: "date-time" },
                    },
                },
                Exercise: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        type: { type: "string", enum: ["QCU", "QCM", "QRO", "QROA", "CODE", "FILL_BLANKS"] },
                        title: { type: "string" },
                        description: { type: "string", nullable: true },
                        parameters: { type: "object", description: "Questions et réponses" },
                        settings: { type: "object", description: "Paramètres de temps, points, etc." },
                        created_at: { type: "string", format: "date-time" },
                    },
                },
                Submission: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        exercise_id: { type: "string" },
                        student_id: { type: "string" },
                        answers: { type: "object" },
                        score: { type: "number", nullable: true },
                        feedback: { type: "string", nullable: true },
                        submitted_at: { type: "string", format: "date-time" },
                    },
                },
                Invitation: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        host_id: { type: "string" },
                        guest_id: { type: "string" },
                        pr_id: { type: "string" },
                        invitation_token: { type: "string" },
                        invitation_state: { type: "string", enum: ["Pending", "Accepted", "Rejected", "Revoked"] },
                        invited_at: { type: "string", format: "date-time" },
                        response_at: { type: "string", format: "date-time", nullable: true },
                    },
                },
                Assignment: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        title: { type: "string" },
                        description: { type: "string", nullable: true },
                        due_date: { type: "string", format: "date-time", nullable: true },
                        type: { type: "string", enum: ["TEXT", "FILE"] },
                        classroom_id: { type: "string" },
                        created_at: { type: "string", format: "date-time" },
                    },
                },
                AssignmentSubmission: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        content: { type: "string", description: "Texte ou URL Cloudinary" },
                        assignment_id: { type: "string" },
                        student_id: { type: "string" },
                        score: { type: "number", nullable: true },
                        feedback: { type: "string", nullable: true },
                        submitted_at: { type: "string", format: "date-time" },
                    },
                },
                Announcement: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        content: { type: "string" },
                        classroom_id: { type: "string" },
                        author_id: { type: "string" },
                        created_at: { type: "string", format: "date-time" },
                        author: {
                            type: "object",
                            properties: {
                                user_id: { type: "string" },
                                firstname: { type: "string" },
                                lastname: { type: "string" },
                            },
                        },
                    },
                },
                Notification: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        user_id: { type: "string" },
                        type: { type: "string", example: "NEW_ASSIGNMENT" },
                        message: { type: "string" },
                        link: { type: "string", nullable: true },
                        is_read: { type: "boolean" },
                        created_at: { type: "string", format: "date-time" },
                    },
                },
                Revision: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        project_id: { type: "string" },
                        author_id: { type: "string" },
                        label: { type: "string", nullable: true },
                        snapshot: { type: "object", description: "Snapshot JSON de la structure du projet" },
                        created_at: { type: "string", format: "date-time" },
                    },
                },
                Template: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        template_name: { type: "string" },
                        description: { type: "string", nullable: true },
                        category: { type: "string", nullable: true },
                        is_public: { type: "boolean" },
                        structure: { type: "object", description: "Structure hiérarchique (parties, chapitres, etc.)" },
                        usage_count: { type: "integer" },
                        creator_id: { type: "string" },
                        created_at: { type: "string", format: "date-time" },
                    },
                },
                ClassroomProject: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        classroom_id: { type: "string" },
                        project_id: { type: "string" },
                        doc_id: { type: "string", nullable: true },
                        project: {
                            type: "object",
                            properties: {
                                pr_id: { type: "string" },
                                pr_name: { type: "string" },
                                description: { type: "string", nullable: true },
                            },
                        },
                    },
                },
                UploadResult: {
                    type: "object",
                    properties: {
                        url: { type: "string", description: "URL sécurisée Cloudinary" },
                        public_id: { type: "string" },
                        format: { type: "string" },
                        size: { type: "integer", description: "Taille en octets" },
                    },
                },
                AuditResult: {
                    type: "object",
                    properties: {
                        clarityScore: { type: "integer", minimum: 0, maximum: 100 },
                        engagementScore: { type: "integer", minimum: 0, maximum: 100 },
                        bloomLevel: {
                            type: "string",
                            enum: ["Mémoriser", "Comprendre", "Appliquer", "Analyser", "Évaluer", "Créer"],
                        },
                        suggestions: { type: "array", items: { type: "string" } },
                        recommendedBlocks: { type: "array", items: { type: "string" } },
                    },
                },
            },
        },
    },
    apis: ["./src/app/api/**/*.ts", "./src/app/api/**/*.js"], // Chemins vers les fichiers contenant les annotations JSDoc
};

// Fonction pour générer la spécification dynamiquement
export function generateSwaggerSpec() {
    return swaggerJSDoc(swaggerOptions);
}

// Export des options pour usage interne
export { swaggerOptions };

// Note: Nous n'exportons plus swaggerSpec directement car
// il doit être généré au runtime dans app/api/docs/route.ts