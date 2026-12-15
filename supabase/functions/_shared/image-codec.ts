import { PhotonImage, SamplingFilter, resize } from '@cf-wasm/photon/others';
import { ImageInputError, inspectImage } from './image-input.ts';
export interface ImageVariant { readonly bytes: Uint8Array; readonly width: number; readonly height: number }
export interface ProcessedImage { readonly display: ImageVariant; readonly thumbnail: ImageVariant }
function variant(image: PhotonImage, maximum: number, budget: number): ImageVariant {
  // At most three bounded encodes; fail rather than store an over-budget image.
  for (const [index, size] of [maximum, Math.floor(maximum * 0.75), Math.floor(maximum * 0.5)].entries()) {
    const scale = Math.min(1, size / Math.max(image.get_width(), image.get_height()));
    const width = Math.max(1, Math.round(image.get_width() * scale)); const height = Math.max(1, Math.round(image.get_height() * scale));
    const output = resize(image, width, height, SamplingFilter.Triangle);
    try {
      const pixels = output.get_raw_pixels();
      for (let offset = 0; offset < pixels.length; offset += 4) {
        const alpha = (pixels[offset + 3] ?? 255) / 255;
        for (let channel = 0; channel < 3; channel += 1) pixels[offset + channel] = Math.round((pixels[offset + channel] ?? 0) * alpha + 255 * (1 - alpha));
        pixels[offset + 3] = 255;
      }
      const flattened = new PhotonImage(pixels, width, height);
      try { const bytes = flattened.get_bytes_jpeg(72 - index * 12); if (bytes.length <= budget) return { bytes, width, height }; }
      finally { flattened.free(); }
    } finally { output.free(); }
  }
  throw new ImageInputError();
}
export function processImage(bytes: Uint8Array, contentType: string): ProcessedImage {
  const inspected = inspectImage(bytes, contentType);
  let image: PhotonImage;
  try { image = PhotonImage.new_from_byteslice(inspected.bytes); } catch { throw new ImageInputError(); }
  try {
    if (image.get_width() !== inspected.width || image.get_height() !== inspected.height) throw new ImageInputError();
    return { display: variant(image, 1280, 180_000), thumbnail: variant(image, 256, 20_000) };
  } finally { image.free(); }
}
