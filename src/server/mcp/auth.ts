import { timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';

export interface McpAuthSuccess {
  ok: true;
  ownerUid: string;
}

export interface McpAuthFailure {
  ok: false;
  status: number;
  error: string;
  wwwAuthenticate?: string;
}

export type McpAuthResult = McpAuthSuccess | McpAuthFailure;

function tokenMatches(candidate: string, expected: string): boolean {
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Valida el token Bearer del servidor MCP (`MCP_TOKEN`) y verifica que `OWNER_UID`
 * esté configurado. Usa comparación en tiempo constante.
 */
export function authenticateMcpRequest(req: NextRequest): McpAuthResult {
  const ownerUid = process.env.OWNER_UID?.trim();
  const expectedToken = process.env.MCP_TOKEN?.trim();

  if (!ownerUid || !expectedToken || expectedToken.length < 8) {
    return {
      ok: false,
      status: 503,
      error: 'El servidor MCP no está configurado (faltan OWNER_UID o MCP_TOKEN de al menos 8 caracteres).',
    };
  }

  const authHeader = req.headers.get('authorization') || '';
  const bearerPrefix = 'Bearer ';
  if (!authHeader.startsWith(bearerPrefix)) {
    return {
      ok: false,
      status: 401,
      error: 'Falta el encabezado Authorization: Bearer <MCP_TOKEN>.',
      wwwAuthenticate: 'Bearer realm="TaskMe MCP"',
    };
  }

  const candidate = authHeader.slice(bearerPrefix.length).trim();
  if (!candidate || !tokenMatches(candidate, expectedToken)) {
    return {
      ok: false,
      status: 401,
      error: 'Token MCP inválido.',
      wwwAuthenticate: 'Bearer realm="TaskMe MCP", error="invalid_token"',
    };
  }

  return { ok: true, ownerUid };
}
