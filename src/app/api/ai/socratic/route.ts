import { guardAiRoute } from '@/lib/rateLimit';
import { streamText } from 'ai';
import { getModel, isAiConfigured } from '@/lib/ai/provider';
import {
  SOCRATIC_SYSTEM_PROMPT,
  EDITOR_SECURITY_SUFFIX,
  REFUSAL_MESSAGE,
  sanitizeContextContent,
  formatPassagesForPrompt,
} from '@/lib/ai/prompts';
import { lookupCourse, lastUserQuestions, shouldRefuse, toSources } from '@/lib/ai/course-access';

export const maxDuration = 60;

/**
 * @openapi
 * /api/ai/socratic:
 *   post:
 *     tags:
 *       - AI
 *     summary: Chat avec l'assistant Socratique
 *     description: Envoie un message à l'IA pour obtenir de l'aide pédagogique. Retourne un flux de texte brut (text/plain). En-têtes de réponse optionnels X-Sources (passages utilisés) et X-Refused (question hors cours).
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [messages]
 *             properties:
 *               messages: { type: array, items: { type: object } }
 *               context: { type: object, description: "Contexte de la notion ou du paragraphe actuel" }
 *     responses:
 *       200:
 *         description: Flux de texte brut (text/plain; charset=utf-8)
 *       403:
 *         description: Accès au cours refusé (docId ou projectName absent ou non autorisé)
 *       503:
 *         description: Accès au cours impossible à vérifier
 */

const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim())
  : [
      'http://localhost:3001',
      'http://localhost:3000',
      'https://xccm-2-api.vercel.app',
      'https://xccm-2.vercel.app',
    ];

export async function POST(req: Request) {
  const blocked = await guardAiRoute(req, 'socratic');
  if (blocked) return blocked;

  try {
    const { messages, context } = await req.json();
    const role = req.headers.get('x-user-role') || 'user';
    const userId = req.headers.get('x-user-id');
    const requestOrigin = req.headers.get('origin') || '';
    const allowedOrigin = ALLOWED_ORIGINS.includes(requestOrigin)
      ? requestOrigin
      : ALLOWED_ORIGINS[0];

    const corsHeaders = {
      'Access-Control-Allow-Origin': allowedOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, PATCH, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-User-Id, X-Requested-With, Accept',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Expose-Headers': 'X-Sources, X-Refused',
    };

    const coreMessages = (messages || []).map((msg: any) => ({
      role: msg.role,
      content: msg.content || (msg.parts ? msg.parts.map((p: any) => p.text).join('\n') : ''),
    }));

    if (!isAiConfigured()) {
      return Response.json(
        { error: "MISTRAL_API_KEY manquante. Assistant en mode démonstration." },
        { status: 400, headers: corsHeaders }
      );
    }

    // --- Recherche dans le cours ---
    const { question: lastUserMessage, previous: previousUserMessage } = lastUserQuestions(coreMessages);
    const lookup = await lookupCourse(userId, context, lastUserMessage, previousUserMessage);

    // Accès vérifié dans les deux modes (docId pour le lecteur, projectName pour l'auteur) :
    // sans cours accessible, le modèle n'est pas appelé.
    if (!lookup.scope) {
      return lookup.failed
        ? Response.json({ error: 'Assistant momentanément indisponible' }, { status: 503, headers: corsHeaders })
        : Response.json({ error: 'Accès au cours refusé' }, { status: 403, headers: corsHeaders });
    }

    // Côté auteur, la notion en cours d'édition (pas encore indexée) compte aussi comme cours.
    // Côté lecteur, seul le cours publié compte : le contenu envoyé par le client n'est pas fiable.
    const localText =
      lookup.scope.mode === 'author'
        ? `${context?.notionName ?? ''}\n${context?.notionContent ?? ''}`
        : '';
    if (shouldRefuse(lookup, lastUserMessage, localText)) {
      // Refus fait par le CODE : le modèle n'est pas appelé
      return new Response(REFUSAL_MESSAGE, {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Refused': '1', ...corsHeaders },
      });
    }

    const sources = toSources(lookup.passages);
    const passagesBlock = lookup.passages.length
      ? `\n\nPassages du cours :\n${formatPassagesForPrompt(lookup.passages)}`
      : '';

    const systemPrompt =
        SOCRATIC_SYSTEM_PROMPT(role) +
        `Paragraphe : ${sanitizeContextContent(context?.paraName || '', 200)}\n` +
        `Notion : ${sanitizeContextContent(context?.notionName || '', 200)}\n\n` +
        sanitizeContextContent(context?.notionContent || 'Aucun contenu spécifique fourni.') +
        passagesBlock +
        EDITOR_SECURITY_SUFFIX;

    const result = streamText({
      model: getModel(),
      system: systemPrompt,
      messages: coreMessages,
      temperature: 0.7,
    });

    // textStream = ReadableStream de texte brut (pas le protocole AI SDK)
    // Les CORS headers sont posés directement sur ce Response — pas de dépendance au middleware
    return new Response(result.textStream as unknown as ReadableStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        ...(sources.length ? { 'X-Sources': encodeURIComponent(JSON.stringify(sources)) } : {}),
        ...corsHeaders,
      },
    });

  } catch (error: any) {
    console.error('Socratic AI Error:', error);
    return Response.json(
      { error: error.message },
      { status: 500 }
    );
  }
}