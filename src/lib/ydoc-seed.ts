import { createHash } from 'node:crypto';
import { TiptapTransformer } from '@hocuspocus/transformer';
import { getSchema } from '@tiptap/core';
import { generateHTML, generateJSON } from '@tiptap/html/server';
import { prosemirrorJSONToYXmlFragment } from 'y-prosemirror';
import * as Y from 'yjs';
import { getCachedServerExtensions } from './tiptap-schema';

/**
 * Champ Yjs du contenu : celui de l'éditeur (valeur par défaut de l'extension
 * Collaboration). Le serveur doit lire et écrire le même, sinon il enregistre un autre
 * texte que celui de l'auteur. Toujours passer par cette constante.
 */
export const YDOC_FIELD = 'default';

/** Champ que le serveur remplissait par erreur, inconnu de l'éditeur (voir repairLegacyYdoc). */
const LEGACY_YDOC_FIELD = 'prosemirror';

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
    const fragment = doc.getXmlFragment(YDOC_FIELD);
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

function textOf(html: string | null | undefined): string {
  return (html ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** HTML extrait d'un Y.Doc (avec le schéma serveur complet). */
export function ydocToHtml(doc: Y.Doc): string | null {
  try {
    const json = TiptapTransformer.fromYdoc(doc, YDOC_FIELD);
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

/**
 * Remplace le contenu d'un Y.Doc par ce HTML, sur place. Ne pas vider le champ puis
 * appliquer un document créé à part : s'il a déjà servi à remplir celui-ci (même auteur,
 * voir seedClientId), Yjs l'ignore et le contenu reste vide.
 */
export function writeHtml(doc: Y.Doc, html: string, origin?: unknown): void {
  const json = htmlToTiptapJSON(html);
  if (!json) return;
  try {
    const schema = getSchema(getCachedServerExtensions());
    doc.transact(() => prosemirrorJSONToYXmlFragment(schema, json, doc.getXmlFragment(YDOC_FIELD)), origin);
  } catch (error) {
    console.warn('[ydoc-seed] writeHtml failed:', error);
  }
}

/** Convertit du HTML TipTap en buffer Y.Doc (seed initial, restore, sync forcée). */
export function htmlToYdocBuffer(html: string | null | undefined): Buffer | null {
  if (html == null) return null;
  try {
    const json = htmlToTiptapJSON(html.length > 0 ? html : '<p></p>');
    if (!json) return null;
    const ydoc = TiptapTransformer.toYdoc(json, YDOC_FIELD, getCachedServerExtensions());
    return Buffer.from(Y.encodeStateAsUpdate(ydoc));
  } catch (error) {
    console.warn('[ydoc-seed] htmlToYdocBuffer failed:', error);
    return null;
  }
}

/**
 * Auteur Yjs des contenus écrits au chargement, déduit du HTML. Le document chargé n'est
 * enregistré qu'à la première modification : si Synapse redémarre avant, il recrée les
 * mêmes éléments, reconnus par les éditeurs restés ouverts. Avec un auteur au hasard,
 * leur contenu s'ajouterait au nouveau et le texte serait en double.
 */
function seedClientId(html: string): number {
  return createHash('sha256').update(html).digest().readUInt32BE(0);
}

/**
 * Ancien champ en HTML. Les mentions y sont enregistrées comme des liens, que le schéma ne
 * connaît plus : seul leur texte est gardé. null si le contenu est illisible.
 */
function legacyToHtml(doc: Y.Doc): string | null {
  try {
    const json = JSON.stringify(TiptapTransformer.fromYdoc(doc, LEGACY_YDOC_FIELD), (key, value) =>
      key === 'marks' && Array.isArray(value) ? value.filter((mark) => mark.type !== 'link') : value
    );
    return tiptapJSONToHtml(JSON.parse(json));
  } catch (error) {
    console.warn('[ydoc-seed] legacyToHtml failed:', error);
    return null;
  }
}

/** Balises et texte, sans les attributs, les espaces ni les mentions (réduites à leur libellé). */
function outlineOf(html: string | null): string {
  return (html ?? '').replace(/<\/?a\b[^>]*>/g, '').replace(/<([\w-]+)[^>]*>/g, '<$1>').replace(/\s+/g, '');
}

/** Texte seul, sans espaces, pour comparer deux HTML dont seules les balises diffèrent. */
function lettersOf(html: string | null | undefined): string {
  return (html ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, '');
}

/**
 * Retire les copies ajoutées par le bug à chaque ouverture : l'éditeur contient alors
 * plusieurs fois, et exactement, l'ancien champ. Toute autre répétition peut être voulue
 * par l'auteur : elle est gardée, car un doublon se corrige mais un texte effacé est perdu.
 */
function removeBugCopies(doc: Y.Doc, legacyHtml: string): void {
  const content = doc.getXmlFragment(YDOC_FIELD);
  const size = doc.getXmlFragment(LEGACY_YDOC_FIELD).length;
  const copies = content.length / size;
  if (copies < 2 || !Number.isInteger(copies)) return;

  const blocks = content.toArray().map((block) => block.toString());
  if (!blocks.every((block, i) => block === blocks[i % size])) return;
  if (outlineOf(ydocToHtml(doc)) !== outlineOf(legacyHtml).repeat(copies)) return;
  content.delete(size, content.length - size);
}

/** True si le document porte la trace du mauvais champ : son contenu est à réparer. */
export function hasLegacyContent(doc: Y.Doc): boolean {
  return doc.getXmlFragment(LEGACY_YDOC_FIELD).length > 0;
}

/**
 * Répare un document enregistré quand le serveur écrivait dans LEGACY_YDOC_FIELD.
 * Trois dégâts possibles : le HTML recopié de ce champ est ancien et sans mentions, le
 * texte de l'éditeur est répété à chaque ouverture, ou ce texte manque. L'ancien champ
 * est vidé : la réparation n'a lieu qu'une fois.
 */
function repairLegacyYdoc(doc: Y.Doc, html: string | null | undefined): void {
  if (!hasLegacyContent(doc)) return;
  const legacyHtml = legacyToHtml(doc);
  // Un HTML différent de l'ancien champ a été enregistré après lui, par l'éditeur ou la
  // carte mentale : c'est le plus récent. Sinon, c'est le texte de l'éditeur qui fait foi.
  const htmlIsNewer = legacyHtml !== null && !isEmptyEditorHtml(html) && lettersOf(html) !== lettersOf(legacyHtml);
  if (html && (isYDocEmpty(doc) || htmlIsNewer)) writeHtml(doc, html);
  if (legacyHtml !== null) removeBugCopies(doc, legacyHtml);
  const legacy = doc.getXmlFragment(LEGACY_YDOC_FIELD);
  legacy.delete(0, legacy.length);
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
  if (!bytes) return seedFromHtml(html);

  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, bytes);
  } catch (error) {
    console.warn('[ydoc-seed] applyUpdate failed, falling back to HTML:', error);
    doc.destroy();
    return seedFromHtml(html);
  }

  doc.clientID = seedClientId(html ?? '');
  repairLegacyYdoc(doc, html);

  const ydocHtml = ydocToHtml(doc);
  const htmlRicher =
    hasSubstantialHtml(html) &&
    (isEmptyEditorHtml(ydocHtml) || textOf(html).length > textOf(ydocHtml).length + 20);

  if (html && htmlRicher) {
    console.log('[ydoc-seed] reseeding from HTML (ydoc empty or poorer than notion_content)');
    writeHtml(doc, html);
  }
  return doc;
}

function seedFromHtml(html: string | null | undefined): Y.Doc {
  const doc = new Y.Doc();
  if (!html) return doc;
  doc.clientID = seedClientId(html);
  writeHtml(doc, html);
  return doc;
}
