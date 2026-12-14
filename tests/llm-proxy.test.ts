import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import {
  createDisambiguateMiddleware,
  LLMDisambiguationService,
  parseDisambiguationJSON,
} from '../src/server/llm-proxy';
import type { DisambiguationRequest } from '../src/core/types';

const SAMPLE_REQUEST: DisambiguationRequest = {
  contextBefore: 'I think ',
  rawKeys: 'i ',
  zhCandidates: ['喔', '噢'],
  enCandidate: 'i',
};

function createMockReq(method: string, url: string, body?: string): IncomingMessage {
  const stream = Readable.from(body !== undefined ? [Buffer.from(body, 'utf8')] : []);
  return Object.assign(stream, { method, url }) as unknown as IncomingMessage;
}

function createMockRes() {
  let statusCode = 200;
  let body = '';
  const headers: Record<string, string> = {};

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    end(chunk?: string) {
      if (chunk) {
        body += chunk;
      }
    },
  } as unknown as ServerResponse;

  return {
    res,
    getStatus: () => statusCode,
    getJson: () => JSON.parse(body),
  };
}

describe('Task 5: Cloud LLM Proxy (POST /api/disambiguate)', () => {
  it('parses strict JSON and code-fenced JSON responses safely', () => {
    const parsed = parseDisambiguationJSON(
      '```json\n{"recommended":"en","zhScore":0.1,"enScore":0.9,"reason":"English pronoun"}\n```'
    );
    expect(parsed).toEqual({
      recommended: 'en',
      zhScore: 0.1,
      enScore: 0.9,
      reason: 'English pronoun',
    });

    expect(parseDisambiguationJSON('not-json')).toBeNull();
  });

  it('returns structured degraded response without throwing when LLM_API_KEY is missing', async () => {
    const service = new LLMDisambiguationService();
    const result = await service.disambiguate(SAMPLE_REQUEST, { apiKey: '' });

    expect(result.ok).toBe(false);
    expect(result.fallback).toBe(true);
    expect(result.reason).toBe('LLM_API_KEY_NOT_CONFIGURED');
  });

  it('calls OpenAI-compatible API when API key is configured and caches repeated requests', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  recommended: 'en',
                  zhScore: 0.05,
                  enScore: 0.95,
                  reason: 'English sentence context',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const service = new LLMDisambiguationService();
    const first = await service.disambiguate(SAMPLE_REQUEST, {
      apiKey: 'test-key',
      baseUrl: 'https://example.test/v1',
      model: 'gpt-4o-mini',
      fetchFn: fetchMock,
    });

    expect(first.ok).toBe(true);
    expect(first.fallback).toBe(false);
    expect(first.data).toEqual({
      recommended: 'en',
      zhScore: 0.05,
      enScore: 0.95,
      reason: 'English sentence context',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Second identical request should hit cache
    const second = await service.disambiguate(SAMPLE_REQUEST, {
      apiKey: 'test-key',
      baseUrl: 'https://example.test/v1',
      model: 'gpt-4o-mini',
      fetchFn: fetchMock,
    });
    expect(second.ok).toBe(true);
    expect(second.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns structured fallback response on upstream timeout without throwing', async () => {
    const slowFetch: typeof fetch = async (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
      });

    const service = new LLMDisambiguationService();
    const result = await service.disambiguate(SAMPLE_REQUEST, {
      apiKey: 'test-key',
      timeoutMs: 40,
      fetchFn: slowFetch,
    });

    expect(result.ok).toBe(false);
    expect(result.fallback).toBe(true);
    expect(result.reason).toBe('UPSTREAM_TIMEOUT');
  });

  it('returns structured fallback response on upstream HTTP error', async () => {
    const errorFetch: typeof fetch = async () => new Response('Server Error', { status: 502 });

    const service = new LLMDisambiguationService();
    const result = await service.disambiguate(SAMPLE_REQUEST, {
      apiKey: 'test-key',
      fetchFn: errorFetch,
    });

    expect(result.ok).toBe(false);
    expect(result.fallback).toBe(true);
    expect(result.reason).toBe('UPSTREAM_HTTP_502');
  });

  it('handles HTTP middleware routing, validation, and degraded responses cleanly', async () => {
    const middleware = createDisambiguateMiddleware({ apiKey: '' });
    const next = vi.fn();

    // Unrelated route passes through
    const otherRes = createMockRes();
    await middleware(createMockReq('GET', '/other'), otherRes.res, next);
    expect(next).toHaveBeenCalledTimes(1);

    // Invalid payload returns 400 structured fallback
    const badRes = createMockRes();
    await middleware(
      createMockReq('POST', '/api/disambiguate', JSON.stringify({ rawKeys: '' })),
      badRes.res,
      next
    );
    expect(badRes.getStatus()).toBe(400);
    expect(badRes.getJson()).toEqual({
      ok: false,
      fallback: true,
      reason: 'INVALID_REQUEST',
    });

    // Valid payload without API key returns 200 structured fallback
    const validRes = createMockRes();
    await middleware(
      createMockReq('POST', '/api/disambiguate', JSON.stringify(SAMPLE_REQUEST)),
      validRes.res,
      next
    );
    expect(validRes.getStatus()).toBe(200);
    expect(validRes.getJson()).toEqual({
      ok: false,
      fallback: true,
      reason: 'LLM_API_KEY_NOT_CONFIGURED',
    });
  });
});
