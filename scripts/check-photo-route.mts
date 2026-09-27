// Regression check for /api/photos/[...filepath].
//
//   npm run check:photos
//
// This route has broken twice: converting it to a catch-all for subfolder support
// left every "/thumb" URL returning 404, because the existence check ran against
// the raw request path ("<file>/thumb") instead of the file the thumb is derived
// from. That killed the admin slideshow picker and nav-card gallery thumbnails
// silently — the only symptom was broken-image icons.
import fs from 'fs';
import path from 'path';
import { tmpdir } from 'os';
import { NextRequest } from 'next/server';
import sharp from 'sharp';

// Routes resolve their storage paths at import time. Give the checks a private
// volume so even a failed test cannot affect the real photos or configuration.
const project = process.cwd();
const volume = fs.mkdtempSync(path.join(tmpdir(), 'wedding-photos-'));
process.chdir(volume);
const { GET } = await import('../src/app/api/photos/[...filepath]/route.ts');
const { processImageUpload, PHOTOS_DIR: photosDir } = await import('../src/lib/uploads.ts');
const FIXTURE = 'thumbtest-fixture.jpg';
const SUBDIR_FIXTURE = ['thumbtest-sub', 'nested.jpg'];
const fixturePath = path.join(photosDir, FIXTURE);
const subFixturePath = path.join(photosDir, ...SUBDIR_FIXTURE);
// Uploaded photos live in a Docker volume, so copy in a bundled jpeg instead.
const source = path.join(project, 'public/images/nav-defaults/photos.jpg');
// public/photos is a volume, not a tracked directory — on a fresh checkout (CI)
// it does not exist yet.
fs.mkdirSync(photosDir, { recursive: true });
fs.copyFileSync(source, fixturePath);
fs.mkdirSync(path.dirname(subFixturePath), { recursive: true });
fs.copyFileSync(source, subFixturePath);

const call = async (segments: string[], url = 'http://localhost/x') => {
    // Must be a NextRequest — the route reads request.nextUrl for the ?w= param.
    const req = new NextRequest(url);
    return GET(req, { params: Promise.resolve({ filepath: segments }) });
};

let failures = 0;
const check = (name: string, ok: boolean, detail: string) => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
    if (!ok) failures++;
};

try {
    // The bug: a "/thumb" suffix 404s because existsSync runs on "<file>/thumb".
    const thumb = await call([FIXTURE, 'thumb']);
    const thumbBody = await thumb.arrayBuffer();
    check(
        'thumb of a file at the photos root',
        thumb.status === 200 && thumb.headers.get('Content-Type') === 'image/jpeg' && thumbBody.byteLength > 0,
        `${thumb.status} ${thumb.headers.get('Content-Type')} ${thumbBody.byteLength}b`
    );

    // Thumbs must work for photos in a subfolder too (why the route went catch-all).
    const subThumb = await call([...SUBDIR_FIXTURE, 'thumb']);
    const subBody = await subThumb.arrayBuffer();
    check(
        'thumb of a file in a subfolder',
        subThumb.status === 200 && subThumb.headers.get('Content-Type') === 'image/jpeg' && subBody.byteLength > 0,
        `${subThumb.status} ${subThumb.headers.get('Content-Type')} ${subBody.byteLength}b`
    );

    // Regressions guards: the paths that already worked must keep working.
    const full = await call([FIXTURE]);
    check('full-size still served', full.status === 200 && full.headers.get('Content-Type') === 'image/jpeg', `${full.status} ${full.headers.get('Content-Type')}`);

    const resized = await call([FIXTURE], 'http://localhost/x?w=320');
    check('?w= resize still served', resized.status === 200, `${resized.status}`);

    const missing = await call(['definitely-not-here.jpg']);
    check('missing file still 404s', missing.status === 404, `${missing.status}`);

    const missingThumb = await call(['definitely-not-here.jpg', 'thumb']);
    check('thumb of a missing file 404s', missingThumb.status === 404, `${missingThumb.status}`);

    const escape = await call(['..', '..', 'package.json']);
    check('path traversal blocked', escape.status === 403 || escape.status === 404, `${escape.status}`);

    const bareThumb = await call(['thumb']);
    check('bare /thumb does not 500', bareThumb.status === 404 || bareThumb.status === 403, `${bareThumb.status}`);

    const tagged = await sharp({ create: { width: 20, height: 10, channels: 3, background: '#cc9944' } })
        .jpeg()
        .withMetadata({ orientation: 6 })
        .withExifMerge({
            IFD3: {
                GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1',
                GPSLongitudeRef: 'E', GPSLongitude: '7/1 0/1 0/1',
            },
        })
        .toBuffer();
    const taggedInfo = await sharp(tagged).metadata();
    check('fixture carries orientation and GPS metadata',
        taggedInfo.orientation === 6 && !!taggedInfo.exif, String(taggedInfo.orientation));
    const processed = await processImageUpload(new File([tagged], 'private-location.jpg', { type: 'image/jpeg' }));
    if ('error' in processed) throw new Error(processed.error);
    const clean = await sharp(processed.data).metadata();
    check('uploaded photo is physically oriented', clean.width === 10 && clean.height === 20,
        `${clean.width}x${clean.height}`);
    check('uploaded photo contains no EXIF or GPS', !clean.exif && !clean.orientation,
        `exif=${!!clean.exif}, orientation=${clean.orientation}`);
    check('stored name does not expose the original filename',
        !processed.filename.includes('private-location'), processed.filename);
    const corrupt = await processImageUpload(new File([new Uint8Array([1, 2, 3])], 'broken.jpg', { type: 'image/jpeg' }));
    check('corrupt images are rejected', 'error' in corrupt, 'no original bytes stored');
    const disguised = await processImageUpload(new File([tagged], 'untouched.gif'));
    check('a misleading extension cannot bypass cleaning', 'error' in disguised, 'JPEG named GIF');

    const frames = Buffer.from([255, 0, 0, 0, 0, 255]);
    for (const format of ['gif', 'webp'] as const) {
        const animated = await sharp(frames, { raw: { width: 1, height: 2, channels: 3, pageHeight: 1 } })
            .toFormat(format, { delay: [100, 200], loop: 3 }).toBuffer();
        const result = await processImageUpload(new File([animated], `motion.${format}`));
        if ('error' in result) throw new Error(result.error);
        const info = await sharp(result.data).metadata();
        check(`${format} keeps both frames and playback timing`, info.format === format
            && info.pages === 2 && info.delay?.join() === '100,200' && info.loop === 3, String(info.delay));
    }
    for (const format of ['png', 'avif'] as const) {
        const input = await sharp(tagged).toFormat(format).withMetadata().toBuffer();
        const result = await processImageUpload(new File([input], `input.${format}`));
        if ('error' in result) throw new Error(result.error);
        const info = await sharp(result.data).metadata();
        check(`${format} is re-encoded without private metadata`, result.extension === format
            && !info.exif && !info.xmp && !info.iptc && !info.icc, result.extension);
    }

    const { POST: upload } = await import('../src/app/api/admin/photos/route.ts');
    const timeline = await import('../src/app/api/admin/timeline/route.ts');
    const honeymoon = await import('../src/app/api/admin/honeymoon/upload/route.ts');
    function request(fields: Record<string, File | string>, method = 'POST') {
        const body = new FormData();
        for (const [field, value] of Object.entries(fields)) body.append(field, value);
        return new Request('http://localhost/upload', { method, body });
    }
    const original = new File([tagged], 'private-location.jpg', { type: 'image/jpeg' });
    const broken = new File(['broken'], 'bad.heic', { type: 'image/heic' });
    const response = await upload(request({ file: original }));
    const { photo } = await response.json();
    check('the gallery does not publish the source name as alt text or filename',
        response.ok && !JSON.stringify(photo).includes('private-location'), String(response.status));
    const download = await call([photo.filename]);
    const stored = await sharp(Buffer.from(await download.arrayBuffer())).metadata();
    check('full-size download is clean and upright', !stored.exif && stored.height === 20, photo.filename);

    const created = await timeline.POST(request({ title: 'Test', date: '2027-01-01', description: 'Test', file1: original }));
    const { milestone } = await created.json();
    const before = fs.readdirSync(photosDir).sort().join();
    const rejected = await timeline.PATCH(request({
        id: String(milestone.id), existingPhotos: '[]', file1: original, file2: broken,
    }, 'PATCH'));
    check('failed replacements keep old photos and leave no partial upload',
        rejected.status === 400 && fs.readdirSync(photosDir).sort().join() === before, String(rejected.status));

    const pdf = new File(['%PDF-1.4\n%%EOF'], 'booking.pdf', { type: 'application/pdf' });
    const document = await honeymoon.POST(request({ file: pdf, kind: 'document' }));
    const { filename } = await document.json();
    check('PDF documents keep their original bytes', document.ok
        && fs.readFileSync(path.join(photosDir, filename), 'utf8') === await pdf.text(), String(document.status));
} finally {
    process.chdir(project);
    fs.rmSync(volume, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nAll checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
