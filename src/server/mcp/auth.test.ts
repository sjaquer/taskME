import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NextRequest } from 'next/server';
import { authenticateMcpRequest } from './auth';

function fakeRequest(headersInit?: Record<string, string>): NextRequest {
  const headers = new Headers(headersInit);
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
    expect(authenticateMcpRequest(fakeRequest({ authorization: 'Bearer super-secret-mcp-token' }))).toMatchObject({
      ok: false,
      status: 503,
    });

    process.env.MCP_TOKEN = 'short';
    expect(authenticateMcpRequest(fakeRequest({ authorization: 'Bearer short' }))).toMatchObject({
      ok: false,
      status: 503,
    });
  });

  it('devuelve 401 si falta token o no coincide', () => {
    expect(authenticateMcpRequest(fakeRequest())).toMatchObject({ ok: false, status: 401 });
    expect(authenticateMcpRequest(fakeRequest({ authorization: 'Basic abc' }))).toMatchObject({ ok: false, status: 401 });
    expect(authenticateMcpRequest(fakeRequest({ authorization: 'Bearer wrong-token' }))).toMatchObject({ ok: false, status: 401 });
    expect(authenticateMcpRequest(fakeRequest({ 'x-api-key': 'wrong-token' }))).toMatchObject({ ok: false, status: 401 });
  });

  it('acepta Bearer o encabezados x-mcp-token / x-api-key y devuelve ownerUid recortado', () => {
    process.env.OWNER_UID = '  owner-123  ';
    process.env.MCP_TOKEN = '  super-secret-mcp-token  ';
    expect(authenticateMcpRequest(fakeRequest({ authorization: 'Bearer super-secret-mcp-token' }))).toEqual({
      ok: true,
      ownerUid: 'owner-123',
    });
    expect(authenticateMcpRequest(fakeRequest({ 'x-mcp-token': 'super-secret-mcp-token' }))).toEqual({
      ok: true,
      ownerUid: 'owner-123',
    });
    expect(authenticateMcpRequest(fakeRequest({ 'x-api-key': 'super-secret-mcp-token' }))).toEqual({
      ok: true,
      ownerUid: 'owner-123',
    });
  });
});
