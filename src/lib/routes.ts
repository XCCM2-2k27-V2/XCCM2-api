/**
 * @fileoverview Fichier de routage de l'API : toutes les adresses du projet.
 *
 * Aucune route ne doit être écrite en dur dans un autre fichier. On importe ce
 * fichier et on utilise la variable correspondante :
 *
 *   import { API_ROUTES, FRONT_PAGES, frontUrl } from '@/lib/routes';
 *   link: FRONT_PAGES.classroom(classId)                         // notification (lien relatif au front)
 *   const resetLink = frontUrl(FRONT_PAGES.resetPassword) + …    // courriel (lien absolu)
 *   pathname.startsWith(API_ROUTES.auth.login)                    // middleware
 *
 * - API_ROUTES : routes de cette API (dossier src/app/api/). Le test
 *   src/test/lib/routes.test.ts vérifie que chacune correspond à un fichier route.ts.
 * - FRONT_PAGES : pages du front (dépôt XCCM2-Web, dossier app/), utilisées dans les
 *   notifications, les courriels et les redirections. Même liste que PAGES dans
 *   lib/routes.ts du front : toute page ajoutée là-bas doit l'être ici aussi.
 * - Une route qui contient un paramètre est une fonction. On lui passe la valeur
 *   brute : elle est encodée ici (encodeURIComponent). Ne pas l'encoder avant.
 *
 * Ajouter une route : l'ajouter ici d'abord, puis l'utiliser.
 */

/** Encode un segment d'adresse (nom de projet, titre de partie, identifiant…). */
const seg = (value: string | number): string => encodeURIComponent(String(value));

/** Ajoute une chaîne de requête si elle n'est pas vide (accepte « a=1 » ou « ?a=1 »). */
export const withQuery = (path: string, query?: string | URLSearchParams | null): string => {
    const q = query ? String(query).replace(/^\?/, '') : '';
    return q ? `${path}?${q}` : path;
};

/** Adresse du front, pour les liens absolus (courriels, redirections). */
export const frontendBaseUrl = (): string =>
    (process.env.FRONTEND_URL || process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000').trim().replace(/\/$/, '');

/** Adresse complète d'une page du front : frontUrl(FRONT_PAGES.login). */
export const frontUrl = (path: string): string => `${frontendBaseUrl()}${path}`;

// =============================================================================
// Pages du front
// =============================================================================
export const FRONT_PAGES = {
    home: '/',
    about: '/about',
    accessibility: '/accessibilite',
    terms: '/conditions',
    privacy: '/confidentialite',
    help: '/help',
    demo: '/demo',
    community: '/community',
    creators: '/creators',
    marketplace: '/marketplace',
    templates: '/templates',
    library: '/library',
    profile: (userId: string) => `/profile/${seg(userId)}`,

    login: '/login',
    register: '/register',
    forgotPassword: '/forgot-password',
    resetPassword: '/reset-password',
    authCallback: '/auth/callback',
    account: '/account',
    settings: '/settings',
    invitation: (id: string) => `/invitations/${seg(id)}`,

    editHome: '/edit-home',
    edit: '/edit',
    preview: '/preview',
    bookReader: '/book-reader',
    embedEditor: '/embed/editor',
    /** Module 9 : lecteur intégré dans un LMS (étudiants en lecture seule). */
    embedReader: '/embed/reader',
    /** Module 9 : confirmation de la liaison d'un compte à un LMS. */
    lmsLink: '/lms-link',
    sandboxPlugin: '/sandbox/plugin',

    analytics: '/analytics',
    projectAnalytics: (projectId: string) => `/analytics/project/${seg(projectId)}`,

    classrooms: '/classrooms',
    classroom: (classId: string) => `/classrooms/${seg(classId)}`,
    classroomAnalytics: (classId: string) => `/classrooms/${seg(classId)}/analytics`,
    classroomStudent: (classId: string, studentId: string) =>
        `/classrooms/${seg(classId)}/analytics/${seg(studentId)}`,
    classroomProgress: (classId: string) => `/classrooms/${seg(classId)}/progress`,
    classroomReader: (classId: string, docId: string) => `/classrooms/${seg(classId)}/reader/${seg(docId)}`,
    /** Page des copies à corriger : ajoutée par la branche parcours-etudiant (pas encore sur main côté front). */
    classroomSubmissions: (classId: string) => `/classrooms/${seg(classId)}/submissions`,
    /** ATTENTION : cette page n'existe pas dans le front (lien du courriel de newsletter). */
    contact: '/contact',

    admin: '/admin',
    adminAnalytics: '/admin/analytics',
    adminMarketplace: '/admin/marketplace',
    adminProjects: '/admin/projects',
    adminPublished: '/admin/published',
    adminSettings: '/admin/settings',
    adminTemplates: '/admin/templates',
    adminUsers: '/admin/users',
} as const;

// =============================================================================
// Routes de cette API
// =============================================================================
const project = (prName: string) => `/api/projects/${seg(prName)}`;
const part = (prName: string, partTitle: string) => `${project(prName)}/parts/${seg(partTitle)}`;
const chapter = (prName: string, partTitle: string, chapterTitle: string) =>
    `${part(prName, partTitle)}/chapters/${seg(chapterTitle)}`;
const paragraph = (prName: string, partTitle: string, chapterTitle: string, paraName: string) =>
    `${chapter(prName, partTitle, chapterTitle)}/paragraphs/${seg(paraName)}`;
const notion = (prName: string, partTitle: string, chapterTitle: string, paraName: string, notionName: string) =>
    `${paragraph(prName, partTitle, chapterTitle, paraName)}/notions/${seg(notionName)}`;
const classroom = (classId: string) => `/api/classrooms/${seg(classId)}`;
const doc = (id: string) => `/api/documents/${seg(id)}`;
const invitation = (token: string) => `/api/invitations/${seg(token)}`;

/** Préfixe commun à des routes (middleware : startsWith). */
export const API_PREFIXES = {
    /** Toutes les routes de l'API (exclusion des fichiers statiques, réponses CORS). */
    api: '/api/',
    lti: '/api/lti/',
    cron: '/api/cron/',
    invitations: '/api/invitations/',
    /** Pages NextAuth de l'API (src/app/auth/…) et documentation Swagger (src/app/docs). */
    authPages: '/auth',
    docsPage: '/docs',
} as const;

export const API_ROUTES = {
    health: '/api/health',
    docs: '/api/docs',
    contact: '/api/contact',
    newsletterSubscribe: '/api/newsletter/subscribe',
    communityFeed: '/api/community/feed',
    creatorsTop: '/api/creators/top',
    enrollments: '/api/enrollments',
    notifications: '/api/notifications',
    submissions: '/api/submissions',
    upload: '/api/upload',
    realtimeAuth: '/api/realtime/auth',
    cronDropoutAlerts: '/api/cron/dropout-alerts',
    testCreateOauthUser: '/api/test/create-oauth-user',

    auth: {
        login: '/api/auth/login',
        logout: '/api/auth/logout',
        register: '/api/auth/register',
        me: '/api/auth/me',
        refresh: '/api/auth/refresh',
        forgotPassword: '/api/auth/forgot-password',
        resetPassword: '/api/auth/reset-password',
        sessionToken: '/api/auth/session-token',
        bridge: '/api/auth/bridge',
        external: '/api/auth/external',
        /** Module 9 : projets accessibles à un utilisateur d'un LMS (plugin Moodle). */
        externalProjects: '/api/auth/external/projects',
        /** Routes gérées par NextAuth (src/app/api/auth/[...nextauth]). */
        nextAuth: {
            signIn: '/api/auth/signin',
            signOut: '/api/auth/signout',
            session: '/api/auth/session',
            providers: '/api/auth/providers',
            csrf: '/api/auth/csrf',
            callback: '/api/auth/callback',
            error: '/api/auth/error',
        },
        /** Connexion par un fournisseur externe (NextAuth) : google, azure-ad, github… */
        signIn: (provider: string, callbackUrl?: string) =>
            withQuery(`/api/auth/signin/${seg(provider)}`, callbackUrl ? `callbackUrl=${seg(callbackUrl)}` : ''),
    },

    /** Module 9 : liaison explicite d'un compte XCCM2 existant à un LMS. */
    lmsLink: '/api/lms/link',

    /** Module 9 : LTI 1.3 (Moodle, Canvas…). */
    lti: {
        login: '/api/lti/login',
        launch: '/api/lti/launch',
        jwks: '/api/lti/jwks',
        config: '/api/lti/config',
    },

    ai: {
        agent: '/api/ai/agent',
        analyzePedagogical: '/api/ai/analyze-pedagogical',
        audit: '/api/ai/audit',
        editor: '/api/ai/editor',
        socratic: '/api/ai/socratic',
    },

    admin: {
        projects: '/api/admin/projects',
        settings: '/api/admin/settings',
        stats: '/api/admin/stats',
    },

    user: {
        account: '/api/user/account',
        password: '/api/user/password',
        profile: '/api/user/profile',
        settings: '/api/user/settings',
        stats: '/api/user/stats',
        projects: '/api/user/projects',
        projectAnalytics: (projectId: string) => `/api/user/projects/${seg(projectId)}/analytics`,
    },

    users: {
        list: '/api/users',
        detail: (userId: string) => `/api/users/${seg(userId)}`,
    },

    vault: {
        list: '/api/vault',
        item: (vaultItemId: string) => `/api/vault/${seg(vaultItemId)}`,
    },

    templates: {
        list: '/api/templates',
        detail: (templateId: string) => `/api/templates/${seg(templateId)}`,
        createProject: (templateId: string) => `/api/templates/${seg(templateId)}/create-project`,
    },

    marketplace: {
        list: '/api/marketplace',
        item: (itemId: string) => `/api/marketplace/${seg(itemId)}`,
    },

    exercises: {
        list: '/api/exercises',
        detail: (exerciseId: string) => `/api/exercises/${seg(exerciseId)}`,
    },

    documents: {
        list: '/api/documents',
        detail: doc,
        download: (id: string) => `${doc(id)}/download`,
        like: (id: string) => `${doc(id)}/like`,
        view: (id: string) => `${doc(id)}/view`,
    },

    invitations: {
        detail: invitation,
        accept: (token: string) => `${invitation(token)}/accept`,
        decline: (token: string) => `${invitation(token)}/decline`,
        revoke: (token: string) => `${invitation(token)}/revoke`,
    },

    classrooms: {
        list: '/api/classrooms',
        detail: classroom,
        activity: (classId: string) => `${classroom(classId)}/activity`,
        analytics: (classId: string) => `${classroom(classId)}/analytics`,
        analyticsAlerts: (classId: string) => `${classroom(classId)}/analytics/alerts`,
        analyticsStudent: (classId: string, studentId: string) =>
            `${classroom(classId)}/analytics/students/${seg(studentId)}`,
        announcements: (classId: string) => `${classroom(classId)}/announcements`,
        announcementComments: (classId: string, announcementId: string) =>
            `${classroom(classId)}/announcements/${seg(announcementId)}/comments`,
        assignments: (classId: string) => `${classroom(classId)}/assignments`,
        assignmentSubmit: (classId: string, assignmentId: string) =>
            `${classroom(classId)}/assignments/${seg(assignmentId)}/submit`,
        myProgress: (classId: string) => `${classroom(classId)}/my-progress`,
        projects: (classId: string) => `${classroom(classId)}/projects`,
        projectSync: (classId: string, projectId: string) =>
            `${classroom(classId)}/projects/${seg(projectId)}/sync`,
        readingPosition: (classId: string) => `${classroom(classId)}/reading-position`,
    },

    projects: {
        list: '/api/projects',
        detail: project,
        /** Module 8 : journal d'activité du projet. */
        activity: (prName: string) => `${project(prName)}/activity`,
        blame: (prName: string) => `${project(prName)}/blame`,
        comments: (prName: string) => `${project(prName)}/comments`,
        comment: (prName: string, commentId: string) => `${project(prName)}/comments/${seg(commentId)}`,
        convertToTemplate: (prName: string) => `${project(prName)}/convert-to-template`,
        export: (prName: string) => `${project(prName)}/export`,
        granule: (prName: string, id: string) => `${project(prName)}/granules/${seg(id)}`,
        granuleRevisions: (prName: string, id: string) => `${project(prName)}/granules/${seg(id)}/revisions`,
        invitations: (prName: string) => `${project(prName)}/invitations`,
        invitationsEmail: (prName: string) => `${project(prName)}/invitations/email`,
        /** Module 8 : changer le rôle d'un collaborateur. */
        invitation: (prName: string, invitationId: string) => `${project(prName)}/invitations/${seg(invitationId)}`,
        like: (prName: string) => `${project(prName)}/like`,
        move: (prName: string) => `${project(prName)}/move`,
        publish: (prName: string) => `${project(prName)}/publish`,
        reorder: (prName: string) => `${project(prName)}/reorder`,
        revisions: (prName: string) => `${project(prName)}/revisions`,
        revision: (prName: string, revId: string) => `${project(prName)}/revisions/${seg(revId)}`,
        revisionRestore: (prName: string, revId: string) => `${project(prName)}/revisions/${seg(revId)}/restore`,
        structure: (prName: string) => `${project(prName)}/structure`,
        structureBulk: (prName: string) => `${project(prName)}/structure/bulk`,

        parts: (prName: string) => `${project(prName)}/parts`,
        part,
        chapters: (prName: string, partTitle: string) => `${part(prName, partTitle)}/chapters`,
        chapter,
        paragraphs: (prName: string, partTitle: string, chapterTitle: string) =>
            `${chapter(prName, partTitle, chapterTitle)}/paragraphs`,
        paragraph,
        notions: (prName: string, partTitle: string, chapterTitle: string, paraName: string) =>
            `${paragraph(prName, partTitle, chapterTitle, paraName)}/notions`,
        notion,
        notionRephrase: (prName: string, partTitle: string, chapterTitle: string, paraName: string, notionName: string) =>
            `${notion(prName, partTitle, chapterTitle, paraName, notionName)}/rephrase`,
    },
} as const;
