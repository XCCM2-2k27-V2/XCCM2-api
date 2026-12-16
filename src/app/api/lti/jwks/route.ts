import { NextResponse } from "next/server";
import { getToolPublicJwk } from "@/lib/lti";

/**
 * @openapi
 * /api/lti/jwks:
 *   get:
 *     tags:
 *       - LTI
 *     summary: Clé publique de l'outil XCCM2 (JWKS) pour la plateforme LTI
 *     responses:
 *       200:
 *         description: JSON Web Key Set
 */
export async function GET() {
    const { jwk } = await getToolPublicJwk();
    return NextResponse.json({ keys: [jwk] });
}
