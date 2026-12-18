import { NextResponse } from 'next/server';
import { genkit, type z } from 'genkit';
import { googleAI } from '@genkit-ai/google-genai';
import { z as zodRuntime } from 'zod';
import { RequestAuthError } from '@/server/request-auth';

/** Alias vigente de Gemini Flash en Genkit. */
export const DEFAULT_GEMINI_MODEL = 'googleai/gemini-flash-latest';

function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Falta configurar GEMINI_API_KEY en el servidor.');
  }
  return genkit({
    plugins: [googleAI({ apiKey })],
  });
}

/**
 * Ejecuta `ai.generate` con el modelo preferido (`GEMINI_MODEL`) y respaldo automático
 * al modelo Flash vigente si el configurado falla.
 */
export async function generateWithGeminiFallback<Schema extends z.ZodTypeAny>(options: {
  prompt: string;
  schema: Schema;
}): Promise<z.infer<Schema> | null> {
  const ai = getAiClient();
  const preferredModel = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;

  try {
    const result = await ai.generate({
      model: preferredModel,
      prompt: options.prompt,
      output: { schema: options.schema },
    });
    return result.output;
  } catch (primaryError) {
    if (preferredModel === DEFAULT_GEMINI_MODEL) throw primaryError;
    try {
      const fallbackResult = await ai.generate({
        model: DEFAULT_GEMINI_MODEL,
        prompt: options.prompt,
        output: { schema: options.schema },
      });
      return fallbackResult.output;
    } catch {
      throw primaryError;
    }
  }
}

/** Mapea errores de Zod, autenticación y Gemini a respuestas HTTP seguras en español. */
export function handleAiRouteError(
  error: unknown,
  options: { invalidInputMessage: string; logContext: string }
): NextResponse {
  if (error instanceof zodRuntime.ZodError) {
    return NextResponse.json(
      { ok: false, error: options.invalidInputMessage },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (error instanceof RequestAuthError) {
    return NextResponse.json(
      { ok: false, error: error.message },
      { status: error.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const rawMessage = error instanceof Error ? error.message : 'Error interno al procesar la solicitud de IA.';
  console.error(`${options.logContext}:`, rawMessage);
  const lower = rawMessage.toLowerCase();

  if (
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('api_key_invalid') ||
    (rawMessage.includes('400') && lower.includes('key')) ||
    rawMessage.includes('403')
  ) {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Error de Autenticación de IA: La API Key de Gemini ingresada no es válida o está deshabilitada. Genera una nueva clave activa en Google AI Studio (https://aistudio.google.com).',
        code: 'INVALID_API_KEY',
      },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (
    rawMessage.includes('429') ||
    lower.includes('quota exceeded') ||
    lower.includes('too many requests') ||
    lower.includes('rate limit')
  ) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Límite de peticiones de IA excedido. Por favor, espera unos minutos o reintenta más tarde.',
        code: 'QUOTA_EXCEEDED',
      },
      { status: 429, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (rawMessage.includes('503') || lower.includes('high demand') || lower.includes('overloaded')) {
    return NextResponse.json(
      {
        ok: false,
        error: 'El servicio de IA está saturado en este momento. Intenta de nuevo en unos segundos.',
        code: 'AI_UNAVAILABLE',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    { ok: false, error: 'No se pudo procesar la solicitud de IA. Intenta de nuevo.' },
    { status: 500, headers: { 'Cache-Control': 'no-store' } }
  );
}
