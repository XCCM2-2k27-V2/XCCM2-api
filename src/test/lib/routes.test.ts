import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { API_ROUTES, FRONT_PAGES, frontUrl, withQuery } from "@/lib/routes";

/**
 * Le fichier de routage doit rester fidèle au code : chaque route déclarée
 * correspond à un fichier route.ts, et chaque fichier route.ts est déclaré.
 */
const API_DIR = path.join(__dirname, "../../app/api");

/** Chemins des fichiers route.ts, sous la forme /api/projects/[pr_name]/parts. */
function routeFiles(dir: string, prefix = "/api"): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) out.push(...routeFiles(path.join(dir, entry.name), `${prefix}/${entry.name}`));
        else if (entry.name === "route.ts") out.push(prefix);
    }
    return out;
}

/** Toutes les adresses déclarées, les fonctions étant appelées avec des valeurs d'exemple. */
function declared(node: unknown, skip: string[] = [], key = ""): string[] {
    if (skip.includes(key)) return [];
    if (typeof node === "string") return [node];
    if (typeof node === "function") {
        const args = Array.from({ length: node.length }, (_, i) => `valeur${i}`);
        return [(node as (...a: string[]) => string)(...args)];
    }
    if (node && typeof node === "object") {
        return Object.entries(node).flatMap(([k, v]) => declared(v, skip, k));
    }
    return [];
}

/** Vrai si l'adresse correspond au modèle de dossier (segments [param] et [...catchall]). */
function matches(url: string, pattern: string): boolean {
    const u = url.split("?")[0].split("/");
    const p = pattern.split("/");
    for (let i = 0; i < p.length; i++) {
        if (/^\[\.\.\..+\]$/.test(p[i])) return u.length > i;
        if (u[i] === undefined) return false;
        if (!/^\[.+\]$/.test(p[i]) && p[i] !== u[i]) return false;
    }
    return u.length === p.length;
}

const files = routeFiles(API_DIR);

describe("fichier de routage de l'API", () => {
    it("chaque route déclarée correspond à un fichier route.ts", () => {
        // nextAuth et signIn sont servis par [...nextauth]
        const urls = declared(API_ROUTES);
        const orphans = urls.filter((url) => !files.some((pattern) => matches(url, pattern)));
        expect(orphans).toEqual([]);
    });

    it("chaque fichier route.ts est déclaré", () => {
        const urls = declared(API_ROUTES, ["nextAuth", "signIn"]);
        const missing = files.filter(
            (pattern) => !pattern.includes("[...") && !urls.some((url) => matches(url, pattern))
        );
        expect(missing).toEqual([]);
    });

    it("encode les paramètres", () => {
        expect(API_ROUTES.projects.notion("Mon cours", "Partie 1", "Ch/1", "§ A", "Notion ?")).toBe(
            "/api/projects/Mon%20cours/parts/Partie%201/chapters/Ch%2F1/paragraphs/%C2%A7%20A/notions/Notion%20%3F"
        );
        expect(FRONT_PAGES.invitation("a b")).toBe("/invitations/a%20b");
    });

    it("construit les adresses du front et les requêtes", () => {
        process.env.FRONTEND_URL = "https://xccm.example/";
        expect(frontUrl(FRONT_PAGES.resetPassword)).toBe("https://xccm.example/reset-password");
        delete process.env.FRONTEND_URL;
        expect(withQuery(FRONT_PAGES.classroom("c1"), "tab=assignments")).toBe("/classrooms/c1?tab=assignments");
        expect(withQuery("/x", "")).toBe("/x");
    });
});
