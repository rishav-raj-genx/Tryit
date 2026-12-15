export function fetchWithDeadline(fetcher: typeof globalThis.fetch, input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const deadline = AbortSignal.timeout(10_000);
  const inherited = init.signal ?? (input instanceof Request ? input.signal : null);
  const signal = inherited ? AbortSignal.any([inherited, deadline]) : deadline;
  return fetcher(input, { ...init, signal });
}
