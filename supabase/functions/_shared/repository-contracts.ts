export interface RepositorySnapshot {
  readonly repositoryId: string;
  readonly canonicalUrl: string;
  readonly fullName: string;
  readonly description: string | null;
  readonly language: string | null;
  readonly stars: number;
  readonly pushedAt: string | null;
  readonly fork: boolean;
  readonly archived: boolean;
}
export type RepositoryStatus = 'verified' | 'inaccessible' | 'identity_mismatch' | 'rate_limited' | 'unavailable' | 'malformed';
import { isRecord } from './media-contracts.ts';
export function repositoryAlias(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('https://') || /[^\x21-\x7e]|[%\\?#@]/.test(value)) throw new RepositoryError(400);
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/?$/i.exec(value);
  const owner = match?.[1]; const repo = match?.[2]?.replace(/\.git$/i, '');
  if (!owner || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner) || !repo || !/^[A-Za-z0-9_.-]{1,100}$/.test(repo)
    || repo === '.' || repo === '..' || /\.git$/i.test(repo)) throw new RepositoryError(400);
  const url = new URL(value);
  if (url.hostname !== 'github.com' || url.username || url.password || url.port || url.search || url.hash) throw new RepositoryError(400);
  return 'https://github.com/' + owner.toLowerCase() + '/' + repo.toLowerCase();
}
export class RepositoryError extends Error {
  readonly status: 400 | 403 | 409 | 429 | 503;
  readonly reason: 'general' | 'identity';
  constructor(status: 400 | 403 | 409 | 429 | 503, reason: 'general' | 'identity' = 'general') { super('Repository request could not be completed.'); this.status = status; this.reason=reason; }
}
export function apiPath(alias: string): string { return '/repos/' + repositoryAlias(alias).slice('https://github.com/'.length); }
export function safeApiUrl(value: string): { readonly url: string; readonly repositoryId: string | null } {
  if (!/^https:\/\/api\.github\.com\//i.test(value) || /[^\x21-\x7e]|[%\\?#@]/.test(value)) throw new RepositoryError(503);
  if (/(?:^|\/)\.{1,2}(?:\/|$)/.test(value.slice(value.indexOf('/', 8)))) throw new RepositoryError(503);
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.host.toLowerCase() !== 'api.github.com' || value.slice(8).split('/')[0]?.toLowerCase() !== 'api.github.com') throw new RepositoryError(503);
  const numeric = /^\/repositories\/([1-9][0-9]{0,15})$/.exec(url.pathname);
  if (numeric?.[1] && Number.isSafeInteger(Number(numeric[1]))) return { url: url.href, repositoryId: numeric[1] };
  const path = /^\/repos\/([^/]+)\/([^/]+)$/.exec(url.pathname);
  if (!path?.[1] || !path[2]) throw new RepositoryError(503);
  const alias = repositoryAlias('https://github.com/' + path[1] + '/' + path[2]);
  if (apiPath(alias).toLowerCase() !== url.pathname.toLowerCase()) throw new RepositoryError(503);
  return { url: url.href, repositoryId: null };
}
function nullableText(value: unknown, limit: number): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || Array.from(value).length > limit || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value.replace(/[\n\r\t]/g, ''))) throw new RepositoryError(503);
  return value;
}
export function parseRepository(value: unknown): RepositorySnapshot {
  if (!isRecord(value) || !isRecord(value['owner']) || typeof value['id'] !== 'number' || !Number.isSafeInteger(value['id']) || value['id'] <= 0
    || value['private'] !== false || value['visibility'] !== 'public' || typeof value['name'] !== 'string' || typeof value['owner']['login'] !== 'string'
    || typeof value['full_name'] !== 'string' || value['full_name'] !== value['owner']['login'] + '/' + value['name']
    || value['html_url'] !== 'https://github.com/' + value['full_name'] || typeof value['fork'] !== 'boolean' || typeof value['archived'] !== 'boolean'
    || typeof value['stargazers_count'] !== 'number' || !Number.isSafeInteger(value['stargazers_count']) || value['stargazers_count'] < 0) throw new RepositoryError(503);
  const alias = repositoryAlias(value['html_url']);
  if (alias !== ('https://github.com/' + value['full_name']).toLowerCase()) throw new RepositoryError(503);
  const pushedAt = nullableText(value['pushed_at'], 64);
  if (pushedAt !== null && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(pushedAt) || !Number.isFinite(Date.parse(pushedAt)) || new Date(pushedAt).toISOString() !== pushedAt.replace('Z', '.000Z'))) throw new RepositoryError(503);
  return { repositoryId: String(value['id']), canonicalUrl: value['html_url'], fullName: value['full_name'], description: nullableText(value['description'], 4000),
    language: nullableText(value['language'], 100), stars: value['stargazers_count'], pushedAt, fork: value['fork'], archived: value['archived'] };
}
export interface QuotaObservation { readonly remaining: number | null; readonly resetAt: string | null; readonly retryAt: string | null; readonly limited: boolean }
export function quotaObservation(headers: Headers, status: number, now: number): QuotaObservation {
  const digits = (key: string): number | null => {
    const text = headers.get(key); if (text === null || !/^\d+$/.test(text)) return null;
    const value = Number(text); return Number.isSafeInteger(value) ? value : null;
  };
  const remaining = digits('x-ratelimit-remaining'); const limit = digits('x-ratelimit-limit'); const reset = digits('x-ratelimit-reset');
  const valid = remaining !== null && limit !== null && remaining <= limit && limit > 0 && reset !== null && reset * 1000 > now
    && reset * 1000 <= now + 86_400_000 && headers.get('x-ratelimit-resource') === 'core';
  const retry = headers.get('retry-after'); let retryMs: number | null = null;
  if (retry !== null) {
    if (/^\d+$/.test(retry) && Number.isSafeInteger(Number(retry)) && Number(retry) <= 31_536_000) retryMs = now + Number(retry) * 1000;
    else if (/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(retry) && Number.isFinite(Date.parse(retry))) retryMs = Date.parse(retry);
    else retryMs = now + 3_600_000;
  }
  const limited = status === 429 || (status === 403 && (remaining === 0 || retry !== null));
  const wait = Math.max(retryMs ?? 0, valid && remaining === 0 ? reset * 1000 : 0, limited ? now + 60_000 : 0);
  return { remaining: valid ? remaining : null, resetAt: valid ? new Date(reset * 1000).toISOString() : null,
    retryAt: wait > now ? new Date(wait).toISOString() : null, limited };
}
export interface RepositoryOutcome { readonly status: RepositoryStatus | 'not_modified'; readonly snapshot: RepositorySnapshot | null; readonly etag: string | null; readonly resourcePath: string }
export function safeEtag(value: string | null): string | null { return value !== null && /^(?:W\/)?"[\x21\x23-\x7e]{1,190}"$/.test(value) ? value : null; }
export async function boundedJson(response: Response, signal: AbortSignal, limit = 262_144): Promise<unknown> {
  const length = response.headers.get('content-length');
  if (!response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > limit))) throw new RepositoryError(503);
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let total = 0;
  const cancellations: Promise<void>[] = [];
  const abort = (): void => { cancellations.push(reader.cancel()); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) { signal.throwIfAborted(); const part = await reader.read(); signal.throwIfAborted(); if (part.done) break; total += part.value.byteLength; if (total > limit) throw new RepositoryError(503); chunks.push(part.value); }
    const bytes = new Uint8Array(total); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const result: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); return result;
  } finally { signal.removeEventListener('abort', abort); await reader.cancel(); await Promise.all(cancellations); reader.releaseLock(); }
}
