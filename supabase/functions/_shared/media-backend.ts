import { MediaError, isRecord, objectPath } from './media-contracts.ts';
import { serviceHeaders } from './service-headers.ts';
export interface MediaConfiguration { readonly restUrl: string; readonly storageUrl: string; readonly storagePublicUrl: string; readonly serviceKey: string; readonly allowedOrigin: string }
export interface MediaBackend {
 readonly rpc: (name: string, input: Readonly<Record<string, unknown>>, token?: string) => Promise<unknown>;
 readonly put: (path: string, bytes: Uint8Array) => Promise<void>;
 readonly remove: (paths: readonly string[]) => Promise<void>;
 readonly sign: (path: string) => Promise<string>;
}
const bucket = 'project-screenshots';
export function createMediaBackend(config: MediaConfiguration, fetcher: typeof fetch = fetch): MediaBackend {
 for (const text of [config.restUrl, config.storageUrl, config.storagePublicUrl]) {
  const url = new URL(text);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'tryit-media-rest', 'tryit-media-storage'].includes(url.hostname)))) throw new MediaError(503);
 }
 async function call(url: string, body: BodyInit, contentType: string, token?: string, method = 'POST'): Promise<unknown> {
  let response: Response;
  try { response = await fetcher(url, { method, body, headers: { ...serviceHeaders(config.serviceKey, token), 'content-type': contentType, 'cache-control': '0', 'x-upsert': 'false' }, signal: AbortSignal.timeout(10_000), redirect: 'error' }); }
  catch { throw new MediaError(503); }
  if (!response.ok) {
   let error: unknown;
   try { error = await response.json(); } catch { throw new MediaError(503); }
   const code = isRecord(error) ? error['code'] : null;
   if (code === 'PT503') throw new MediaError(503, true);
   throw new MediaError(code === '42501' ? 403 : code === '40001' ? 409 : code === '54000' ? 429 : code === '22023' ? 400 : 503);
  }
  try { const result: unknown = await response.json(); return result; } catch { throw new MediaError(503); }
 }
 return {
  rpc: (name: string, input: Readonly<Record<string, unknown>>, token?: string): Promise<unknown> => {
   if (!/^[a-z_]+$/.test(name)) throw new MediaError(503);
   return call(`${config.restUrl}/rpc/${name}`, JSON.stringify(input), 'application/json', token);
  },
  put: async (path: string, bytes: Uint8Array): Promise<void> => {
   if (await call(`${config.restUrl}/rpc/assert_media_writes_open`, '{}', 'application/json') !== true) throw new MediaError(503);
   await call(`${config.storageUrl}/object/${bucket}/${objectPath(path)}`, new Uint8Array(bytes), 'image/jpeg');
  },
  remove: async (paths: readonly string[]): Promise<void> => { await call(`${config.storageUrl}/object/${bucket}`, JSON.stringify({ prefixes: paths.map(objectPath) }), 'application/json', undefined, 'DELETE'); },
  sign: async (path: string): Promise<string> => {
   const result = await call(`${config.storageUrl}/object/sign/${bucket}/${objectPath(path)}`, JSON.stringify({ expiresIn: 60 }), 'application/json');
   if (!isRecord(result) || typeof result['signedURL'] !== 'string' || !result['signedURL'].startsWith(`/object/sign/${bucket}/`)) throw new MediaError(503);
   return `${config.storagePublicUrl}${result['signedURL']}`;
  },
 };
}
export async function cleanupImages(backend: MediaBackend): Promise<void> {
 const jobs = await backend.rpc('claim_image_cleanup', {});
 if (!Array.isArray(jobs) || jobs.length > 10) throw new MediaError(503);
 for (const job of jobs) {
  if (!isRecord(job) || typeof job['imageId'] !== 'string' || typeof job['leaseId'] !== 'string') throw new MediaError(503);
  let succeeded = true;
  try { await backend.remove([objectPath(job['displayPath']), objectPath(job['thumbnailPath'])]); }
  catch (error: unknown) { if (!(error instanceof MediaError)) throw error; succeeded = false; }
  await backend.rpc('finish_image_cleanup', { image_id: job['imageId'], lease_id: job['leaseId'], succeeded });
 }
}
