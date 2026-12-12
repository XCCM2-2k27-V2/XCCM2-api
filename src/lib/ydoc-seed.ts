import { TiptapTransformer } from '@hocuspocus/transformer';
import { generateHTML, generateJSON } from '@tiptap/html/server';
import * as Y from 'yjs';
import { getCachedServerExtensions } from './tiptap-schema';

/** Convertit du HTML en JSON ProseMirror avec le schéma serveur complet. */
export function htmlToTiptapJSON(html: string | null | undefined): Record<string, any> | null {
  if (html == null) return null;
  try {
    return generateJSON(html.length > 0 ? html : '<p></p>', getCachedServerExtensions());
  } catch (error) {
    console.warn('[ydoc-seed] htmlToTiptapJSON failed:', error);
    return null;
  }
}

/** Sérialise un JSON ProseMirror en HTML avec le schéma serveur complet. */
export function tiptapJSONToHtml(json: Record<string, any> | null | undefined): string | null {
  if (!json) return null;
  try {
    return generateHTML(json, getCachedServerExtensions());
  } catch (error) {
    console.warn('[ydoc-seed] tiptapJSONToHtml failed:', error);
    return null;
  }
}

export function hasSubstantialHtml(html: string | null | undefined): boolean {
  if (!html) return false;
  const stripped = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (stripped.length < 10) return false;
  const lower = stripped.toLowerCase();
  if (lower.includes('contenu à compléter') || lower.includes('contenu a completer')) return false;
  return true;
}

export function isEmptyEditorHtml(html: string | null | undefined): boolean {
  if (!html) return true;
  const stripped = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (stripped.length === 0) return true;
  const lower = stripped.toLowerCase();
  return lower.includes('contenu à compléter') || lower.includes('contenu a completer');
}

export function isYdocBufferEmpty(buf: Buffer | Uint8Array | null | undefined): boolean {
  return !buf || buf.length === 0;
}

export function isYDocEmpty(doc: Y.Doc): boolean {
  try {
    const fragment = doc.getXmlFragment('prosemirror');
    return fragment.length === 0;
  } catch {
    return doc.share.size === 0;
  }
}

/** Normalise les Bytes Prisma/Mongo (Buffer, Uint8Array, { type, data }, base64). */
export function toUint8Array(buf: unknown): Uint8Array | null {
  if (!buf) return null;
  if (buf instanceof Uint8Array) return buf.length > 0 ? buf : null;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(buf)) {
    return buf.length > 0 ? new Uint8Array(buf) : null;
  }
  if (typeof buf === 'object' && buf !== null && Array.isArray((buf as { data?: unknown }).data)) {
    const data = (buf as { data: number[] }).data;
    return data.length > 0 ? new Uint8Array(data) : null;
  }
  if (typeof buf === 'string' && buf.length > 0) {
    try {
      const decoded = Buffer.from(buf, 'base64');
      return decoded.length > 0 ? new Uint8Array(decoded) : null;
    } catch {
      return null;
    }
  }
  return null;
}

function textLength(html: string | null | undefined): number {
  if (!html) return 0;
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length;
}

/** HTML extrait d'un Y.Doc (avec le schéma serveur complet). */
export function ydocToHtml(doc: Y.Doc): string | null {
  try {
    const json = TiptapTransformer.fromYdoc(doc, 'prosemirror');
    return tiptapJSONToHtml(json);
  } catch (error) {
    console.warn('[ydoc-seed] ydocToHtml failed:', error);
    return null;
  }
}

/** True si le CRDT n'a pas de texte utile (ex. seul un <p></p> vide stocké). */
export function isYDocEffectivelyEmpty(doc: Y.Doc): boolean {
  if (isYDocEmpty(doc)) return true;
  const html = ydocToHtml(doc);
  return isEmptyEditorHtml(html);
}

/** Convertit du HTML TipTap en buffer Y.Doc (seed initial, restore, sync forcée). */
export function htmlToYdocBuffer(html: string | null | undefined): Buffer | null {
  if (html == null) return null;
  try {
    const json = htmlToTiptapJSON(html.length > 0 ? html : '<p></p>');
    if (!json) return null;
    const ydoc = TiptapTransformer.toYdoc(json, 'prosemirror', getCachedServerExtensions());
    return Buffer.from(Y.encodeStateAsUpdate(ydoc));
  } catch (error) {
    console.warn('[ydoc-seed] htmlToYdocBuffer failed:', error);
    return null;
  }
}

/**
 * Charge un Y.Doc pour la collab.
 * Priorité au HTML (Mind Map / agent) si le CRDT est vide ou nettement plus pauvre.
 */
export function loadYdocFromGranule(
  ydocBuffer: Buffer | Uint8Array | null | undefined | unknown,
  html: string | null | undefined
): Y.Doc {
  const bytes = toUint8Array(ydocBuffer);

  if (bytes) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, bytes);
    } catch (error) {
      console.warn('[ydoc-seed] applyUpdate failed, falling back to HTML:', error);
      doc.destroy();
      return seedFromHtml(html);
    }

    const ydocHtml = ydocToHtml(doc);
    const htmlRicher =
      hasSubstantialHtml(html) &&
      (isEmptyEditorHtml(ydocHtml) || textLength(html) > textLength(ydocHtml) + 20);

    if (htmlRicher) {
      console.log('[ydoc-seed] reseeding from HTML (ydoc empty or poorer than notion_content)');
      doc.destroy();
      return seedFromHtml(html);
    }

    if (!isYDocEffectivelyEmpty(doc)) {
      return doc;
    }

    return doc;
  }

  return seedFromHtml(html);
}

function seedFromHtml(html: string | null | undefined): Y.Doc {
  if (html != null && html.length > 0) {
    try {
      const json = htmlToTiptapJSON(html);
      if (json) {
        return TiptapTransformer.toYdoc(json, 'prosemirror', getCachedServerExtensions());
      }
    } catch (error) {
      console.warn('[ydoc-seed] seedFromHtml failed:', error);
    }
  }
  return new Y.Doc();
}
