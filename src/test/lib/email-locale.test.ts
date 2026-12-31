import { describe, it, expect, vi, beforeEach } from "vitest";

const sendMail = vi.hoisted(() => vi.fn(async () => ({ messageId: "m1" })));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

import { normalizeLocale, localeFromAcceptLanguage, localeFromSettings } from "@/lib/locale";
import { sendNewsletterConfirmation, sendContactConfirmation, sendContactToTeam, sendInvitationEmail } from "@/lib/email";
import { sendPasswordResetEmail } from "@/services/emailService";

beforeEach(() => {
    sendMail.mockClear();
    process.env.SMTP_HOST = "smtp.test";
    process.env.SMTP_USER = "u";
    process.env.SMTP_PASSWORD = "p";
    process.env.FRONTEND_URL = "https://xccm.test";
});

const lastMail = () => (sendMail.mock.calls.at(-1) as any)[0] as { subject: string; html: string; to: string };

describe("choix de la langue", () => {
    it("ramène les valeurs courantes à fr ou en", () => {
        expect(normalizeLocale("en-US")).toBe("en");
        expect(normalizeLocale("FR")).toBe("fr");
        expect(normalizeLocale("es")).toBeNull();
        expect(normalizeLocale(undefined)).toBeNull();
    });

    it("lit Accept-Language en respectant les poids", () => {
        expect(localeFromAcceptLanguage("de-DE,en;q=0.8,fr;q=0.5")).toBe("en");
        expect(localeFromAcceptLanguage("fr-CA,fr;q=0.9,en;q=0.8")).toBe("fr");
        expect(localeFromAcceptLanguage("en;q=0.2,fr;q=0.9")).toBe("fr");
        expect(localeFromAcceptLanguage("de,es")).toBeNull();
        expect(localeFromAcceptLanguage(null)).toBeNull();
    });

    it("lit la langue des préférences du profil", () => {
        expect(localeFromSettings({ language: "en", theme: "dark" })).toBe("en");
        expect(localeFromSettings({ language: "es" })).toBeNull();
        expect(localeFromSettings(null)).toBeNull();
        expect(localeFromSettings(["en"])).toBeNull();
    });
});

describe("courriels dans la langue du destinataire", () => {
    it("newsletter : français par défaut, anglais sur demande", async () => {
        await sendNewsletterConfirmation("a@b.c");
        expect(lastMail().subject).toBe("Bienvenue sur notre newsletter !");
        await sendNewsletterConfirmation("a@b.c", "en");
        expect(lastMail().subject).toBe("Welcome to our newsletter!");
        expect(lastMail().html).toContain(">contact</a>");
        expect(lastMail().html).not.toMatch(/Merci|Tous droits/);
    });

    it("confirmation de contact en anglais, valeurs saisies échappées", async () => {
        await sendContactConfirmation("a@b.c", "<b>Ada</b>", "Bug <img src=x onerror=alert(1)>", "en");
        const mail = lastMail();
        expect(mail.html).toContain("Hello &lt;b&gt;Ada&lt;/b&gt;,");
        expect(mail.html).not.toContain("<img");
        expect(mail.html).toContain("The XCCM2 team");
    });

    it("message à l'équipe : envoyé à l'équipe, pas au visiteur", async () => {
        process.env.CONTACT_TEAM_EMAIL = "equipe@xccm.test";
        try {
            await sendContactToTeam("visiteur@b.c", "Ada", "Sujet", "Bonjour");
            const mail = lastMail() as ReturnType<typeof lastMail> & { replyTo: string };
            expect(mail.to).toBe("equipe@xccm.test");
            expect(mail.replyTo).toBe("visiteur@b.c");
        } finally {
            delete process.env.CONTACT_TEAM_EMAIL;
        }
    });

    it("message à l'équipe : sans CONTACT_TEAM_EMAIL, va à la boîte SMTP de l'application", async () => {
        delete process.env.CONTACT_TEAM_EMAIL;
        await sendContactToTeam("visiteur@b.c", "Ada", "Sujet", "Bonjour");
        expect(lastMail().to).toBe("u");
    });

    it("message à l'équipe : contenu saisi échappé", async () => {
        await sendContactToTeam("a@b.c", "Ada", "Sujet", "<script>alert(1)</script>");
        expect(lastMail().html).not.toContain("<script>");
        expect(lastMail().html).toContain("&lt;script&gt;");
    });

    it("invitation en anglais avec lang=en, nom du projet échappé", async () => {
        await sendInvitationEmail({
            guestFirstname: "Grace", guestEmail: "g@h.i", hostFirstname: "Ada",
            projectName: "Algo <i>1</i>", invitationLink: "https://xccm.test/invitations/t",
        } as any, "en");
        const mail = lastMail();
        expect(mail.subject).toBe('Invitation to the project "Algo <i>1</i>" - XCCM');
        expect(mail.html).toContain('<html lang="en">');
        expect(mail.html).toContain("invites you to join their team");
        expect(mail.html).toContain("Algo &lt;i&gt;1&lt;/i&gt;");
        expect(mail.html).not.toMatch(/Bonjour|Voir l'invitation/);
    });

    it("invitation en français par défaut", async () => {
        await sendInvitationEmail({
            guestFirstname: "Grace", guestEmail: "g@h.i", hostFirstname: "Ada",
            projectName: "Algo", invitationLink: "https://xccm.test/invitations/t",
        } as any);
        expect(lastMail().html).toContain('<html lang="fr">');
        expect(lastMail().html).toContain("Voir l'invitation");
    });

    it("réinitialisation du mot de passe en anglais", async () => {
        await sendPasswordResetEmail("a@b.c", "tok123", "en");
        const mail = lastMail();
        expect(mail.subject).toBe("Reset your password - XCCM2");
        expect(mail.html).toContain("Reset my password");
        expect(mail.html).toContain("https://xccm.test/reset-password?token=tok123");
    });
});
