#!/usr/bin/env node
/**
 * Simule l'ouverture d'une activité XCCM2 depuis Moodle (plugin mod_xccm, view.php),
 * pour tester le module 9 sans installer Moodle.
 *
 * Usage :
 *   node scripts/simuler-moodle.mjs <email> <Prénom> <Nom> [projet] [email_enseignant] [accès]
 *
 *   accès = viewer | commentator | editor (accès des étudiants en mode collaboratif)
 *
 * Exemples :
 *   # L'enseignant ouvre l'activité (il devient/reste propriétaire du projet) :
 *   node scripts/simuler-moodle.mjs prof.dupont@xccm.test Jean Dupont "Algorithmique 101" prof.dupont@xccm.test viewer
 *   # Un étudiant ouvre la même activité, accès "commentateur" :
 *   node scripts/simuler-moodle.mjs nouveau.etudiant@xccm.test Nina Owona "Algorithmique 101" prof.dupont@xccm.test commentator
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

function loadEnv(path) {
    const env = {};
    try {
        for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
            const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
            if (m) env[m[1]] = m[2];
        }
    } catch {
        /* fichier absent */
    }
    return env;
}

const env = { ...loadEnv(new URL("../.env", import.meta.url)), ...process.env };
const API = env.API_URL || "http://localhost:3001";
const FRONT = env.FRONTEND_URL || "http://localhost:3000";

const [email, firstname, lastname, projectName, ownerEmail, access = "viewer"] = process.argv.slice(2);
if (!email || !firstname || !lastname) {
    console.error('Usage : node scripts/simuler-moodle.mjs <email> <Prénom> <Nom> [projet] [email_enseignant] [viewer|commentator|editor]');
    process.exit(1);
}
if (!env.PLUGIN_API_SECRET) {
    console.error("PLUGIN_API_SECRET absent du fichier .env");
    process.exit(1);
}

// Identité Moodle simulée : un site fictif + un identifiant stable dérivé de l'e-mail
const externalId = String(createHash("sha256").update(email.toLowerCase()).digest().readUInt32BE(0));
const body = {
    api_secret: env.PLUGIN_API_SECRET,
    email,
    firstname,
    lastname,
    source: "moodle",
    external_id: externalId,
    platform: "http://moodle-simule.local",
};
// Activité fictive n°1 ; l'enseignant est la personne dont l'e-mail est celui du propriétaire
if (projectName) {
    body.project = {
        name: projectName,
        activity_id: "1",
        mode: "collaborative",
        access,
        is_teacher: (ownerEmail || email).toLowerCase() === email.toLowerCase(),
    };
}

const res = await fetch(`${API}/api/auth/external`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
});
const json = await res.json().catch(() => ({}));
if (!res.ok || !json.success) {
    console.error(`Échec (HTTP ${res.status}) :`, json.message || json);
    if (json.data?.link_url) console.error("Lien de liaison du compte :", json.data.link_url);
    process.exit(1);
}

const { token, project } = json.data;
console.log(`Utilisateur : ${email}`);
if (project) {
    console.log(`Projet      : ${project.name}`);
    console.log(`Rôle        : ${project.role}`);
    console.log(`Vue         : ${project.view}`);
    console.log("\nLien à ouvrir (ce que Moodle affiche dans l'iframe) :");
    console.log(`${FRONT}/embed/${project.view}?projectName=${encodeURIComponent(project.name)}&token=${encodeURIComponent(token)}`);
} else {
    console.log("\nJeton XCCM2 :", token);
}
