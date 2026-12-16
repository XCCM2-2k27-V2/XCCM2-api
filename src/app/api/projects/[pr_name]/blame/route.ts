/**
 * GET /api/projects/[pr_name]/blame
 *
 * « Qui a fait quoi » (équivalent de git blame) :
 *  - blame[notion_id] : dernier éditeur et date (author, modified_at), plus (module 8)
 *    le créateur de la notion (created_by) et toutes les personnes qui l'ont modifiée
 *    ensuite (contributors : nombre de modifications et date de la dernière) ;
 *  - project : auteur initial du cours (propriétaire) et personnes qui l'ont modifié ensuite.
 *
 * Réponse : { blame: { [notion_id]: { author, modified_at, created_by, contributors } }, project }
 */

import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import {
    successResponse,
    errorResponse,
    notFoundResponse,
    serverErrorResponse,
} from "@/utils/api-response";

type RouteParams = { params: Promise<{ pr_name: string }> };

const USER_SELECT = { user_id: true, firstname: true, lastname: true, profile_picture: true } as const;

type PublicAuthor = { user_id: string; firstname: string; lastname: string; profile_picture: string | null };
type Contributor = { author: PublicAuthor; edits: number; last_modified_at: string };

/** Regroupe des révisions par auteur, de la plus récente à la plus ancienne. */
function contributorsOf(revisions: { author: PublicAuthor; created_at: Date }[]): Contributor[] {
    const byAuthor = new Map<string, Contributor>();
    for (const rev of revisions) {
        const existing = byAuthor.get(rev.author.user_id);
        if (existing) {
            existing.edits++;
            if (rev.created_at.toISOString() > existing.last_modified_at) {
                existing.last_modified_at = rev.created_at.toISOString();
            }
        } else {
            byAuthor.set(rev.author.user_id, {
                author: rev.author,
                edits: 1,
                last_modified_at: rev.created_at.toISOString(),
            });
        }
    }
    return [...byAuthor.values()].sort((a, b) => b.last_modified_at.localeCompare(a.last_modified_at));
}

export async function GET(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Non authentifié", undefined, 401);

        const { pr_name: encodedPrName } = await context.params;
        const pr_name = decodeURIComponent(encodedPrName).trim();

        const project = await prisma.project.findFirst({
            where: {
                pr_name,
                OR: [
                    { owner_id: userId },
                    { invitations: { some: { guest_id: userId, invitation_state: "Accepted" } } },
                ],
            },
            include: { owner: { select: USER_SELECT } },
        });
        if (!project) return notFoundResponse("Projet non trouvé");

        const [revisions, notions] = await Promise.all([
            prisma.granuleRevision.findMany({
                where: { project_id: project.pr_id },
                orderBy: { created_at: "desc" },
                select: { notion_id: true, created_at: true, author: { select: USER_SELECT } },
            }),
            prisma.notion.findMany({
                where: { paragraph: { chapter: { part: { parent_pr: project.pr_id } } } },
                select: { notion_id: true, owner: { select: USER_SELECT } },
            }),
        ]);

        const revisionsByNotion = new Map<string, typeof revisions>();
        for (const rev of revisions) {
            const list = revisionsByNotion.get(rev.notion_id) ?? [];
            list.push(rev);
            revisionsByNotion.set(rev.notion_id, list);
        }

        const blame: Record<string, {
            author: PublicAuthor | null;
            modified_at: string | null;
            created_by: PublicAuthor | null;
            contributors: Contributor[];
        }> = {};
        for (const notion of notions) {
            const list = revisionsByNotion.get(notion.notion_id) ?? [];
            const latest = list[0];
            blame[notion.notion_id] = {
                author: latest?.author ?? null,
                modified_at: latest ? latest.created_at.toISOString() : null,
                created_by: notion.owner ?? null,
                contributors: contributorsOf(list),
            };
        }

        return successResponse("Blame récupéré", {
            blame,
            project: {
                original_author: project.owner,
                /** Nom d'auteur saisi dans les informations du cours (peut différer du compte). */
                author_label: project.author ?? null,
                created_at: project.created_at.toISOString(),
                // Personnes qui ont modifié le cours après sa création (hors auteur initial)
                contributors: contributorsOf(revisions).filter((c) => c.author.user_id !== project.owner_id),
            },
        });
    } catch (err) {
        console.error("[blame GET]", err);
        return serverErrorResponse("Erreur serveur");
    }
}
