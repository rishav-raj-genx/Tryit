import { ImageInputError, MAX_IMAGE_BYTES } from './image-input.ts';
import { isServiceRequest } from './service-headers.ts';
import { processImage } from './image-codec.ts';
import { cleanupImages, type MediaBackend, type MediaConfiguration } from './media-backend.ts';
import { MediaError, isRecord, objectPath, parseReservation, parseScreenshotInput, uuid } from './media-contracts.ts';
export type MediaRoute = 'process-image' | 'media-access' | 'cleanup-images';
async function limitedBody(request: Request): Promise<Uint8Array> {
 const limit = MAX_IMAGE_BYTES + 20_000;
 const length = request.headers.get('content-length');
 if ((length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) || !request.body) throw new MediaError(400);
 const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let total = 0;
 let timer: ReturnType<typeof setTimeout> | undefined;
 const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { reject(new MediaError(503)); }, 10_000); });
 try {
  for (;;) { const chunk = await Promise.race([reader.read(), deadline]); if (chunk.done) break; total += chunk.value.length; if (total > limit) { await reader.cancel(); throw new MediaError(400); } chunks.push(chunk.value); }
 } finally { if (timer !== undefined) clearTimeout(timer); await reader.cancel(); reader.releaseLock(); }
 const result = new Uint8Array(total); let offset = 0; for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; } return result;
}
function authorization(request: Request): string {
 const header = request.headers.get('authorization');
 if (!header || !/^Bearer [A-Za-z0-9_.-]+$/.test(header)) throw new MediaError(403);
 return header.slice(7);
}
export function createMediaHandler(route: MediaRoute, backend: MediaBackend, config: MediaConfiguration): (request: Request) => Promise<Response> {
 let busy = false;
 return async (request: Request): Promise<Response> => {
  const headers = { 'cache-control': 'private, no-store', 'access-control-allow-origin': config.allowedOrigin, 'vary': 'Origin', 'x-content-type-options': 'nosniff' };
  if (request.headers.has('origin') && request.headers.get('origin') !== config.allowedOrigin) return Response.json({ error: 'media_denied' }, { status: 403, headers });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, 'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS', 'access-control-allow-headers': 'authorization,apikey,content-type' } });
  let reservationId: string | null = null; let claimed = false; let acquired = false;
  try {
   if (route === 'process-image') {
    if (request.method !== 'POST') throw new MediaError(400);
    const token = authorization(request);
    if (busy) throw new MediaError(429); busy = true; acquired = true;
    const bytes = await limitedBody(request); const contentType = request.headers.get('content-type');
    if (!contentType?.startsWith('multipart/form-data;')) throw new MediaError(400);
    const form = await new Response(new Uint8Array(bytes), { headers: { 'content-type': contentType } }).formData();
    if (Array.from(form.keys()).length !== 2) throw new MediaError(400);
    const metadata = form.get('metadata'); const file = form.get('image');
    if (typeof metadata !== 'string' || metadata.length > 2000 || typeof file === 'string' || file === null || file.size > MAX_IMAGE_BYTES) throw new MediaError(400);
    let input: unknown; try { input = JSON.parse(metadata); } catch { throw new MediaError(400); }
    const validated = parseScreenshotInput(input);
    const reservation = parseReservation(await backend.rpc('reserve_project_image', { input: validated }, token)); reservationId = reservation.imageId;
    if (reservation.status === 'ready') return Response.json(reservation, { headers });
    const work = await backend.rpc('claim_project_image', { image_id: reservation.imageId }); claimed = true;
    if (!isRecord(work)) throw new MediaError(503);
    const output = processImage(new Uint8Array(await file.arrayBuffer()), file.type);
    await backend.put(objectPath(work['displayPath']), output.display.bytes);
    await backend.put(objectPath(work['thumbnailPath']), output.thumbnail.bytes);
    const result = await backend.rpc('complete_project_image', { input: { imageId: reservation.imageId,
     displayWidth: output.display.width, displayHeight: output.display.height, displayBytes: output.display.bytes.length,
     thumbnailWidth: output.thumbnail.width, thumbnailHeight: output.thumbnail.height, thumbnailBytes: output.thumbnail.bytes.length } });
    return Response.json(result, { headers });
   }
   if (route === 'cleanup-images') {
    if (request.method !== 'POST' || !isServiceRequest(request, config.serviceKey)) throw new MediaError(403);
    await cleanupImages(backend); return Response.json({ cleaned: true }, { headers });
   }
   if (request.method === 'DELETE') {
    const token = authorization(request); const body: unknown = JSON.parse(new TextDecoder().decode(await limitedBody(request)));
    if (!isRecord(body) || Object.keys(body).length !== 2 || !uuid(body['imageId']) || typeof body['expectedRevision'] !== 'number' || !Number.isSafeInteger(body['expectedRevision'])) throw new MediaError(400);
    await backend.rpc('remove_project_image', { input: body }, token); await cleanupImages(backend); return Response.json({ removed: true }, { headers });
   }
   if (request.method !== 'GET') throw new MediaError(400);
   const url = new URL(request.url); const imageId = url.searchParams.get('imageId'); const variant = url.searchParams.get('variant');
   if (Array.from(url.searchParams.keys()).length !== 2 || !uuid(imageId) || (variant !== 'display' && variant !== 'thumbnail')) throw new MediaError(400);
   const resolve = async (): Promise<string> => {
    let target = await backend.rpc('public_image_target', { image_id: imageId, variant });
    if (target === null && request.headers.has('authorization')) target = await backend.rpc('own_image_target', { image_id: imageId, variant }, authorization(request));
    if (!isRecord(target)) throw new MediaError(403);return objectPath(target['path']);
   };
   const path = await resolve(); const signedUrl = await backend.sign(path);
   if (await resolve() !== path) throw new MediaError(403);
   return Response.json({ url: signedUrl, expiresIn: 60 }, { headers });
  } catch (error: unknown) {
   if (claimed && reservationId) {
    try { await backend.rpc('fail_project_image', { image_id: reservationId }); await cleanupImages(backend); }
    catch { return Response.json({ error: 'media_unavailable_cleanup_pending' }, { status: 503, headers }); }
   }
   const status = error instanceof MediaError ? error.status : error instanceof ImageInputError || error instanceof SyntaxError || error instanceof TypeError ? 400 : 503;
   if (error instanceof MediaError && error.participationPaused) return Response.json({error:'participation_paused'},{status:503,headers});
   return Response.json({ error: status === 400 ? 'invalid_screenshot' : status === 403 ? 'media_denied' : status === 409 ? 'revision_conflict' : status === 429 ? 'screenshot_limit' : 'media_unavailable' }, { status, headers });
  } finally { if (acquired) busy = false; }
 };
}
