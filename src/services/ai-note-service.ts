'use client';

import type { User } from 'firebase/auth';

export type NoteAiMode = 'improve' | 'structure' | 'summarize' | 'concise';

export const NOTE_AI_LABELS: Record<NoteAiMode, string> = {
  improve: 'Mejorar redacción',
  structure: 'Organizar apuntes',
  summarize: 'Resumir puntos clave',
  concise: 'Hacer más breve',
};

export async function rewriteNoteWithAi(user: User, text: string, mode: NoteAiMode): Promise<string> {
  const idToken = await user.getIdToken();
  const response = await fetch('/api/v1/ai/notes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ text, mode }),
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const rawMessage = typeof payload?.error === 'string' ? payload.error : 'No se pudo mejorar el texto con IA.';
    if (response.status === 401 || rawMessage.toLowerCase().includes('bearer token')) {
      throw new Error('Sesión no autenticada. Vuelve a desbloquear la app e intenta de nuevo.');
    }
    throw new Error(rawMessage);
  }

  if (typeof payload?.text !== 'string' || !payload.text.trim()) {
    throw new Error('La IA no devolvió texto válido.');
  }

  return payload.text;
}
