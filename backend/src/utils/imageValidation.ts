const MAX_IMAGE_SIZE_BYTES = 2 * 1024 * 1024;

export function getImageValidationError(imageData: unknown): string | null {
  if (imageData === undefined || imageData === '') return null;
  if (typeof imageData !== 'string') return 'Photo must be a JPEG or PNG image.';

  const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(imageData);
  if (!match) return 'Photo must be a JPEG or PNG image.';

  const image = Buffer.from(match[2], 'base64');
  if (!image.length || image.toString('base64') !== match[2]) {
    return 'Photo data is invalid.';
  }
  if (image.length >= MAX_IMAGE_SIZE_BYTES) {
    return 'Photo must be smaller than 2 MB.';
  }

  const isJpeg = match[1].toLowerCase() === 'jpeg'
    && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
  const isPng = match[1].toLowerCase() === 'png'
    && image.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return isJpeg || isPng ? null : 'Photo contents do not match the JPEG or PNG format.';
}
