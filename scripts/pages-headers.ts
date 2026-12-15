export function authOrigin(value: string): string | null {
  if (!value) return null;
  const url = new URL(value);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Auth URL must be an exact origin without credentials, path, query or fragment.');
  const local = url.origin === 'http://127.0.0.1:54321';
  const hosted = url.protocol === 'https:' && /^[a-z0-9]{20}\.supabase\.co$/.test(url.hostname) && !url.port;
  if (!local && !hosted) throw new Error('Expected a local Auth origin or an exact Supabase project origin.');
  return url.origin;
}

export function buildHeaders(template: string, value: string): string {
  const origin = authOrigin(value);
  if (!template.includes("connect-src 'self';")) throw new Error('Missing reviewed CSP connect-src directive.');
  return origin ? template.replace("connect-src 'self';", `connect-src 'self' ${origin};`).replace("img-src 'self';", `img-src 'self' ${origin};`) : template;
}

export function resolveHeaders(text: string, pathname: string): Record<string, string> {
  const headers = new Map<string, string>();
  let matches = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      matches = line === '/*' || (line === '/assets/*' && pathname.startsWith('/assets/'));
    } else if (matches) {
      const trimmed = line.trim();
      if (trimmed.startsWith('! ')) headers.delete(trimmed.slice(2).toLowerCase());
      else {
        const colon = trimmed.indexOf(':');
        if (colon < 1) throw new Error('Invalid header entry.');
        const key = trimmed.slice(0, colon).toLowerCase();
        const value = trimmed.slice(colon + 1).trim();
        const previous = headers.get(key);
        headers.set(key, previous === undefined ? value : `${previous}, ${value}`);
      }
    }
  }
  return Object.fromEntries(headers);
}
