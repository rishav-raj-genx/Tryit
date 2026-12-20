export interface ScreenshotInput { readonly projectId: string; readonly requestId: string; readonly expectedRevision: number; readonly alt: string }
export interface ScreenshotReservation { readonly imageId: string; readonly status: 'pending' | 'ready'; readonly revision: number }
export type ScreenshotVariant = 'display' | 'thumbnail';
export class MediaError extends Error {
 readonly status: 400 | 403 | 409 | 429 | 503;
 readonly participationPaused: boolean;
 constructor(status: 400 | 403 | 409 | 429 | 503, participationPaused: boolean = false) { super('Screenshot request could not be completed.'); this.name = 'MediaError'; this.status = status; this.participationPaused = participationPaused; }
}
export function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
export function uuid(value: unknown): value is string { return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value); }
export function parseScreenshotInput(value: unknown): ScreenshotInput {
 if (!isRecord(value) || Object.keys(value).length !== 4 || !uuid(value['projectId']) || !uuid(value['requestId']) || typeof value['expectedRevision'] !== 'number'
  || !Number.isSafeInteger(value['expectedRevision']) || value['expectedRevision'] < 0 || value['expectedRevision'] > 2147483647 || typeof value['alt'] !== 'string') throw new MediaError(400);
 const alt = value['alt'].normalize('NFC').replace(/\r\n?/g, '\n').trim();
 if (!alt || Array.from(alt).length > 200 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(alt)) throw new MediaError(400);
 return { projectId: value['projectId'], requestId: value['requestId'], expectedRevision: value['expectedRevision'], alt };
}
export function parseReservation(value: unknown): ScreenshotReservation {
 if (!isRecord(value) || !uuid(value['imageId']) || (value['status'] !== 'pending' && value['status'] !== 'ready')
  || typeof value['revision'] !== 'number' || !Number.isSafeInteger(value['revision']) || value['revision'] < 0) throw new MediaError(503);
 return { imageId: value['imageId'], status: value['status'], revision: value['revision'] };
}
export function objectPath(value: unknown): string {
 if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/(display|thumbnail)\.jpg$/.test(value)) throw new MediaError(503);
 return value;
}
