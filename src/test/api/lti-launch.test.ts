/**
 * POST /api/lti/launch — refus des lancements LTI 1.3 non fiables.
 *
 * La plateforme signe l'id_token avec sa clé (publiée dans son JWKS) ; XCCM2 doit refuser
 * une signature d'une autre clé, un mauvais émetteur (iss) ou destinataire (aud), un nonce
 * qui ne correspond pas au state, et un lancement rejoué. Un lancement valide sert de témoin.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose";

const { mockPrisma, jwksHolder } = vi.hoisted(() => ({
    mockPrisma: {
        lmsIdentity: { findUnique: vi.fn(), create: vi.fn(), delete: vi.fn(), count: vi.fn() },
        user: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
        ltiResourceLink: { findUnique: vi.fn(), create: vi.fn() },
        project: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
        invitation: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    },
    jwksHolder: { keys: [] as JWK[] },
}));
vi.mock("@/lib/prisma", () => ({ default: mockPrisma }));
vi.mock("@/lib/synapse-notify", () => ({ notifySynapseAccessRevoked: vi.fn() }));
vi.mock("@/services/cache-service", () => ({ cacheService: { del: vi.fn() } }));
// Le JWKS « distant » de la plateforme est servi localement par le test
vi.mock("jose", async (importOriginal) => {
    const jose = await importOriginal<typeof import("jose")>();
    return {
        ...jose,
        createRemoteJWKSet: () => (header: never, token: never) =>
            jose.createLocalJWKSet({ keys: jwksHolder.keys })(header, token),
    };
});

import { POST } from "@/app/api/lti/launch/route";
import { createLaunchState } from "@/lib/lti";

const ISSUER = "https://moodle.ecole.test";
const CLIENT_ID = "client-xccm2";
const DEPLOYMENT = "1";
const CLAIM = "https://purl.imsglobal.org/spec/lti/claim";

let platformKey: CryptoKey;
let attackerKey: CryptoKey;

beforeAll(async () => {
    process.env.LTI_PLATFORM_ISSUER = ISSUER;
    process.env.LTI_CLIENT_ID = CLIENT_ID;
    process.env.LTI_DEPLOYMENT_ID = DEPLOYMENT;
    process.env.LTI_AUTH_LOGIN_URL = `${ISSUER}/mod/lti/auth.php`;
    process.env.LTI_KEYSET_URL = `${ISSUER}/mod/lti/certs.php`;
    const platform = await generateKeyPair("RS256", { extractable: true });
    const attacker = await generateKeyPair("RS256", { extractable: true });
    platformKey = platform.privateKey;
    attackerKey = attacker.privateKey;
    jwksHolder.keys = [{ ...(await exportJWK(platform.publicKey)), kid: "plateforme", alg: "RS256" }];
});

let nonceCounter = 0;

async function launch(overrides: {
    key?: CryptoKey;
    kid?: string;
    iss?: string;
    aud?: string;
    nonce?: string;
    stateNonce?: string;
    claims?: Record<string, unknown>;
} = {}) {
    const nonce = overrides.nonce ?? `nonce-${++nonceCounter}-${Date.now()}`;
    const idToken = await new SignJWT({
        nonce,
        email: "eleve@ecole.test",
        given_name: "Ada",
        family_name: "Lovelace",
        [`${CLAIM}/version`]: "1.3.0",
        [`${CLAIM}/message_type`]: "LtiResourceLinkRequest",
        [`${CLAIM}/deployment_id`]: DEPLOYMENT,
        [`${CLAIM}/roles`]: ["http://purl.imsglobal.org/vocab/lis/v2/membership#Learner"],
        [`${CLAIM}/resource_link`]: { id: "rl-1", title: "Cours" },
        ...overrides.claims,
    })
        .setProtectedHeader({ alg: "RS256", kid: overrides.kid ?? "plateforme" })
        .setIssuer(overrides.iss ?? ISSUER)
        .setAudience(overrides.aud ?? CLIENT_ID)
        .setSubject("moodle-user-42")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(overrides.key ?? platformKey);
    const state = await createLaunchState(overrides.stateNonce ?? nonce);
    const body = new URLSearchParams({ id_token: idToken, state });
    const req = new NextRequest("http://localhost:3001/api/lti/launch", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
    });
    return { res: await POST(req), nonce };
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Élève déjà lié à la plateforme, activité déjà initialisée par l'enseignant
    mockPrisma.lmsIdentity.findUnique.mockResolvedValue({ id: "li1", issuer: ISSUER, subject: "moodle-user-42", user_id: "u-eleve" });
    mockPrisma.user.findUnique.mockResolvedValue({
        user_id: "u-eleve", email: "eleve@ecole.test", firstname: "Ada", lastname: "Lovelace",
        role: "user", password: null, org: "lti", occupation: null, created_at: new Date(),
    });
    mockPrisma.ltiResourceLink.findUnique.mockResolvedValue({ project_id: "p1" });
    mockPrisma.project.findUnique.mockResolvedValue({ pr_id: "p1", pr_name: "Cours", owner_id: "u-prof" });
    mockPrisma.invitation.findUnique.mockResolvedValue(null);
});

describe("POST /api/lti/launch — témoin", () => {
    it("accepte un lancement valide et ouvre le lecteur de l'élève", async () => {
        const { res } = await launch();
        expect(res.status).toBe(303);
        expect(res.headers.get("location")).toContain("/embed/reader");
    });
});

describe("POST /api/lti/launch — refus", () => {
    async function expectRefused(res: Response, status = 401) {
        expect(res.status).toBe(status);
        expect(res.headers.get("location")).toBeNull();
        expect(mockPrisma.user.create).not.toHaveBeenCalled();
        expect(mockPrisma.invitation.create).not.toHaveBeenCalled();
    }

    it("refuse un id_token signé par une autre clé que celle de la plateforme", async () => {
        const { res } = await launch({ key: attackerKey });
        await expectRefused(res);
    });

    it("refuse un id_token signé par une autre clé qui reprend le kid de la plateforme", async () => {
        const { res } = await launch({ key: attackerKey, kid: "plateforme" });
        await expectRefused(res);
    });

    it("refuse un id_token dont la signature a été altérée", async () => {
        const nonce = `nonce-altere-${Date.now()}`;
        const valid = await new SignJWT({ nonce })
            .setProtectedHeader({ alg: "RS256", kid: "plateforme" })
            .setIssuer(ISSUER).setAudience(CLIENT_ID).setExpirationTime("5m")
            .sign(platformKey);
        const [h, , s] = valid.split(".");
        const forgedPayload = Buffer.from(JSON.stringify({ nonce, iss: ISSUER, aud: CLIENT_ID, email: "prof@ecole.test" })).toString("base64url");
        const body = new URLSearchParams({ id_token: `${h}.${forgedPayload}.${s}`, state: await createLaunchState(nonce) });
        const res = await POST(new NextRequest("http://localhost:3001/api/lti/launch", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString(),
        }));
        await expectRefused(res);
    });

    /** Envoie un id_token fabriqué à la main avec un state valide pour son nonce. */
    async function launchRaw(idToken: string, nonce: string) {
        const body = new URLSearchParams({ id_token: idToken, state: await createLaunchState(nonce) });
        return POST(new NextRequest("http://localhost:3001/api/lti/launch", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString(),
        }));
    }
    const claimsFor = (nonce: string) => ({
        nonce, iss: ISSUER, aud: CLIENT_ID, sub: "moodle-user-42", email: "prof@ecole.test",
        exp: Math.floor(Date.now() / 1000) + 300,
        [`${CLAIM}/version`]: "1.3.0",
        [`${CLAIM}/message_type`]: "LtiResourceLinkRequest",
        [`${CLAIM}/deployment_id`]: DEPLOYMENT,
        [`${CLAIM}/roles`]: ["http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor"],
        [`${CLAIM}/resource_link`]: { id: "rl-1" },
    });

    it("refuse un id_token HS256 (secret symétrique au lieu de la clé de la plateforme)", async () => {
        const nonce = `nonce-hs256-${Date.now()}`;
        // Attaque classique : signer en HMAC avec la clé publique (connue de tous) comme secret
        const secret = new TextEncoder().encode(JSON.stringify(jwksHolder.keys[0]));
        const token = await new SignJWT(claimsFor(nonce))
            .setProtectedHeader({ alg: "HS256", kid: "plateforme" })
            .sign(secret);
        await expectRefused(await launchRaw(token, nonce));
    });

    it("refuse un id_token non signé (alg: none)", async () => {
        const nonce = `nonce-none-${Date.now()}`;
        const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
        const token = `${b64({ alg: "none", typ: "JWT", kid: "plateforme" })}.${b64(claimsFor(nonce))}.`;
        await expectRefused(await launchRaw(token, nonce));
    });

    it("refuse un mauvais émetteur (iss)", async () => {
        const { res } = await launch({ iss: "https://autre-moodle.test" });
        await expectRefused(res);
    });

    it("refuse un mauvais destinataire (aud)", async () => {
        const { res } = await launch({ aud: "un-autre-outil" });
        await expectRefused(res);
    });

    it("refuse un nonce qui ne correspond pas au state", async () => {
        const { res } = await launch({ nonce: "nonce-a", stateNonce: "nonce-b" });
        await expectRefused(res);
    });

    it("refuse un lancement rejoué (même nonce)", async () => {
        const nonce = `nonce-rejoue-${Date.now()}`;
        const first = await launch({ nonce });
        expect(first.res.status).toBe(303);
        vi.clearAllMocks();
        const replay = await launch({ nonce });
        await expectRefused(replay.res);
        expect(await replay.res.text()).toMatch(/déjà été utilisé/);
    });

    it("refuse un state falsifié", async () => {
        const nonce = `nonce-state-${Date.now()}`;
        const idToken = await new SignJWT({ nonce })
            .setProtectedHeader({ alg: "RS256", kid: "plateforme" })
            .setIssuer(ISSUER).setAudience(CLIENT_ID).setExpirationTime("5m")
            .sign(platformKey);
        const body = new URLSearchParams({ id_token: idToken, state: "pas.un.state" });
        const res = await POST(new NextRequest("http://localhost:3001/api/lti/launch", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString(),
        }));
        await expectRefused(res);
    });

    it("refuse un déploiement non autorisé (403)", async () => {
        const { res } = await launch({ claims: { [`${CLAIM}/deployment_id`]: "999" } });
        await expectRefused(res, 403);
    });
});
