import type { CloudDisambiguator } from '../../core/scorer';
import type { DisambiguationRequest, DisambiguationResponse } from '../../core/types';

interface ProxyResponsePayload {
  ok: boolean;
  fallback: boolean;
  data?: DisambiguationResponse;
  reason?: string;
}

export const cloudDisambiguateClient: CloudDisambiguator = async (
  request: DisambiguationRequest,
  signal?: AbortSignal
): Promise<DisambiguationResponse> => {
  // Static GitHub Pages hosting has no backend proxy; fall back cleanly to Layer 2 local heuristics
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io')) {
    throw new Error('STATIC_HOST_NO_PROXY');
  }

  const response = await fetch('/api/disambiguate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  });

  if (!response.ok) {
    throw new Error(`DISAMBIGUATE_HTTP_${response.status}`);
  }

  const payload = (await response.json()) as ProxyResponsePayload;
  if (!payload.ok || !payload.data) {
    throw new Error(payload.reason ?? 'DISAMBIGUATE_FALLBACK');
  }

  return payload.data;
};
