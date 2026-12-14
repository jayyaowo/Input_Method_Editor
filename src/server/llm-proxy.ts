import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import type { DisambiguationRequest, DisambiguationResponse, InputLanguage } from '../core/types';

export interface LLMProxyConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export interface LLMProxyResult {
  ok: boolean;
  fallback: boolean;
  data?: DisambiguationResponse;
  reason?: string;
  cached?: boolean;
}

interface CacheRecord {
  data: DisambiguationResponse;
  expiresAt: number;
}

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4o-mini';
const DEFAULT_TIMEOUT_MS = 1500;
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const MAX_BODY_BYTES = 16 * 1024;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function stripJsonCodeFence(content: string): string {
  const trimmed = content.trim();
  if (trimmed.startsWith('```')) {
    return trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  return trimmed;
}

export function isValidDisambiguationRequest(payload: unknown): payload is DisambiguationRequest {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const obj = payload as Record<string, unknown>;
  return (
    typeof obj.contextBefore === 'string' &&
    typeof obj.rawKeys === 'string' &&
    obj.rawKeys.length > 0 &&
    Array.isArray(obj.zhCandidates) &&
    obj.zhCandidates.every((c) => typeof c === 'string') &&
    typeof obj.enCandidate === 'string'
  );
}

export function parseDisambiguationJSON(rawContent: string): DisambiguationResponse | null {
  try {
    const cleaned = stripJsonCodeFence(rawContent);
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }

    const zhRaw = Number(parsed.zhScore);
    const enRaw = Number(parsed.enScore);
    if (!Number.isFinite(zhRaw) || !Number.isFinite(enRaw)) {
      return null;
    }

    const zhScore = Number(clamp01(zhRaw).toFixed(4));
    const enScore = Number(clamp01(enRaw).toFixed(4));
    const recommended: InputLanguage =
      parsed.recommended === 'zh' || parsed.recommended === 'en'
        ? parsed.recommended
        : zhScore >= enScore
          ? 'zh'
          : 'en';

    return {
      recommended,
      zhScore,
      enScore,
      reason: typeof parsed.reason === 'string' ? parsed.reason.slice(0, 120) : undefined,
    };
  } catch {
    return null;
  }
}

export class LLMDisambiguationService {
  private readonly cache = new Map<string, CacheRecord>();

  public async disambiguate(
    request: DisambiguationRequest,
    config?: LLMProxyConfig
  ): Promise<LLMProxyResult> {
    const apiKey = (config?.apiKey ?? process.env.LLM_API_KEY ?? '').trim();
    if (!apiKey) {
      return {
        ok: false,
        fallback: true,
        reason: 'LLM_API_KEY_NOT_CONFIGURED',
      };
    }

    const cacheKey = this.buildCacheKey(request);
    const cached = this.getCached(cacheKey);
    if (cached) {
      return {
        ok: true,
        fallback: false,
        data: cached,
        cached: true,
      };
    }

    const baseUrl = (config?.baseUrl ?? process.env.LLM_BASE_URL ?? DEFAULT_BASE_URL)
      .trim()
      .replace(/\/+$/, '');
    const model = (config?.model ?? process.env.LLM_MODEL ?? DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    const timeoutMs = config?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const fetchFn = config?.fetchFn ?? globalThis.fetch;

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const response = await fetchFn(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 120,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'You are a bilingual Taiwan Traditional Chinese (DaChen Bopomofo) & English IME disambiguator. ' +
                'Given preceding context and an ambiguous keystroke sequence that can be either Chinese or English, ' +
                'return ONLY valid JSON: {"recommended":"zh"|"en","zhScore":number,"enScore":number,"reason":string}. ' +
                'zhScore and enScore must be between 0 and 1 and sum to 1.',
            },
            {
              role: 'user',
              content: JSON.stringify({
                contextBefore: request.contextBefore.slice(-50),
                rawKeys: request.rawKeys,
                zhCandidates: request.zhCandidates.slice(0, 3),
                enCandidate: request.enCandidate,
              }),
            },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        return {
          ok: false,
          fallback: true,
          reason: `UPSTREAM_HTTP_${response.status}`,
        };
      }

      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== 'string') {
        return {
          ok: false,
          fallback: true,
          reason: 'INVALID_UPSTREAM_PAYLOAD',
        };
      }

      const parsed = parseDisambiguationJSON(content);
      if (!parsed) {
        return {
          ok: false,
          fallback: true,
          reason: 'INVALID_LLM_JSON',
        };
      }

      this.setCached(cacheKey, parsed);
      return {
        ok: true,
        fallback: false,
        data: parsed,
      };
    } catch {
      return {
        ok: false,
        fallback: true,
        reason: timedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_NETWORK_ERROR',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public clearCache(): void {
    this.cache.clear();
  }

  private buildCacheKey(request: DisambiguationRequest): string {
    return `${request.contextBefore.slice(-30)}|${request.rawKeys}|${request.zhCandidates.slice(0, 3).join(',')}`;
  }

  private getCached(key: string): DisambiguationResponse | undefined {
    const entry = this.cache.get(key);
    if (!entry) {
      return undefined;
    }
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return undefined;
    }
    return entry.data;
  }

  private setCached(key: string, data: DisambiguationResponse): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

export function createDisambiguateMiddleware(
  config?: LLMProxyConfig,
  service = new LLMDisambiguationService()
) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void> => {
    const urlPath = (req.url ?? '').split('?')[0];
    if (urlPath !== '/api/disambiguate') {
      next();
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, fallback: true, reason: 'METHOD_NOT_ALLOWED' });
      return;
    }

    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'INVALID_JSON';
      sendJson(res, 400, { ok: false, fallback: true, reason });
      return;
    }

    if (!isValidDisambiguationRequest(body)) {
      sendJson(res, 400, { ok: false, fallback: true, reason: 'INVALID_REQUEST' });
      return;
    }

    const result = await service.disambiguate(body, config);
    sendJson(res, 200, result);
  };
}

export function createLLMProxyPlugin(env?: Record<string, string>): Plugin {
  const service = new LLMDisambiguationService();
  const config: LLMProxyConfig = {
    apiKey: env?.LLM_API_KEY,
    baseUrl: env?.LLM_BASE_URL,
    model: env?.LLM_MODEL,
  };

  return {
    name: 'ime-llm-proxy',
    configureServer(server) {
      server.middlewares.use(createDisambiguateMiddleware(config, service));
    },
  };
}
