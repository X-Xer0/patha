import type { DashboardResponse, LiveInfo, RangeKey } from '../../../server/src/types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.');
  }
  if (!res.ok) {
    let message = res.status === 429 ? 'Too many requests. Try again in a moment.' : `The server responded with an error (${res.status}).`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body?.error?.message) message = body.error.message;
    } catch {
      /* keep generic message */
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

export function fetchDashboard(range: RangeKey, signal?: AbortSignal): Promise<DashboardResponse> {
  return getJson<DashboardResponse>(`/api/dashboard?range=${encodeURIComponent(range)}`, signal);
}

export function fetchLive(signal?: AbortSignal): Promise<LiveInfo> {
  return getJson<LiveInfo>('/api/live', signal);
}
