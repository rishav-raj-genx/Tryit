import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWithDeadline } from '../../src/lib/request';

afterEach(() => vi.restoreAllMocks());
describe('bounded requests', () => {
  it('applies a ten-second deadline', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    await fetchWithDeadline(request, 'https://example.invalid');
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(request.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });
  it('preserves explicit caller cancellation', async () => {
    const controller = new AbortController();
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    await fetchWithDeadline(request, 'https://example.invalid', { signal: controller.signal });
    controller.abort();
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
  it('preserves cancellation inherited from a Request', async () => {
    const controller = new AbortController();
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    await fetchWithDeadline(request, new Request('https://example.invalid', { signal: controller.signal }));
    controller.abort();
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
});
