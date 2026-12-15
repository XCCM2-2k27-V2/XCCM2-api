import nodemailer from "nodemailer";
import { type AppLocale, DEFAULT_LOCALE } from "@/lib/locale";
import { emailMessages } from "@/lib/email-messages";

/**
 * Convention SMTP unique (alignée avec src/lib/email.ts et .env.example) :
 * SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, FROM_EMAIL
 * Fallbacks legacy : SMTP_PASS, SMTP_FROM
 */
function getSmtpPass(): string | undefined {
    return process.env.SMTP_PASSWORD || process.env.SMTP_PASS;
}

function getFromAddress(): string {
    return (
        process.env.FROM_EMAIL ||
        process.env.SMTP_FROM ||
        process.env.SMTP_USER ||
        "noreply@xccm2.local"
    );
}

function getTransporter() {
    const host = process.env.SMTP_HOST || "smtp.gmail.com";
    const port = parseInt(process.env.SMTP_PORT || "587", 10);
    const user = process.env.SMTP_USER;
    const pass = getSmtpPass();

    if (!user || !pass) {
        throw new Error(
            "SMTP configuration incomplete: set SMTP_USER and SMTP_PASSWORD (or SMTP_PASS)"
        );
    }

    return nodemailer.createTransport({
        host,
        port,
        secure: process.env.SMTP_SECURE === "true" || port === 465,
        auth: { user, pass },
    });
}

export const sendPasswordResetEmail = async (
    to: string,
    resetToken: string,
    locale: AppLocale = DEFAULT_LOCALE
) => {
    const m = emailMessages(locale).passwordReset;
    const frontendUrl =
        process.env.FRONTEND_URL ||
        process.env.NEXT_PUBLIC_BASE_URL ||
        "http://localhost:3000";
    const resetLink = `${frontendUrl}/reset-password?token=${resetToken}`;

    const mailOptions = {
        from: getFromAddress(),
        to,
        subject: m.subject,
        html: `
            <div style="font-family: Arial, sans-serif; background-color: #FDFCFB; padding: 40px 20px; color: #333; text-align: center;">
                <div style="max-width: 500px; margin: 0 auto; background-color: #fff; border-radius: 12px; padding: 30px; border: 1px solid #eee;">
                    <h2 style="color: #99334C; margin-top: 0;">${m.title}</h2>
                    <p>${m.hello}</p>
                    <p>${m.requested}</p>
                    <p>${m.instruction}</p>
                    <div style="text-align: center; margin: 30px 0;">
                        <a href="${resetLink}" style="background-color: #99334C; color: #fff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: bold; display: inline-block;">${m.cta}</a>
                    </div>
                    <p style="font-size: 13px; color: #888;">${m.ignore}</p>
                    <p style="font-size: 13px; color: #888; margin-top: 20px; word-break: break-all;">
                        ${m.copyLink} <br/>
                        <a href="${resetLink}" style="color: #99334C;">${resetLink}</a>
                    </p>
                </div>
            </div>
        `,
    };

    try {
        await getTransporter().sendMail(mailOptions);
    } catch (error) {
        console.error("Erreur lors de l'envoi de l'email de reset:", error);
        throw new Error("L'envoi de l'email a échoué.");
    }
};
