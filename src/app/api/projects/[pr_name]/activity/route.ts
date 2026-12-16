/**
 * @openapi
 * /api/projects/{pr_name}/activity:
 *   get:
 *     tags:
 *       - Versions
 *     summary: Journal d'activité du projet (qui a fait quoi)
 *     description: |
 *       Fusionne, du plus récent au plus ancien : les modifications de notions (auteur, mots ajoutés / supprimés),
 *       les versions enregistrées, les commentaires et l'arrivée des collaborateurs.
 *       Accessible au propriétaire et aux collaborateurs ayant accepté l'invitation.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pr_name
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: author
 *         description: Limiter à un auteur (user_id)
 *         schema: { type: string }
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [notion_edit, version, comment, member_joined] }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 500, default: 150 }
 *     responses:
 *       200: { description: Journal d'activité }
 *       401: { description: Non authentifié }
 *       404: { description: Projet non trouvé }
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { successResponse, errorResponse, notFoundResponse, serverErrorResponse } from "@/utils/api-response";
import { summarizeWordDiff } from "@/lib/word-diff";

type RouteParams = { params: Promise<{ pr_name: string }> };

const userSelect = { user_id: true, firstname: true, lastname: true, profile_picture: true } as const;

export type ActivityEventType = "notion_edit" | "version" | "comment" | "member_joined";

function parseDate(value: string | null): Date | undefined {
    if (!value) return undefined;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? undefined : d;
}

export async function GET(request: NextRequest, context: RouteParams) {
    try {
        const userId = request.headers.get("x-user-id");
        if (!userId) return errorResponse("Non authentifié", undefined, 401);

        const { pr_name: encodedPrName } = await context.params;
        const pr_name = decodeURIComponent(encodedPrName).trim();

        const projects = await prisma.project.findMany({
            where: {
                pr_name,
                OR: [
                    { owner_id: userId },
                    { invitations: { some: { guest_id: userId, invitation_state: "Accepted" } } },
                ],
            },
            select: { pr_id: true, owner_id: true },
        });
        const project = projects.find((p) => p.owner_id === userId) || projects[0];
        if (!project) return notFoundResponse("Projet non trouvé");

        const url = request.nextUrl;
        const from = parseDate(url.searchParams.get("from"));
        const to = parseDate(url.searchParams.get("to"));
        const author = url.searchParams.get("author") || undefined;
        const type = url.searchParams.get("type") as ActivityEventType | null;
        const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "150", 10) || 150, 1), 500);
        const createdAt = from || to ? { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } : undefined;
        const wants = (t: ActivityEventType) => !type || type === t;

        // ── Arbre du projet : chemin lisible de chaque granule ──
        const parts = await prisma.part.findMany({
            where: { parent_pr: project.pr_id },
            select: {
                part_id: true,
                part_title: true,
                chapters: {
                    select: {
                        chapter_id: true,
                        chapter_title: true,
                        paragraphs: {
                            select: {
                                para_id: true,
                                para_name: true,
                                notions: { select: { notion_id: true, notion_name: true } },
                            },
                        },
                    },
                },
            },
        });
        const paths = new Map<string, { type: string; name: string; path: string }>();
        for (const part of parts) {
            paths.set(part.part_id, { type: "part", name: part.part_title, path: part.part_title });
            for (const chapter of part.chapters) {
                const cPath = `${part.part_title} › ${chapter.chapter_title}`;
                paths.set(chapter.chapter_id, { type: "chapter", name: chapter.chapter_title, path: cPath });
                for (const para of chapter.paragraphs) {
                    const pPath = `${cPath} › ${para.para_name}`;
                    paths.set(para.para_id, { type: "paragraph", name: para.para_name, path: pPath });
                    for (const notion of para.notions) {
                        paths.set(notion.notion_id, { type: "notion", name: notion.notion_name, path: `${pPath} › ${notion.notion_name}` });
                    }
                }
            }
        }
        const notionIds = [...paths.entries()].filter(([, v]) => v.type === "notion").map(([id]) => id);

        const events: Array<Record<string, unknown> & { at: Date }> = [];

        if (wants("notion_edit") && notionIds.length > 0) {
            const edits = await prisma.granuleRevision.findMany({
                where: { notion_id: { in: notionIds }, ...(createdAt ? { created_at: createdAt } : {}), ...(author ? { author_id: author } : {}) },
                orderBy: { created_at: "desc" },
                take: limit,
                include: { author: { select: userSelect } },
            });
            for (const e of edits) {
                const summary = summarizeWordDiff(e.content_before, e.content_after);
                const target = paths.get(e.notion_id);
                events.push({
                    id: `edit-${e.id}`,
                    type: "notion_edit",
                    at: e.created_at,
                    author: e.author,
                    granule: { type: "notion", id: e.notion_id, name: target?.name ?? "Notion", path: target?.path ?? "" },
                    revision_id: e.id,
                    ...summary,
                });
            }
        }

        if (wants("version")) {
            const versions = await prisma.projectRevision.findMany({
                where: { project_id: project.pr_id, ...(createdAt ? { created_at: createdAt } : {}), ...(author ? { creator_id: author } : {}) },
                orderBy: { created_at: "desc" },
                take: limit,
                select: { id: true, label: true, created_at: true, creator: { select: userSelect } },
            });
            for (const v of versions) {
                events.push({ id: `version-${v.id}`, type: "version", at: v.created_at, author: v.creator, version: { id: v.id, label: v.label } });
            }
        }

        if (wants("comment")) {
            const comments = await prisma.comment.findMany({
                where: { pr_id: project.pr_id, ...(createdAt ? { created_at: createdAt } : {}), ...(author ? { author_id: author } : {}) },
                orderBy: { created_at: "desc" },
                take: limit,
                select: {
                    comment_id: true,
                    content: true,
                    status: true,
                    created_at: true,
                    granule_type: true,
                    granule_id: true,
                    anchor_text: true,
                    parent_comment_id: true,
                    author: { select: userSelect },
                },
            });
            for (const c of comments) {
                const target = c.granule_id ? paths.get(c.granule_id) : undefined;
                events.push({
                    id: `comment-${c.comment_id}`,
                    type: "comment",
                    at: c.created_at,
                    author: c.author,
                    comment: {
                        id: c.comment_id,
                        excerpt: c.content.length > 140 ? `${c.content.slice(0, 140)}…` : c.content,
                        status: c.status,
                        is_reply: !!c.parent_comment_id,
                        anchor_text: c.anchor_text,
                    },
                    granule: target ? { type: target.type, id: c.granule_id, name: target.name, path: target.path } : null,
                });
            }
        }

        if (wants("member_joined")) {
            const members = await prisma.invitation.findMany({
                where: {
                    pr_id: project.pr_id,
                    invitation_state: "Accepted",
                    ...(createdAt ? { response_at: createdAt } : {}),
                    ...(author ? { guest_id: author } : {}),
                },
                select: { id: true, role: true, response_at: true, invited_at: true, guest: { select: userSelect } },
            });
            for (const m of members) {
                events.push({ id: `member-${m.id}`, type: "member_joined", at: m.response_at ?? m.invited_at, author: m.guest, role: m.role });
            }
        }

        events.sort((a, b) => b.at.getTime() - a.at.getTime());

        // Contributeurs (pour les filtres) : propriétaire + collaborateurs acceptés
        const [owner, invitees] = await Promise.all([
            prisma.user.findUnique({ where: { user_id: project.owner_id }, select: userSelect }),
            prisma.invitation.findMany({
                where: { pr_id: project.pr_id, invitation_state: "Accepted" },
                select: { role: true, guest: { select: userSelect } },
            }),
        ]);
        const contributors = [
            ...(owner ? [{ ...owner, role: "OWNER" }] : []),
            ...invitees.map((i) => ({ ...i.guest, role: i.role })),
        ];

        return successResponse("Journal d'activité", {
            events: events.slice(0, limit).map((e) => ({ ...e, at: e.at.toISOString() })),
            contributors,
        });
    } catch (err) {
        console.error("[activity GET]", err);
        return serverErrorResponse("Erreur serveur");
    }
}
