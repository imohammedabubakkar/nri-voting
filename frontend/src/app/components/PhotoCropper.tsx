import { useRef, useState } from 'react';

const PHOTO_CROP_SIZE = 224;
const PHOTO_OUTPUT_SIZE = 512;
export const MAX_PHOTO_SIZE_BYTES = 2 * 1024 * 1024;

export function PhotoCropper({
  source,
  mimeType,
  onApply,
  onCancel,
  onError,
}: {
  source: string;
  mimeType: string;
  onApply: (photo: string) => void;
  onCancel: () => void;
  onError: (message: string) => void;
}) {
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const imageRef = useRef<HTMLImageElement>(null);
  const dragStart = useRef<{
    pointerId: number;
    x: number;
    y: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  const getImageSize = (scale: number) => {
    if (!dimensions) return { width: 0, height: 0 };
    const coverScale = Math.max(
      PHOTO_CROP_SIZE / dimensions.width,
      PHOTO_CROP_SIZE / dimensions.height,
    ) * scale;
    return {
      width: dimensions.width * coverScale,
      height: dimensions.height * coverScale,
    };
  };

  const clampOffset = (value: number, imageSize: number) => {
    const limit = Math.max(0, (imageSize - PHOTO_CROP_SIZE) / 2);
    return Math.max(-limit, Math.min(limit, value));
  };

  const handleZoomChange = (nextZoom: number) => {
    const imageSize = getImageSize(nextZoom);
    setZoom(nextZoom);
    setOffset({
      x: clampOffset(offset.x, imageSize.width),
      y: clampOffset(offset.y, imageSize.height),
    });
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dimensions) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStart.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      offsetX: offset.x,
      offsetY: offset.y,
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = dragStart.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const imageSize = getImageSize(zoom);
    setOffset({
      x: clampOffset(start.offsetX + event.clientX - start.x, imageSize.width),
      y: clampOffset(start.offsetY + event.clientY - start.y, imageSize.height),
    });
  };

  const stopDragging = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragStart.current = null;
  };

  const applyCrop = () => {
    const image = imageRef.current;
    if (!image || !dimensions) return;

    try {
      const canvas = document.createElement('canvas');
      canvas.width = PHOTO_OUTPUT_SIZE;
      canvas.height = PHOTO_OUTPUT_SIZE;
      const context = canvas.getContext('2d');
      if (!context) {
        onError('Could not prepare the photo crop.');
        return;
      }

      const imageSize = getImageSize(zoom);
      const outputScale = PHOTO_OUTPUT_SIZE / PHOTO_CROP_SIZE;
      const x = (PHOTO_OUTPUT_SIZE - imageSize.width * outputScale) / 2
        + offset.x * outputScale;
      const y = (PHOTO_OUTPUT_SIZE - imageSize.height * outputScale) / 2
        + offset.y * outputScale;
      context.drawImage(
        image,
        x,
        y,
        imageSize.width * outputScale,
        imageSize.height * outputScale,
      );

      const croppedPhoto = canvas.toDataURL(mimeType, mimeType === 'image/jpeg' ? 0.92 : undefined);
      const encodedPhoto = croppedPhoto.slice(croppedPhoto.indexOf(',') + 1);
      const padding = encodedPhoto.endsWith('==') ? 2 : encodedPhoto.endsWith('=') ? 1 : 0;
      const croppedSize = Math.floor(encodedPhoto.length * 3 / 4) - padding;
      if (croppedSize >= MAX_PHOTO_SIZE_BYTES) {
        onError('The cropped photo must be smaller than 2 MB. Try reducing the zoom or using a smaller image.');
        return;
      }
      onApply(croppedPhoto);
    } catch {
      onError('Could not prepare the photo crop.');
    }
  };

  const imageSize = getImageSize(zoom);

  return (
    <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 p-4">
      <p className="text-sm font-semibold text-gray-700 mb-3">Adjust photo</p>
      <div
        className="relative mx-auto overflow-hidden rounded-lg border border-gray-300 bg-gray-200 touch-none cursor-move select-none"
        style={{ width: PHOTO_CROP_SIZE, height: PHOTO_CROP_SIZE }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={stopDragging}
        onPointerCancel={stopDragging}
      >
        <img
          ref={imageRef}
          src={source}
          alt="Adjust photo crop"
          draggable={false}
          onLoad={event => setDimensions({
            width: event.currentTarget.naturalWidth,
            height: event.currentTarget.naturalHeight,
          })}
          onError={() => onError('Could not load the selected photo.')}
          className="pointer-events-none absolute left-1/2 top-1/2 max-w-none"
          style={{
            width: imageSize.width,
            height: imageSize.height,
            transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px)`,
          }}
        />
      </div>
      <p className="text-xs text-gray-500 text-center mt-2">Drag the photo to reposition it.</p>
      <div className="mt-3 flex items-center gap-3">
        <label htmlFor="photo-zoom" className="text-sm text-gray-700">Zoom</label>
        <input
          id="photo-zoom"
          type="range"
          min="1"
          max="3"
          step="0.05"
          value={zoom}
          onChange={event => handleZoomChange(Number(event.target.value))}
          disabled={!dimensions}
          className="flex-1 accent-orange-500"
        />
        <span className="w-10 text-right text-sm text-gray-600">{zoom.toFixed(1)}x</span>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900">
          Cancel
        </button>
        <button
          type="button"
          onClick={applyCrop}
          disabled={!dimensions}
          className="px-4 py-1.5 rounded-lg bg-orange-500 text-sm font-semibold text-white hover:bg-orange-600 disabled:opacity-50"
        >
          Apply Crop
        </button>
      </div>
    </div>
  );
}
