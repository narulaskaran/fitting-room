// How the studio's own pages talk to the server's records.
export interface Affected {
  id: string;
  options: Record<string, string>;
  currency: string;
  max_minor: number;
}
/** Price watches a change would pause, and the revisions to name when going ahead. */
export interface Held {
  watches: Record<string, number>;
  affected: Affected[];
  archived?: boolean;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: { matches?: Array<{ id: string; why: string }>; watch_id?: string; retry_after_seconds?: number } & Partial<Held>,
  ) {
    super(message);
  }
}

export async function api<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch('/api/studio' + path, {
    method,
    headers: { 'X-Studio': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: { code: string; message: string; details?: ApiError['details'] } }) | null;
  if (!res.ok || !data) throw new ApiError(res.status, data?.error?.code ?? 'unavailable', data?.error?.message ?? 'The studio could not be reached.', data?.error?.details);
  return data;
}

export const messageOf = (error: unknown): string => (error instanceof ApiError ? error.message : 'The studio could not be reached.');
export const newKey = (): string => crypto.getRandomValues(new Uint32Array(4)).join('-');
export const optionText = (o: Record<string, string>): string => Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(', ');
