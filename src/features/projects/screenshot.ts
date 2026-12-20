import { ImageInputError, inspectImage, MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS } from '../../lib/image-input';

export class ScreenshotInputError extends Error {
  constructor(message: string) { super(message); this.name = 'ScreenshotInputError'; }
}

export async function prepareScreenshot(file: File): Promise<File> {
  let source: ReturnType<typeof inspectImage>;
  try {
    if (file.size > MAX_IMAGE_BYTES) throw new ImageInputError();
    source = inspectImage(new Uint8Array(await file.arrayBuffer()), file.type, 16_000_000);
  } catch (error: unknown) {
    if (error instanceof ImageInputError) throw new ScreenshotInputError('Choose a valid, nonanimated JPEG, PNG or WebP up to 2 MB and 16 megapixels.');
    throw new ScreenshotInputError('The screenshot could not be read. Select the file again.');
  }
  if (source.width * source.height <= MAX_IMAGE_PIXELS) return file;
  let image: ImageBitmap | null = null;
  try {
    image = await createImageBitmap(new Blob([new Uint8Array(source.bytes)], { type: file.type }));
    if (image.width !== source.width || image.height !== source.height) throw new Error('Unexpected image dimensions.');
    const scale = Math.min(1, 1920 / Math.max(source.width, source.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image preparation unavailable.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const output = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => { if (blob) resolve(blob); else reject(new Error('Image encoding unavailable.')); }, 'image/jpeg', 0.86);
    });
    if (output.size > MAX_IMAGE_BYTES) throw new Error('Prepared image exceeds the upload budget.');
    return new File([output], 'screenshot.jpg', { type: 'image/jpeg' });
  } catch {
    throw new ScreenshotInputError('This screenshot could not be resized. Export it at 1920 pixels on its longest side and try again.');
  } finally {
    image?.close();
  }
}
