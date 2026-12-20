export type ImageFormat = 'jpeg' | 'png' | 'webp';
export interface InspectedImage { readonly format: ImageFormat; readonly width: number; readonly height: number; readonly bytes: Uint8Array }
export const MAX_IMAGE_BYTES = 2_000_000;
export const MAX_IMAGE_PIXELS = 4_000_000;
export class ImageInputError extends Error { constructor() { super('Use a valid, nonanimated JPEG, PNG or WebP image up to 2 MB and 4 megapixels.'); this.name = 'ImageInputError'; } }
function invalid(): never { throw new ImageInputError(); }
function dimensions(width: number, height: number, maxPixels: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > maxPixels) invalid();
}
function join(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0; for (const part of parts) { result.set(part, offset); offset += part.length; } return result;
}
function word(bytes: Uint8Array, offset: number, length: number): string { return String.fromCharCode(...bytes.subarray(offset, offset + length)); }
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const value of bytes) { crc ^= value; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
function png(bytes: Uint8Array, maxPixels: number): InspectedImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8; let width = 0; let height = 0; let data = false; let ended = false; let chunks = 0;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length || ++chunks > 1024) invalid();
    const length = view.getUint32(offset); const type = word(bytes, offset + 4, 4); const end = offset + length + 12;
    if (end > bytes.length || !/^[A-Za-z]{4}$/.test(type)) invalid();
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) invalid();
      width = view.getUint32(offset + 8); height = view.getUint32(offset + 12); dimensions(width, height, maxPixels);
      const depth = bytes[offset + 16]; const color = bytes[offset + 17];
      if (depth === undefined || color === undefined || ![1, 2, 4, 8, 16].includes(depth) || ![0, 2, 3, 4, 6].includes(color)
        || bytes[offset + 18] !== 0 || bytes[offset + 19] !== 0 || ![0, 1].includes(bytes[offset + 20] ?? -1)) invalid();
    } else if (!width || type === 'acTL' || type === 'fcTL' || type === 'fdAT') invalid();
    if (crc32(bytes.subarray(offset + 4, end - 4)) !== view.getUint32(end - 4)) invalid();
    if (type === 'IDAT') data = true;
    if (type === 'IEND') { if (length !== 0 || !data || end !== bytes.length) invalid(); ended = true; }
    if (['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(type)) parts.push(bytes.subarray(offset, end));
    else if (type[0] === type[0]?.toUpperCase()) invalid();
    offset = end;
  }
  if (!ended) invalid();
  return { format: 'png', width, height, bytes: join(parts) };
}
function jpeg(bytes: Uint8Array, maxPixels: number): InspectedImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2; let width = 0; let height = 0; let scans = 0; let markers = 0; let ended = false;
  while (offset < bytes.length) {
    const start = offset;
    if (bytes[offset++] !== 0xff) invalid();
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++]; if (marker === undefined || ++markers > 512) invalid();
    if (marker === 0xd9) { if (!width || !scans || offset !== bytes.length) invalid(); parts.push(bytes.subarray(start, offset)); ended = true; break; }
    if (marker === 0xd8 || marker === 0 || marker === 1 || (marker >= 0xd0 && marker <= 0xd7) || offset + 2 > bytes.length) invalid();
    const length = view.getUint16(offset); const end = offset + length;
    if (length < 2 || end > bytes.length) invalid();
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (![0xc0, 0xc2].includes(marker) || width || length < 8 || bytes[offset + 2] !== 8 || ![1, 3].includes(bytes[offset + 7] ?? -1)) invalid();
      height = view.getUint16(offset + 3); width = view.getUint16(offset + 5); dimensions(width, height, maxPixels);
    }
    if (!(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe) parts.push(bytes.subarray(start, end));
    offset = end;
    if (marker === 0xda) {
      if (!width || ++scans > 16) invalid();
      const entropy = offset;
      while (offset < bytes.length) {
        if (bytes[offset] !== 0xff) { offset += 1; continue; }
        const next = bytes[offset + 1];
        if (next === 0 || (next !== undefined && next >= 0xd0 && next <= 0xd7)) { offset += 2; continue; }
        break;
      }
      parts.push(bytes.subarray(entropy, offset));
    }
  }
  if (!ended) invalid();
  return { format: 'jpeg', width, height, bytes: join(parts) };
}
function webp(bytes: Uint8Array, maxPixels: number): InspectedImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(4, true) + 8 !== bytes.length) invalid();
  let offset = 12; let width = 0; let height = 0; let frames = 0; let canvasWidth = 0; let canvasHeight = 0;
  const parts: Uint8Array[] = [];
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) invalid();
    const type = word(bytes, offset, 4); const length = view.getUint32(offset + 4, true); const start = offset + 8; const end = start + length + (length & 1);
    if (end > bytes.length || type === 'ANIM' || type === 'ANMF') invalid();
    if (type === 'VP8X') {
      if (offset !== 12 || length !== 10 || ((bytes[start] ?? 0) & 2)) invalid();
      canvasWidth = 1 + (view.getUint32(start + 4, true) & 0xffffff); canvasHeight = 1 + (view.getUint32(start + 6, true) >>> 8); dimensions(canvasWidth, canvasHeight, maxPixels);
    } else if (type === 'VP8 ') {
      if (++frames !== 1 || length < 10 || ((bytes[start] ?? 1) & 1) || word(bytes, start + 3, 3) !== '\x9d\x01\x2a') invalid();
      width = view.getUint16(start + 6, true) & 0x3fff; height = view.getUint16(start + 8, true) & 0x3fff; dimensions(width, height, maxPixels);
    } else if (type === 'VP8L') {
      if (++frames !== 1 || length < 5 || bytes[start] !== 0x2f) invalid();
      const packed = view.getUint32(start + 1, true); if (packed >>> 29) invalid();
      width = 1 + (packed & 0x3fff); height = 1 + ((packed >>> 14) & 0x3fff); dimensions(width, height, maxPixels);
    } else if (!['ALPH', 'EXIF', 'XMP ', 'ICCP'].includes(type)) invalid();
    if (type !== 'EXIF' && type !== 'XMP ' && type !== 'ICCP') parts.push(bytes.slice(offset, end));
    offset = end;
  }
  if (!frames || (canvasWidth && (canvasWidth !== width || canvasHeight !== height))) invalid();
  // Clear stripped metadata flags without changing alpha or the validated canvas.
  for (const part of parts) if (word(part, 0, 4) === 'VP8X') part[8] = (part[8] ?? 0) & ~0x2c;
  const header = bytes.slice(0, 12); const size = 4 + parts.reduce((total, part) => total + part.length, 0);
  new DataView(header.buffer).setUint32(4, size, true);
  return { format: 'webp', width, height, bytes: join([header, ...parts]) };
}
export function inspectImage(bytes: Uint8Array, contentType: string, maxPixels: number = MAX_IMAGE_PIXELS): InspectedImage {
  if (!Number.isSafeInteger(maxPixels) || maxPixels < 1 || maxPixels > 16_000_000) invalid();
  if (bytes.length < 12 || bytes.length > MAX_IMAGE_BYTES) invalid();
  let result: InspectedImage;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) result = jpeg(bytes, maxPixels);
  else if (word(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') result = png(bytes, maxPixels);
  else if (word(bytes, 0, 4) === 'RIFF' && word(bytes, 8, 4) === 'WEBP') result = webp(bytes, maxPixels);
  else return invalid();
  if (contentType !== ({ jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[result.format])) invalid();
  return result;
}
