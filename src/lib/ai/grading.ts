import { generateText } from 'ai';
import { getModel, isAiConfigured } from '@/lib/ai/provider';

export interface AiGrade {
  score: number;
  feedback: string;
}

const GRADER_SYSTEM =
  "Tu es un correcteur automatique pour une plateforme pédagogique. " +
  "Tu évalues uniquement la réponse fournie, en français, et tu réponds par un objet JSON strict " +
  '{"score": number, "feedback": "string"}, sans texte autour.';

/**
 * Extrait la note du premier objet JSON d'une réponse du modèle.
 * Lève une erreur si la note est illisible : un zéro ne doit jamais venir d'une panne de l'IA.
 */
export function parseGrade(raw: string, maxPoints: number): AiGrade {
  const match = raw.match(/\{[\s\S]*\}/);
  const result = JSON.parse(match ? match[0] : raw);
  const score = typeof result.score === 'string' ? parseFloat(result.score) : result.score;
  if (typeof score !== 'number' || !Number.isFinite(score)) throw new Error('Note illisible dans la réponse du modèle');
  return {
    score: Math.round(Math.min(maxPoints, Math.max(0, score)) * 100) / 100,
    feedback: typeof result.feedback === 'string' ? result.feedback : '',
  };
}

/**
 * Aide à la correction (QROA, CODE) via le point d'accès unique au modèle.
 * Renvoie null si aucun modèle n'est configuré.
 */
export async function gradeWithModel(prompt: string, maxPoints: number): Promise<AiGrade | null> {
  if (!isAiConfigured()) return null;
  const { text } = await generateText({
    model: getModel('fast'),
    system: GRADER_SYSTEM,
    prompt,
    temperature: 0.1,
    maxOutputTokens: 600,
  });
  return parseGrade(text || '{}', maxPoints);
}
