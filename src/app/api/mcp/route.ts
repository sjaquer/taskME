import { NextRequest, NextResponse } from 'next/server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { adminDb } from '@/server/firebase-admin';
import { authenticateMcpRequest } from '@/server/mcp/auth';
import { createTaskMeMcpServer } from '@/server/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function unauthorizedResponse(status: number, error: string, wwwAuthenticate?: string) {
  return NextResponse.json(
    {
      jsonrpc: '2.0',
      error: { code: -32001, message: error },
      id: null,
    },
    {
      status,
      headers: wwwAuthenticate ? { 'WWW-Authenticate': wwwAuthenticate } : undefined,
    }
  );
}

/**
 * Endpoint MCP remoto (Streamable HTTP sin estado, pensado para Vercel Serverless).
 * Requiere `Authorization: Bearer <MCP_TOKEN>`.
 */
export async function POST(req: NextRequest) {
  const auth = authenticateMcpRequest(req);
  if (!auth.ok) {
    return unauthorizedResponse(auth.status, auth.error, auth.wwwAuthenticate);
  }

  const server = createTaskMeMcpServer(adminDb, auth.ownerUid);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    return await transport.handleRequest(req);
  } catch (error) {
    console.error('Error en el servidor MCP de TaskMe:', error);
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Error interno en el servidor MCP.' },
        id: null,
      },
      { status: 500 }
    );
  } finally {
    await Promise.allSettled([transport.close(), server.close()]);
  }
}

/**
 * Este endpoint opera en modo stateless JSON (sin stream SSE persistente en GET),
 * por lo que GET devuelve 405 según la especificación Streamable HTTP.
 */
export async function GET(req: NextRequest) {
  const auth = authenticateMcpRequest(req);
  if (!auth.ok) {
    return unauthorizedResponse(auth.status, auth.error, auth.wwwAuthenticate);
  }
  return NextResponse.json(
    {
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Este servidor MCP usa POST stateless; no abre stream SSE en GET.' },
      id: null,
    },
    { status: 405, headers: { Allow: 'POST, DELETE' } }
  );
}

/** Cierre de sesión sin estado (no-op explícito para clientes que envían DELETE al desconectar). */
export async function DELETE(req: NextRequest) {
  const auth = authenticateMcpRequest(req);
  if (!auth.ok) {
    return unauthorizedResponse(auth.status, auth.error, auth.wwwAuthenticate);
  }
  return new NextResponse(null, { status: 200 });
}
