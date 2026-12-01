// Compresión de fotos de evidencia antes de subirlas. 2560 px por lado y JPEG 0,85 conservan legibles seriales, etiquetas,
// golpes y rayones; una foto de celular de 4–8 MB queda en ~0,5–1,5 MB. Si algo falla, se sube el original (las fotos son opcionales).
export const PHOTO_MAX_SIDE = 2560;
export const PHOTO_QUALITY = 0.85;
export const PHOTO_COMPRESS_FROM_BYTES = 1_200_000;

export function scaledSize(width: number, height: number, max = PHOTO_MAX_SIDE) {
  const k = Math.min(1, max / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}
export function needsCompression(bytes: number, width: number, height: number) {
  return bytes > PHOTO_COMPRESS_FROM_BYTES || Math.max(width, height) > PHOTO_MAX_SIDE;
}

export async function compressPhoto(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || typeof createImageBitmap !== "function") return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    try {
      if (!needsCompression(file.size, bitmap.width, bitmap.height)) return file;
      const { width, height } = scaledSize(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext("2d"); if (!ctx) return file;
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, width, height); // PNG con transparencia → fondo blanco en JPEG
      ctx.imageSmoothingQuality = "high"; ctx.drawImage(bitmap, 0, 0, width, height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", PHOTO_QUALITY));
      if (!blob || blob.size >= file.size) return file;
      return new File([blob], file.name.replace(/\.[a-z0-9]+$/i, "") + ".jpg", { type: "image/jpeg", lastModified: file.lastModified });
    } finally { bitmap.close(); }
  } catch { return file; }
}
