import { Server } from '@hocuspocus/server';
import prisma from '../lib/prisma.js';
import 'dotenv/config';
import * as Y from 'yjs';
import { jwtVerify } from 'jose';
import {
    loadYdocFromGranule,
    ydocToHtml,
    isYDocEffectivelyEmpty,
    hasSubstantialHtml,
} from '../lib/ydoc-seed.js';
import { recordNotionEdit } from '../lib/granule-history.js';
import { indexNotionSafe } from '../lib/ai/retrieval.js';
import { sanitizeRichContent } from '../lib/sanitize-rich-content.js';
import { SYNAPSE_INTERNAL_SCOPE, SYNAPSE_RESTORE_PATH, SYNAPSE_REVOKE_PATH, type RestoredDocument } from '../lib/synapse-notify.js';
import type { IncomingMessage } from 'node:http';

/**
 * Synapse Server - Hocuspocus implementation for real-time collaboration
 *
 * Supported document types:
 *   notion-{id}    → Notion content
 *   part-{id}      → Part intro
 *   chapter-{id}   → Chapter intro
 *   paragraph-{id} → Paragraph intro
 *
 * Storage: binary Y.Doc state (Y.encodeStateAsUpdate / Y.applyUpdate)
 * + HTML miroir (notion_content / part_intro / …) pour que la Mind Map
 * et le rechargement après déconnexion restent cohérents.
 */
const PORT = process.env.PORT || process.env.SYNAPSE_PORT || 1234;
type CollaborationRole = 'OWNER' | 'EDITOR' | 'COMMENTATOR' | 'VIEWER';

async function getCollaborationRoleForDocument(documentName: string, userId: string): Promise<CollaborationRole | null> {
    const resolveRole = (ownerId: string, invitationRole?: string): CollaborationRole | null => {
        if (ownerId === userId) return 'OWNER';
        if (!invitationRole) return null;
        if (invitationRole === 'EDITOR' || invitationRole === 'COMMENTATOR' || invitationRole === 'VIEWER') {
            return invitationRole;
        }
        return null;
    };

    if (documentName.startsWith('part-')) {
        const partId = documentName.replace('part-', '');
        const part = await prisma.part.findUnique({
            where: { part_id: partId },
            select: {
                project: {
                    select: {
                        owner_id: true,
                        invitations: {
                            where: { guest_id: userId, invitation_state: 'Accepted' },
                            select: { role: true },
                            take: 1,
                        },
                    },
                },
            },
        });
        if (!part?.project) return null;
        return resolveRole(part.project.owner_id, part.project.invitations[0]?.role);
    }

    if (documentName.startsWith('chapter-')) {
        const chapterId = documentName.replace('chapter-', '');
        const chapter = await prisma.chapter.findUnique({
            where: { chapter_id: chapterId },
            select: {
                part: {
                    select: {
                        project: {
                            select: {
                                owner_id: true,
                                invitations: {
                                    where: { guest_id: userId, invitation_state: 'Accepted' },
                                    select: { role: true },
                                    take: 1,
                                },
                            },
                        },
                    },
                },
            },
        });
        if (!chapter?.part?.project) return null;
        return resolveRole(chapter.part.project.owner_id, chapter.part.project.invitations[0]?.role);
    }

    if (documentName.startsWith('paragraph-')) {
        const paragraphId = documentName.replace('paragraph-', '');
        const paragraph = await prisma.paragraph.findUnique({
            where: { para_id: paragraphId },
            select: {
                chapter: {
                    select: {
                        part: {
                            select: {
                                project: {
                                    select: {
                                        owner_id: true,
                                        invitations: {
                                            where: { guest_id: userId, invitation_state: 'Accepted' },
                                            select: { role: true },
                                            take: 1,
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        });
        if (!paragraph?.chapter?.part?.project) return null;
        return resolveRole(paragraph.chapter.part.project.owner_id, paragraph.chapter.part.project.invitations[0]?.role);
    }

    if (documentName.startsWith('notion-')) {
        const notionId = documentName.replace('notion-', '');
        const notion = await prisma.notion.findUnique({
            where: { notion_id: notionId },
            select: {
                paragraph: {
                    select: {
                        chapter: {
                            select: {
                                part: {
                                    select: {
                                        project: {
                                            select: {
                                                owner_id: true,
                                                invitations: {
                                                    where: { guest_id: userId, invitation_state: 'Accepted' },
                                                    select: { role: true },
                                                    take: 1,
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        });
        if (!notion?.paragraph?.chapter?.part?.project) return null;
        return resolveRole(
            notion.paragraph.chapter.part.project.owner_id,
            notion.paragraph.chapter.part.project.invitations[0]?.role
        );
    }

    return null;
}

// Startup env check
console.log('[Synapse] ENV check:', {
    JWT_SECRET: process.env.JWT_SECRET ? `SET (${process.env.JWT_SECRET.length} chars)` : 'MISSING',
    DATABASE_URL: process.env.DATABASE_URL ? 'SET' : 'MISSING',
    NODE_ENV: process.env.NODE_ENV ?? 'undefined',
    PORT: process.env.PORT ?? 'undefined (using fallback)',
});

// Module 8 : auteurs des modifications reçues depuis le dernier enregistrement de chaque document,
// pour attribuer l'historique (« qui a fait quoi ») à la bonne personne.
const pendingEditors = new Map<string, Map<string, number>>();

function takeMainEditor(documentName: string): string | null {
    const editors = pendingEditors.get(documentName);
    pendingEditors.delete(documentName);
    if (!editors || editors.size === 0) return null;
    // Plusieurs personnes dans la même fenêtre d'enregistrement : la plus active est retenue.
    return [...editors.entries()].sort((a, b) => b[1] - a[1])[0][0];
}


/** Origine des modifications faites par le serveur lors d'une restauration (pas d'auteur). */
const RESTORE_ORIGIN = 'xccm-restore';

function readJsonBody(request: IncomingMessage, maxBytes = 20 * 1024 * 1024): Promise<unknown> {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) {
                reject(new Error('Corps trop volumineux'));
                request.destroy();
                return;
            }
            chunks.push(chunk);
        });
        request.on('end', () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
            } catch (error) {
                reject(error);
            }
        });
        request.on('error', reject);
    });
}

/**
 * Module 8 : remplace le contenu d'un document ouvert par la version restaurée.
 * Les éditeurs connectés reçoivent la mise à jour en direct, et le prochain
 * enregistrement de Synapse sauvegarde la version restaurée (et non l'ancienne).
 */
function replaceDocumentContent(document: Y.Doc, html: string): void {
    const restored = loadYdocFromGranule(null, html || '<p></p>');
    document.transact(() => {
        const fragment = document.getXmlFragment('prosemirror');
        fragment.delete(0, fragment.length);
    }, RESTORE_ORIGIN);
    Y.applyUpdate(document, Y.encodeStateAsUpdate(restored), RESTORE_ORIGIN);
    restored.destroy();
}

const server = new Server({
    port: Number(PORT),
    address: '0.0.0.0',

    // Debounce géré par Hocuspocus (on attend la fin du store avant unload)
    debounce: 2000,
    maxDebounce: 10000,

    async onAuthenticate(data) {
        const { token } = data;

        if (!token) {
            console.warn('[Synapse] ❌ Connexion refusée: pas de token');
            throw new Error('Authentication requise');
        }

        try {
            const JWT_SECRET = process.env.JWT_SECRET;
            if (!JWT_SECRET) {
                console.error('[Synapse] ❌ JWT_SECRET non configuré');
                throw new Error('Configuration serveur invalide');
            }

            const secret = new TextEncoder().encode(JWT_SECRET);
            const { payload } = await jwtVerify(token, secret);

            const userId = payload.userId as string;

            if (!userId) {
                throw new Error('Token invalide: userId manquant');
            }
            const role = await getCollaborationRoleForDocument(data.documentName, userId);
            if (!role) {
                throw new Error('Aucun accès à ce document');
            }
            // Module 8 : lecteurs et commentateurs reçoivent les mises à jour
            // mais Hocuspocus rejette toute modification venant de leur connexion.
            if (role === 'VIEWER' || role === 'COMMENTATOR') {
                data.connectionConfig.readOnly = true;
            }

            const user = await prisma.user.findUnique({
                where: { user_id: userId },
                select: {
                    user_id: true,
                    firstname: true,
                    lastname: true,
                    email: true,
                },
            });

            if (!user) {
                console.warn(`[Synapse] ❌ Utilisateur ${userId} non trouvé`);
                throw new Error('Utilisateur non trouvé');
            }

            console.log(`[Synapse] ✅ Authentification réussie: ${user.firstname} ${user.lastname}`);

            return {
                user: {
                    id: user.user_id,
                    name: `${user.firstname} ${user.lastname}`,
                    email: user.email,
                    collaborationRole: role,
                },
            };
        } catch (error) {
            console.error('[Synapse] ❌ Erreur d\'authentification:', error);
            throw new Error('Authentication échouée');
        }
    },

    async onChange(data) {
        const userId = (data.context as { user?: { id?: string } } | undefined)?.user?.id;
        if (!userId || !data.documentName.startsWith('notion-')) return;
        const editors = pendingEditors.get(data.documentName) ?? new Map<string, number>();
        editors.set(userId, (editors.get(userId) ?? 0) + 1);
        pendingEditors.set(data.documentName, editors);
    },

    async onLoadDocument(data) {
        const { documentName } = data;
        console.log(`[Synapse] Loading document: ${documentName}`);

        try {
            if (documentName.startsWith('notion-')) {
                const notionId = documentName.replace('notion-', '');
                const notion = await prisma.notion.findUnique({
                    where: { notion_id: notionId },
                    select: { notion_ydoc: true, notion_content: true },
                });
                return loadYdocFromGranule(
                    notion?.notion_ydoc as Buffer | null,
                    notion?.notion_content
                );

            } else if (documentName.startsWith('part-')) {
                const partId = documentName.replace('part-', '');
                const part = await prisma.part.findUnique({
                    where: { part_id: partId },
                    select: { part_ydoc: true, part_intro: true },
                });
                return loadYdocFromGranule(
                    (part as { part_ydoc?: Buffer | null })?.part_ydoc as Buffer | null,
                    part?.part_intro
                );

            } else if (documentName.startsWith('chapter-')) {
                const chapterId = documentName.replace('chapter-', '');
                const chapter = await prisma.chapter.findUnique({
                    where: { chapter_id: chapterId },
                    select: { chapter_ydoc: true, chapter_intro: true } as { chapter_ydoc: true; chapter_intro: true },
                });
                return loadYdocFromGranule(
                    (chapter as { chapter_ydoc?: Buffer | null })?.chapter_ydoc as Buffer | null,
                    (chapter as { chapter_intro?: string | null })?.chapter_intro
                );

            } else if (documentName.startsWith('paragraph-')) {
                const paragraphId = documentName.replace('paragraph-', '');
                const paragraph = await prisma.paragraph.findUnique({
                    where: { para_id: paragraphId },
                    select: { para_ydoc: true, para_intro: true } as { para_ydoc: true; para_intro: true },
                });
                return loadYdocFromGranule(
                    (paragraph as { para_ydoc?: Buffer | null })?.para_ydoc as Buffer | null,
                    (paragraph as { para_intro?: string | null })?.para_intro
                );
            }
        } catch (error) {
            console.error(`[Synapse] Error loading document ${documentName}:`, error);
        }

        return new Y.Doc();
    },

    async onStoreDocument(data) {
        const { documentName, document } = data;
        console.log(`[Synapse] Storing document: ${documentName}`);

        try {
            const ydocBinary = Buffer.from(Y.encodeStateAsUpdate(document));
            // Miroir HTML : même source que la Mind Map / auto-save REST
            const htmlRaw = ydocToHtml(document);
            const html = htmlRaw != null ? sanitizeRichContent(htmlRaw) : null;
            const ydocEmpty = isYDocEffectivelyEmpty(document);

            if (documentName.startsWith('notion-')) {
                const notionId = documentName.replace('notion-', '');
                const existing = await prisma.notion.findUnique({
                    where: { notion_id: notionId },
                    select: { notion_content: true },
                });
                // Ne pas écraser un HTML/restore substantiel avec un CRDT vide
                // (race déconnexion après restore, ou éditeur monté avant sync).
                if (ydocEmpty && hasSubstantialHtml(existing?.notion_content)) {
                    console.log(`[Synapse] Skip empty ydoc over substantial HTML: ${documentName}`);
                    pendingEditors.delete(documentName);
                    return;
                }
                await prisma.notion.update({
                    where: { notion_id: notionId },
                    data: {
                        notion_ydoc: ydocBinary,
                        ...(html != null ? { notion_content: html } : {}),
                    } as any,
                });
                // Historique (Module 8) : non bloquant, une erreur ici ne doit pas faire échouer l'enregistrement
                const editorId = takeMainEditor(documentName);
                if (editorId && html != null && existing) {
                    recordNotionEdit(prisma, {
                        notionId,
                        authorId: editorId,
                        before: existing.notion_content ?? '',
                        after: html,
                    }).catch((err) => console.error(`[Synapse] Historique non enregistré pour ${documentName}:`, err));
                }
                await indexNotionSafe(notionId);
            } else if (documentName.startsWith('part-')) {
                const partId = documentName.replace('part-', '');
                if (ydocEmpty) {
                    const existing = await prisma.part.findUnique({
                        where: { part_id: partId },
                        select: { part_intro: true },
                    });
                    if (hasSubstantialHtml(existing?.part_intro)) {
                        console.log(`[Synapse] Skip empty ydoc over substantial HTML: ${documentName}`);
                        return;
                    }
                }
                await prisma.part.update({
                    where: { part_id: partId },
                    data: {
                        part_ydoc: ydocBinary,
                        ...(html != null ? { part_intro: html } : {}),
                    } as any,
                });
            } else if (documentName.startsWith('chapter-')) {
                const chapterId = documentName.replace('chapter-', '');
                await prisma.chapter.update({
                    where: { chapter_id: chapterId },
                    data: {
                        chapter_ydoc: ydocBinary,
                        ...(html != null ? { chapter_intro: html } : {}),
                    } as any,
                });
            } else if (documentName.startsWith('paragraph-')) {
                const paragraphId = documentName.replace('paragraph-', '');
                await prisma.paragraph.update({
                    where: { para_id: paragraphId },
                    data: {
                        para_ydoc: ydocBinary,
                        ...(html != null ? { para_intro: html } : {}),
                    } as any,
                });
            }

            console.log(`[Synapse] ✅ Stored ${documentName}`);
        } catch (error) {
            // Le granule a été supprimé ou recréé (restauration de version, suppression,
            // réinitialisation) pendant qu'un éditeur l'avait ouvert : rien à enregistrer.
            if ((error as { code?: string })?.code === 'P2025') {
                console.warn(`[Synapse] ⚠️ ${documentName} n'existe plus, enregistrement ignoré.`);
                return;
            }
            // Ne pas relancer : l'erreur ne serait pas interceptée et arrêterait
            // le serveur de collaboration pour tous les utilisateurs.
            console.error(`[Synapse] Error storing document ${documentName}:`, error);
        }
    },

    // Module 8 : annonces de l'API (restauration de version, retrait d'un collaborateur)
    async onRequest({ request, response, instance }) {
        const path = request.url?.split('?')[0];
        if (request.method !== 'POST' || (path !== SYNAPSE_RESTORE_PATH && path !== SYNAPSE_REVOKE_PATH)) return;
        const reply = (status: number, body: Record<string, unknown>) => {
            response.writeHead(status, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify(body));
        };
        try {
            const secret = process.env.JWT_SECRET;
            const token = (request.headers.authorization || '').replace(/^Bearer\s+/i, '');
            if (!secret || !token) {
                reply(401, { success: false });
                throw null;
            }
            const { payload } = await jwtVerify(token, new TextEncoder().encode(secret));
            if (payload.scope !== SYNAPSE_INTERNAL_SCOPE) {
                reply(403, { success: false });
                throw null;
            }

            if (path === SYNAPSE_RESTORE_PATH) {
                const body = (await readJsonBody(request)) as { documents?: RestoredDocument[] };
                let replaced = 0;
                for (const doc of body.documents ?? []) {
                    const open = instance.documents.get(doc.name);
                    if (!open) continue; // document fermé : il sera rechargé depuis la base
                    replaceDocumentContent(open, sanitizeRichContent(doc.html ?? ''));
                    pendingEditors.delete(doc.name);
                    replaced++;
                }
                console.log(`[Synapse] Restauration annoncée : ${replaced} document(s) ouvert(s) mis à jour`);
                reply(200, { success: true, replaced });
            } else {
                // Retrait d'un collaborateur : ses connexions sont fermées ; à la reconnexion,
                // onAuthenticate refuse les documents du projet dont il a été retiré.
                const body = (await readJsonBody(request)) as { userId?: string };
                let closed = 0;
                if (body.userId) {
                    for (const document of instance.documents.values()) {
                        for (const connection of document.getConnections()) {
                            const user = (connection.context as { user?: { id?: string } } | undefined)?.user;
                            if (user?.id === body.userId) {
                                connection.close();
                                closed++;
                            }
                        }
                    }
                }
                console.log(`[Synapse] Accès retiré : ${closed} connexion(s) fermée(s)`);
                reply(200, { success: true, closed });
            }
        } catch (error) {
            if (error !== null) {
                console.error('[Synapse] Annonce refusée :', error);
                if (!response.headersSent) reply(401, { success: false });
            }
        }
        // Réponse envoyée : empêcher la réponse par défaut de Hocuspocus
        throw null;
    },

    async onConnect() {
        console.log('[Synapse] 🚀 New connection established');
    },

    async onDisconnect() {
        console.log('[Synapse] 👋 Connection closed');
    },
});

server.listen();
console.log(`[Synapse] 🛰️ Collaboration server running on ws://0.0.0.0:${PORT}`);
