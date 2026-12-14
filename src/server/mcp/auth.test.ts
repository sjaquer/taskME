import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NextRequest } from 'next/server';
import { authenticateMcpRequest } from './auth';

function fakeRequest(authorization?: string): NextRequest {
  const headers = new Headers();
  if (authorization !== undefined) headers.set('authorization', authorization);
  return { headers } as unknown as NextRequest;
}

describe('authenticateMcpRequest', () => {
  const originalOwner = process.env.OWNER_UID;
  const originalToken = process.env.MCP_TOKEN;

  beforeEach(() => {
    process.env.OWNER_UID = 'owner-123';
    process.env.MCP_TOKEN = 'super-secret-mcp-token';
  });

  afterEach(() => {
    if (originalOwner === undefined) delete process.env.OWNER_UID;
    else process.env.OWNER_UID = originalOwner;
    if (originalToken === undefined) delete process.env.MCP_TOKEN;
    else process.env.MCP_TOKEN = originalToken;
  });

  it('devuelve 503 si falta OWNER_UID o MCP_TOKEN es corto/ausente', () => {
    delete process.env.MCP_TOKEN;
    expect(authenticateMcpRequest(fakeRequest('Bearer super-secret-mcp-token'))).toMatchObject({
      ok: false,
      status: 503,
    });

    process.env.MCP_TOKEN = 'short';
    expect(authenticateMcpRequest(fakeRequest('Bearer short'))).toMatchObject({
      ok: false,
      status: 503,
    });
  });

  it('devuelve 401 si falta Bearer o el token no coincide', () => {
    expect(authenticateMcpRequest(fakeRequest())).toMatchObject({ ok: false, status: 401 });
    expect(authenticateMcpRequest(fakeRequest('Basic abc'))).toMatchObject({ ok: false, status: 401 });
    expect(authenticateMcpRequest(fakeRequest('Bearer wrong-token'))).toMatchObject({ ok: false, status: 401 });
  });

  it('acepta el token correcto y devuelve ownerUid recortado', () => {
    process.env.OWNER_UID = '  owner-123  ';
    process.env.MCP_TOKEN = '  super-secret-mcp-token  ';
    expect(authenticateMcpRequest(fakeRequest('Bearer super-secret-mcp-token'))).toEqual({
      ok: true,
      ownerUid: 'owner-123',
    });
  });
});
