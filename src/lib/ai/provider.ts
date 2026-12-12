import { mistral } from '@ai-sdk/mistral';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';

/**
 * Point d'entrée unique pour choisir le modèle de langage.
 *
 * AI_PROVIDER=mistral (défaut) : API Mistral cloud, clé MISTRAL_API_KEY.
 * AI_PROVIDER=hosted : modèle hébergé par nous, via une API compatible OpenAI
 *   (Ollama, vLLM, llama.cpp…). Variables :
 *   - AI_BASE_URL    obligatoire, ex. http://ollama:11434/v1
 *   - AI_MODEL       modèle principal (défaut xccm2-pedagogue, voir infra/ia)
 *   - AI_MODEL_FAST  modèle léger pour reformulation / chatbot (défaut = AI_MODEL)
 *   - AI_API_KEY     optionnel (Ollama l'ignore)
 */

export type ModelRole = 'chat' | 'fast';

const DEFAULT_HOSTED_MODEL = 'xccm2-pedagogue';

function providerName(): 'mistral' | 'hosted' {
  return process.env.AI_PROVIDER === 'hosted' ? 'hosted' : 'mistral';
}

export function isAiConfigured(): boolean {
  if (providerName() === 'hosted') {
    return !!process.env.AI_BASE_URL;
  }
  return !!process.env.MISTRAL_API_KEY;
}

export function getModel(role: ModelRole = 'chat'): LanguageModel {
  if (providerName() === 'hosted') {
    const baseURL = process.env.AI_BASE_URL;
    if (!baseURL) {
      throw new Error("AI_PROVIDER=hosted : AI_BASE_URL est requis (ex. http://ollama:11434/v1)");
    }
    const main = process.env.AI_MODEL || DEFAULT_HOSTED_MODEL;
    const fast = process.env.AI_MODEL_FAST || main;
    const hosted = createOpenAICompatible({
      name: 'hosted',
      baseURL,
      apiKey: process.env.AI_API_KEY || undefined,
    });
    return hosted.chatModel(role === 'fast' ? fast : main);
  }

  return mistral(role === 'fast' ? 'mistral-small-latest' : 'mistral-medium-latest');
}