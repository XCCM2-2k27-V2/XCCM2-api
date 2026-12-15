/**
 * @fileoverview Textes des courriels envoyés par XCCM2, en français et en anglais.
 * Les valeurs fournies par les utilisateurs (nom, sujet, nom de projet…) sont
 * échappées par email.ts avant d'être insérées dans le HTML.
 */
import type { AppLocale } from "@/lib/locale";

export interface EmailMessages {
    rights: string;
    newsletter: { subject: string; title: string; body: string; questions: (contactLink: string) => string };
    contact: {
        subject: (subject: string) => string;
        title: string;
        hello: (name: string) => string;
        received: (subject: string) => string;
        delay: string;
        signature: string;
    };
    invitation: {
        subject: (projectName: string) => string;
        lang: string;
        pageTitle: string;
        title: string;
        hello: (firstname: string) => string;
        proposal: (hostFirstname: string) => string;
        pendingProject: string;
        cta: string;
        collaborate: string;
        platform: string;
        intendedFor: (email: string) => string;
        fallbackLink: string;
    };
    passwordReset: {
        subject: string;
        title: string;
        hello: string;
        requested: string;
        instruction: string;
        cta: string;
        ignore: string;
        copyLink: string;
    };
}

const fr: EmailMessages = {
    rights: "Tous droits réservés.",
    newsletter: {
        subject: "Bienvenue sur notre newsletter !",
        title: "Bienvenue sur notre newsletter !",
        body: "Merci de vous être abonné à notre newsletter. Vous recevrez désormais les dernières actualités et mises à jour directement dans votre boîte mail.",
        questions: (link) => `Si vous avez des questions, n'hésitez pas à nous ${link}.`,
    },
    contact: {
        subject: (subject) => `Réception de votre message : ${subject}`,
        title: "Nous avons reçu votre message",
        hello: (name) => `Bonjour ${name},`,
        received: (subject) => `Merci de nous avoir contacté. Nous avons bien reçu votre message concernant "<strong>${subject}</strong>" et nous allons l'examiner attentivement.`,
        delay: "Notre équipe technique vous répondra dans les plus brefs délais, généralement dans les 24 heures.",
        signature: "Cordialement,<br>L'équipe XCCM2",
    },
    invitation: {
        subject: (project) => `Invitation sur le projet "${project}" - XCCM`,
        lang: "fr",
        pageTitle: "Invitation de projet",
        title: "Nouvelle invitation",
        hello: (firstname) => `Bonjour <strong>${firstname}</strong>,`,
        proposal: (host) => `<strong>${host}</strong> vous propose de rejoindre son équipe sur la plateforme XCCM.`,
        pendingProject: "Projet en attente",
        cta: "Voir l'invitation",
        collaborate: "En rejoignant ce projet, vous pourrez collaborer et modifier les contenus partagés.",
        platform: "XCCM — Plateforme Interculturelle",
        intendedFor: (email) => `Cet e-mail est destiné à ${email}`,
        fallbackLink: "Si le bouton ne fonctionne pas, copiez ce lien :",
    },
    passwordReset: {
        subject: "Réinitialisation de votre mot de passe - XCCM2",
        title: "Réinitialisation de mot de passe",
        hello: "Bonjour,",
        requested: "Une demande de réinitialisation de mot de passe a été effectuée pour votre compte XCCM2.",
        instruction: "Cliquez sur le bouton ci-dessous pour choisir un nouveau mot de passe :",
        cta: "Réinitialiser mon mot de passe",
        ignore: "Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.",
        copyLink: "Ou copiez ce lien :",
    },
};

const en: EmailMessages = {
    rights: "All rights reserved.",
    newsletter: {
        subject: "Welcome to our newsletter!",
        title: "Welcome to our newsletter!",
        body: "Thank you for subscribing to our newsletter. You will now receive the latest news and updates directly in your inbox.",
        questions: (link) => `If you have any questions, feel free to ${link} us.`,
    },
    contact: {
        subject: (subject) => `We received your message: ${subject}`,
        title: "We have received your message",
        hello: (name) => `Hello ${name},`,
        received: (subject) => `Thank you for contacting us. We have received your message about "<strong>${subject}</strong>" and will review it carefully.`,
        delay: "Our technical team will reply as soon as possible, usually within 24 hours.",
        signature: "Best regards,<br>The XCCM2 team",
    },
    invitation: {
        subject: (project) => `Invitation to the project "${project}" - XCCM`,
        lang: "en",
        pageTitle: "Project invitation",
        title: "New invitation",
        hello: (firstname) => `Hello <strong>${firstname}</strong>,`,
        proposal: (host) => `<strong>${host}</strong> invites you to join their team on the XCCM platform.`,
        pendingProject: "Pending project",
        cta: "View the invitation",
        collaborate: "By joining this project, you will be able to collaborate and edit the shared content.",
        platform: "XCCM — Intercultural Platform",
        intendedFor: (email) => `This email is intended for ${email}`,
        fallbackLink: "If the button does not work, copy this link:",
    },
    passwordReset: {
        subject: "Reset your password - XCCM2",
        title: "Password reset",
        hello: "Hello,",
        requested: "A password reset was requested for your XCCM2 account.",
        instruction: "Click the button below to choose a new password:",
        cta: "Reset my password",
        ignore: "If you did not make this request, you can ignore this email.",
        copyLink: "Or copy this link:",
    },
};

const MESSAGES: Record<AppLocale, EmailMessages> = { fr, en };

export function emailMessages(locale: AppLocale = "fr"): EmailMessages {
    return MESSAGES[locale] ?? fr;
}

/** Mot du lien « contacter » de la newsletter. */
export const CONTACT_LINK_LABEL: Record<AppLocale, string> = { fr: "contacter", en: "contact" };

/** Échappe une valeur fournie par un utilisateur avant de l'insérer dans un courriel HTML. */
export function escapeEmailHtml(value: unknown): string {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}
