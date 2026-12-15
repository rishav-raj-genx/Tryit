import { PhotonImage } from '@cf-wasm/photon/node';
export interface ImageFixture { readonly bytes: Uint8Array; readonly mime: string; readonly width: number; readonly height: number }
export function fixturePixels(width: number, height: number, noisy = false): Uint8Array {
 const bytes = new Uint8Array(width * height * 4); let seed = 17;
 for (let offset = 0; offset < bytes.length; offset += 4) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const x = (offset / 4) % width; const y = Math.floor(offset / 4 / width);
  bytes[offset] = noisy ? seed & 255 : Math.floor(x / Math.max(1, width - 1) * 255);
  bytes[offset + 1] = noisy ? (seed >>> 8) & 255 : Math.floor(y / Math.max(1, height - 1) * 255);
  bytes[offset + 2] = noisy ? (seed >>> 16) & 255 : 100; bytes[offset + 3] = 255;
 } return bytes;
}
export function imageFixture(format: 'jpeg' | 'png' | 'webp', width = 32, height = 24, noisy = false): ImageFixture {
 const image = new PhotonImage(fixturePixels(width, height, noisy), width, height);
 try {
  let bytes: Uint8Array;
  if (format === 'png') bytes = image.get_bytes();
  else if (format === 'webp') bytes = image.get_bytes_webp();
  else { bytes = image.get_bytes_jpeg(70); for (const quality of [40, 20, 10]) { if (bytes.length <= 2_000_000) break; bytes = image.get_bytes_jpeg(quality); } }
  return { bytes, mime: `image/${format}`, width, height };
 } finally { image.free(); }
}
export function pngChunk(type: string, data: Uint8Array): Uint8Array {
 const result = new Uint8Array(data.length + 12); const view = new DataView(result.buffer);
 view.setUint32(0, data.length);result.set(new TextEncoder().encode(type), 4);result.set(data, 8);
 let crc = 0xffffffff; for (const byte of result.subarray(4, result.length - 4)) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
 view.setUint32(result.length - 4, (crc ^ 0xffffffff) >>> 0);return result;
}
export function appendPngChunk(bytes: Uint8Array, type: string, data: Uint8Array): Uint8Array {
 const chunk = pngChunk(type, data); const result = new Uint8Array(bytes.length + chunk.length); result.set(bytes.subarray(0, -12)); result.set(chunk, bytes.length - 12);result.set(bytes.subarray(-12), bytes.length - 12 + chunk.length);return result;
}
export function jpegExif(bytes: Uint8Array): Uint8Array {
 const tiff = new Uint8Array(92); const view = new DataView(tiff.buffer);tiff.set([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
 view.setUint16(8, 1, true);view.setUint16(10, 0x8825, true);view.setUint16(12, 4, true);view.setUint32(14, 1, true);view.setUint32(18, 26, true);
 view.setUint16(26, 3, true);view.setUint16(28, 0, true);view.setUint16(30, 1, true);view.setUint32(32, 4, true);tiff.set([2, 3, 0, 0], 36);
 view.setUint16(40, 1, true);view.setUint16(42, 2, true);view.setUint32(44, 2, true);tiff.set([78, 0], 48);
 view.setUint16(52, 2, true);view.setUint16(54, 5, true);view.setUint32(56, 3, true);view.setUint32(60, 68, true);
 [12, 34, 56].forEach((number, index) => { view.setUint32(68 + index * 8, number, true); view.setUint32(72 + index * 8, 1, true); });
 const payload = new Uint8Array(6 + tiff.length);payload.set([69, 120, 105, 102, 0, 0]);payload.set(tiff, 6);
 const segment = new Uint8Array(payload.length + 4);segment.set([0xff, 0xe1]);new DataView(segment.buffer).setUint16(2, payload.length + 2);segment.set(payload, 4);
 const output = new Uint8Array(bytes.length + segment.length);output.set(bytes.subarray(0, 2));output.set(segment, 2);output.set(bytes.subarray(2), segment.length + 2);return output;
}
