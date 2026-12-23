import { detectContentType } from '@nestjs/storage';

/** Tipos de imagen que acepta el catálogo. */
export const ALLOWED_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type AllowedImageType = (typeof ALLOWED_IMAGE_TYPES)[number];

const EXTENSIONS: Record<AllowedImageType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Extensión (sin punto) de la clave del objeto: `jpg`, `png` o `webp`. */
export function imageExtension(type: AllowedImageType): string {
  return EXTENSIONS[type];
}

/**
 * Tipo de la imagen según su firma (primeros bytes), no según lo que declaró
 * el cliente. `undefined` si no es JPEG, PNG ni WebP (GIF, texto, vacío…).
 */
export function detectImageType(
  bytes: Uint8Array,
): AllowedImageType | undefined {
  const type = detectContentType(bytes);
  return (ALLOWED_IMAGE_TYPES as readonly string[]).includes(type ?? '')
    ? (type as AllowedImageType)
    : undefined;
}
