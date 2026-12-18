import { timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { consumeRateLimits, getClientIpHash, isRateLimited, type RateLimitRule } from '@/server/rate-limit';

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

const FAILED_AUTH_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_PER_IP = 20;
const MAX_FAILED_GLOBAL = 60;

function tokenMatches(candidate: string, expected: string): boolean {
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function extractToken(req: NextRequest): { provided: boolean; token: string } {
  const authHeader = req.headers.get('authorization') || '';
  const bearerPrefix = 'Bearer ';
  if (authHeader.startsWith(bearerPrefix)) {
    return { provided: true, token: authHeader.slice(bearerPrefix.length).trim() };
  }

  // Respaldo para conectores MCP que restringen la cabecera Authorization
  const altHeader = req.headers.get('x-mcp-token') || req.headers.get('x-api-key');
  if (altHeader !== null) {
    return { provided: true, token: altHeader.trim() };
  }

  return { provided: false, token: '' };
}

function failedAuthRules(req: NextRequest): RateLimitRule[] {
  return [
    { key: `mcp_failed_ip_${getClientIpHash(req)}`, limit: MAX_FAILED_PER_IP, windowMs: FAILED_AUTH_WINDOW_MS },
    { key: 'mcp_failed_global', limit: MAX_FAILED_GLOBAL, windowMs: FAILED_AUTH_WINDOW_MS },
  ];
}

/**
 * Valida el token Bearer (`Authorization: Bearer <MCP_TOKEN>` o `x-mcp-token` / `x-api-key`)
 * y verifica que `OWNER_UID` esté configurado, usando comparación en tiempo constante.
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

  const { provided, token } = extractToken(req);
  if (!provided) {
    return {
      ok: false,
      status: 401,
      error: 'Falta el encabezado Authorization: Bearer <MCP_TOKEN> (o x-mcp-token).',
      wwwAuthenticate: 'Bearer realm="TaskMe MCP"',
    };
  }

  if (!token || !tokenMatches(token, expectedToken)) {
    return {
      ok: false,
      status: 401,
      error: 'Token MCP inválido.',
      wwwAuthenticate: 'Bearer realm="TaskMe MCP", error="invalid_token"',
    };
  }

  return { ok: true, ownerUid };
}

/**
 * Igual que `authenticateMcpRequest`, pero con protección contra fuerza bruta por IP.
 */
export async function authenticateMcpRequestWithRateLimit(req: NextRequest): Promise<McpAuthResult> {
  const rules = failedAuthRules(req);
  try {
    if (await isRateLimited(rules)) {
      return {
        ok: false,
        status: 429,
        error: 'Demasiados intentos de autenticación fallidos. Espera 15 minutos.',
      };
    }
  } catch (err) {
    console.warn('No se pudo consultar rate_limits para MCP:', err instanceof Error ? err.message : err);
  }

  const result = authenticateMcpRequest(req);
  if (!result.ok && result.status === 401) {
    try {
      await consumeRateLimits(rules);
    } catch (err) {
      console.warn('No se pudo registrar intento fallido MCP:', err instanceof Error ? err.message : err);
    }
  }

  return result;
}
