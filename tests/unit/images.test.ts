import { expect, it } from 'vitest';
import { appendPngChunk, imageFixture, jpegExif, pngChunk } from '../../scripts/media-fixtures.ts';
import { inspectImage } from '../../supabase/functions/_shared/image-input.ts';
import { processImage } from '../../supabase/functions/_shared/image-codec.ts';
import { parseScreenshotInput } from '../../supabase/functions/_shared/media-contracts.ts';
const png = imageFixture('png'); const jpeg = imageFixture('jpeg'); const webp = imageFixture('webp');
it.each([png, jpeg, webp])('decodes/re-encodes validated bytes into two bounded metadata-free JPEGs', (fixture) => {
 const checked = inspectImage(fixture.bytes, fixture.mime);expect([checked.width, checked.height]).toEqual([32, 24]);
 const output = processImage(fixture.bytes, fixture.mime);
 for (const [variant, budget] of [[output.display, 180_000], [output.thumbnail, 20_000]] as const) {
  expect(variant.bytes.length).toBeLessThanOrEqual(budget);expect(inspectImage(variant.bytes, 'image/jpeg').format).toBe('jpeg');
 }
});
it('strips actual synthetic EXIF GPS directory and PNG textual/EXIF metadata before decoding', () => {
 const withExif = jpegExif(jpeg.bytes);expect(new TextDecoder().decode(withExif)).toContain('Exif');
 const checked = inspectImage(withExif, 'image/jpeg');expect(new TextDecoder().decode(checked.bytes)).not.toContain('Exif');
 const output = processImage(withExif, 'image/jpeg');expect(new TextDecoder().decode(output.display.bytes)).not.toContain('Exif');
 const tagged = appendPngChunk(appendPngChunk(png.bytes, 'tEXt', new TextEncoder().encode('GPS\0synthetic-marker')), 'eXIf', withExif.subarray(12, 40));
 expect(new TextDecoder().decode(inspectImage(tagged, 'image/png').bytes)).not.toContain('synthetic-marker');
 expect(processImage(tagged, 'image/png').display.bytes).toEqual(processImage(png.bytes, 'image/png').display.bytes);
});
it.each([new Uint8Array(2_000_001), new Uint8Array(0), new TextEncoder().encode('<svg onload="alert(1)"></svg>'), new TextEncoder().encode('GIF89a-not-a-still-image')])('rejects oversized/active/unsupported bytes', (bytes) => { expect(() => inspectImage(bytes, 'image/png')).toThrow(); });
it('rejects MIME spoofing, truncation, trailing payloads and corrupt CRC/entropy', () => {
 expect(() => inspectImage(jpeg.bytes, 'image/png')).toThrow();
 for (const fixture of [png, jpeg, webp]) {
  expect(() => processImage(fixture.bytes.subarray(0, -2), fixture.mime)).toThrow();
  const appended = new Uint8Array(fixture.bytes.length + 1);appended.set(fixture.bytes);expect(() => inspectImage(appended, fixture.mime)).toThrow();
 }
 const corrupt = png.bytes.slice();corrupt[corrupt.length - 5] = 1;expect(() => inspectImage(corrupt, 'image/png')).toThrow();
 const broken = new Uint8Array([...png.bytes.subarray(0, 33), ...pngChunk('IDAT', new Uint8Array([1, 2, 3])), ...png.bytes.subarray(-12)]);
 expect(inspectImage(broken, 'image/png').width).toBe(32);expect(() => processImage(broken, 'image/png')).toThrow();
});
it('rejects animation chunks anywhere and checks dimensions before decoder construction', () => {
 for (const chunk of ['acTL', 'fcTL', 'fdAT']) expect(() => inspectImage(appendPngChunk(png.bytes, chunk, new Uint8Array(8)), 'image/png')).toThrow();
 const hugeHeader = png.bytes.slice(16, 29);new DataView(hugeHeader.buffer).setUint32(0, 4_000_001);
 const bomb = new Uint8Array([...png.bytes.subarray(0, 8), ...pngChunk('IHDR', hugeHeader), ...png.bytes.subarray(33)]);
 expect(() => inspectImage(bomb, 'image/png')).toThrow();
 const animated = new Uint8Array(30);animated.set(new TextEncoder().encode('RIFF'));new DataView(animated.buffer).setUint32(4, 22, true);animated.set(new TextEncoder().encode('WEBPVP8X'), 8);new DataView(animated.buffer).setUint32(16, 10, true);animated[20] = 2;
 expect(() => inspectImage(animated, 'image/webp')).toThrow();
});
it('requires bounded plain-text alt and UUID/revision fields without ownership/signing input', () => {
 const input = { projectId: '30000000-0000-4000-8000-000000000001', requestId: '40000000-0000-4000-8000-000000000001', expectedRevision: 0, alt: ' e\u0301 ' };
 expect(parseScreenshotInput(input).alt).toBe('é');
 for (const value of [{ ...input, alt: '' }, { ...input, alt: 'a'.repeat(201) }, { ...input, alt: 'b\u202e' }, { ...input, ownerId: input.projectId }, { ...input, expectedRevision: 0.5 }, { ...input, expiresIn: 3600 }]) expect(() => parseScreenshotInput(value)).toThrow();
});

it('keeps the server pixel ceiling while permitting bounded browser preparation', () => {
 const retina = imageFixture('png', 2940, 1912);
 expect(() => inspectImage(retina.bytes, retina.mime)).toThrow();
 expect(inspectImage(retina.bytes, retina.mime, 16_000_000).width).toBe(2940);
 expect(() => inspectImage(retina.bytes, retina.mime, 16_000_001)).toThrow();
 const animated = appendPngChunk(retina.bytes, 'acTL', new Uint8Array(8));
 expect(() => inspectImage(animated, retina.mime, 16_000_000)).toThrow();
});
