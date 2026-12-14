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
