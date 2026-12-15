import type { Cursor } from './queries';
export interface FeedReturn {
  readonly pages: number;
  readonly snapshot: Cursor | null;
  readonly scroll: number;
  readonly focus: string | null;
}
const positions = new Map<string, FeedReturn>();
export function rememberFeed(key: string, value: FeedReturn): void {
  if (positions.size >= 12 && !positions.has(key))
    positions.delete(positions.keys().next().value ?? '');
  positions.set(key, value);
}
export function recallFeed(key: string): FeedReturn | undefined { return positions.get(key); }
export function feedDestination(value: unknown): string {
  if (typeof value !== 'object' || value === null || !('fromFeed' in value) || typeof value.fromFeed !== 'string')
    return '/';
  try {
    const url = new URL(value.fromFeed, 'https://local.invalid');
    return url.origin === 'https://local.invalid' && (url.pathname === '/' || /^\/u\/[1-9][0-9]{0,19}$/.test(url.pathname)) && !url.hash ? url.pathname + url.search : '/';
  }
  catch {
    return '/';
  }
}
