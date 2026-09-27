import { randomBytes } from 'crypto';
import path from 'path';
import sharp from 'sharp';

/**
 * Guards shared by every route that writes into or deletes from `public/photos`.
 *
 * Until these existed each upload route sanitised (or didn't) on its own: one
 * stripped whitespace, one stripped non-alphanumerics, the deletes joined the
 * caller's filename straight onto the photos directory. The receipt route had
 * an extension whitelist and a size cap; the rest accepted anything, including
 * `../` in a crafted multipart filename and SVGs that the photo route then
 * served as `image/svg+xml` from the site's own origin.
 */

export const PHOTOS_DIR = path.join(process.cwd(), 'public/photos');

/** Raster formats the photo route can serve safely and sharp can resize. */
export const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'heic']);

/** 25 MB — a phone's full-resolution photo is 3–8 MB; nothing legitimate is bigger. */
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export function extensionOf(filename: string): string {
    return (filename.split('.').pop() ?? '').toLowerCase();
}

/**
 * A filename safe to write under the photos directory: a timestamp, a random
 * tag and a whitelisted image extension. Returns null when the upload is not an
 * image we serve.
 *
 * The original name is deliberately dropped (v0.10.39): photo URLs are public,
 * and a phone's filename can carry a date, a device or a place.
 */
export function safeImageFilename(original: string, prefix = ''): string | null {
    const ext = extensionOf(path.basename(original || ''));
    if (!IMAGE_EXTENSIONS.has(ext)) return null;
    return `${prefix}${Date.now()}-${randomBytes(4).toString('hex')}.${ext === 'heic' ? 'jpg' : ext}`;
}

interface CleanImage {
    data: Buffer;
    extension: string;
    filename: string;
}

/**
 * Stored photos can be downloaded at full resolution. Apply EXIF orientation
 * before sharp removes metadata and never write the original on decode failure.
 * Keep all frames of animated GIF and WebP files. HEIC needs a decoder and is
 * converted to JPEG for browsers that cannot display HEIC.
 */
export async function processImageUpload(file: File, prefix = ''): Promise<CleanImage | { error: string }> {
    const problem = rejectUpload(file);
    if (problem) return { error: problem };

    const ext = extensionOf(file.name);
    const filename = safeImageFilename(file.name, prefix);
    if (!filename) return { error: 'Unsupported image type' };

    const extension = extensionOf(filename);
    const input = Buffer.from(await file.arrayBuffer());
    try {
        const image = sharp(input, { animated: true });
        const { format, compression } = await image.metadata();
        const detected = format === 'heif' ? (compression === 'av1' ? 'avif' : 'heic') : format;
        if (detected !== (ext === 'jpg' ? 'jpeg' : ext)) {
            return { error: 'The image format does not match the filename' };
        }
        image.autoOrient();
        switch (extension) {
            case 'jpg':
            case 'jpeg': image.jpeg({ quality: 90, mozjpeg: true }); break;
            case 'png': image.png(); break;
            case 'gif': image.gif(); break;
            case 'webp': image.webp({ quality: 90 }); break;
            case 'avif': image.avif({ quality: 70 }); break;
            default: return { error: 'Unsupported image type' };
        }
        return { filename, extension, data: await image.toBuffer() };
    } catch {
        return { error: 'The image could not be processed. Try exporting it as a JPEG or PNG.' };
    }
}

/** Reasons an upload is refused, as a message for the client, or null when it is fine. */
export function rejectUpload(file: File | null | undefined): string | null {
    if (!file) return 'No file provided';
    if (file.size === 0) return 'The file is empty';
    if (file.size > MAX_IMAGE_BYTES) return 'The file is larger than 25MB';
    if (!IMAGE_EXTENSIONS.has(extensionOf(file.name))) {
        return 'Use a JPG, PNG, GIF, WebP, AVIF or HEIC image';
    }
    if (file.type && !file.type.startsWith('image/')) return 'That is not an image';
    return null;
}

/**
 * Resolve a stored filename (possibly with a subfolder, e.g. `nav-cards/x.jpg`
 * or `receipts/y.pdf`) to an absolute path, refusing anything that escapes the
 * photos directory. Returns null when it would.
 */
export function resolveInPhotos(relative: string): string | null {
    if (!relative || relative.includes('\0')) return null;
    const full = path.resolve(PHOTOS_DIR, relative);
    if (full !== PHOTOS_DIR && !full.startsWith(PHOTOS_DIR + path.sep)) return null;
    return full;
}
