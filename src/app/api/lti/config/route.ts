import { NextRequest, NextResponse } from "next/server";
import { getLtiConfig, toolBaseUrl } from "@/lib/lti";

/**
 * @openapi
 * /api/lti/config:
 *   get:
 *     tags:
 *       - LTI
 *     summary: URLs à saisir dans la plateforme pour déclarer XCCM2 comme outil LTI 1.3
 *     responses:
 *       200:
 *         description: Paramètres de configuration de l'outil
 */
export async function GET(request: NextRequest) {
    const base = toolBaseUrl(request.url);
    const config = getLtiConfig();
    return NextResponse.json({
        tool: {
            name: "XCCM2",
            lti_version: "1.3.0",
            tool_url: `${base}/api/lti/launch`,
            initiate_login_url: `${base}/api/lti/login`,
            redirection_uris: [`${base}/api/lti/launch`],
            public_keyset_url: `${base}/api/lti/jwks`,
            custom_parameters: {
                project_name: "Nom du projet XCCM2 (optionnel)",
                student_access: "viewer | commentator | editor (optionnel)",
            },
        },
        platform_configured: !!config,
        platform: config ? { issuer: config.issuer, client_id: config.clientId, deployments: config.deploymentIds } : null,
    });
}
