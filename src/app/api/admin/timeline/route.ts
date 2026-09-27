import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { writeJsonAtomic } from '@/lib/config';
import { PHOTOS_DIR, resolveInPhotos, processImageUpload } from '@/lib/uploads';

const CONFIG_PATH = path.join(process.cwd(), 'public/config/timeline.json');

interface Milestone {
    id: number;
    title: string;
    date: string;
    dateFormat?: string;
    description: string;
    photos?: string[];
    photoAligns?: string[];
    /** Legacy single-photo field from before `photos`. */
    photo?: string;
}

/** Validate both slots before writing either one or removing the old photos. */
async function addPhotos(files: [File | null, string][], photos: string[], aligns: string[]) {
    const pending = [];
    for (const [file, align] of files) {
        if (!(file instanceof File) || photos.length >= 2) continue;
        const image = await processImageUpload(file);
        if ('error' in image) return image.error;
        pending.push(image);
        photos.push(image.filename);
        aligns.push(align);
    }
    if (pending.length) fs.mkdirSync(PHOTOS_DIR, { recursive: true });
    for (const image of pending) fs.writeFileSync(path.join(PHOTOS_DIR, image.filename), image.data);
    return null;
}

function removeStored(filename: string) {
    const filePath = resolveInPhotos(path.basename(filename));
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
}

// Helper to read timeline data
function getTimeline(): Milestone[] {
    if (!fs.existsSync(CONFIG_PATH)) {
        return [];
    }
    const data = fs.readFileSync(CONFIG_PATH, 'utf8');
    return JSON.parse(data).milestones || [];
}

// Helper to save timeline data
function saveTimeline(milestones: Milestone[]) {
    writeJsonAtomic(CONFIG_PATH, { milestones });
}

export async function GET() {
    const milestones = getTimeline();

    // Sort by date (oldest first)
    milestones.sort((a: Milestone, b: Milestone) => {
        const dateA = new Date(a.date);
        const dateB = new Date(b.date);
        return dateA.getTime() - dateB.getTime();
    });

    return NextResponse.json({ milestones });
}

export async function POST(request: Request) {
    try {
        const formData = await request.formData();
        const title = formData.get('title') as string;
        const date = formData.get('date') as string;
        const dateFormat = formData.get('dateFormat') as string || 'exact';
        const description = formData.get('description') as string;
        const file1 = formData.get('file1') as File | null;
        const file2 = formData.get('file2') as File | null;
        const photo1Align = formData.get('photo1Align') as string || 'center';
        const photo2Align = formData.get('photo2Align') as string || 'center';

        if (!title || !date || !description) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        const photos: string[] = [];
        const photoAligns: string[] = [];

        const error = await addPhotos([[file1, photo1Align], [file2, photo2Align]], photos, photoAligns);
        if (error) return NextResponse.json({ error }, { status: 400 });

        const milestones = getTimeline();
        const newMilestone: Milestone = {
            id: Date.now(),
            title,
            date,
            dateFormat,
            description,
            photos,
            photoAligns
        };

        milestones.push(newMilestone);
        saveTimeline(milestones);

        return NextResponse.json({ success: true, milestone: newMilestone });
    } catch (error) {
        console.error('Timeline create error:', error);
        return NextResponse.json({ error: 'Create failed' }, { status: 500 });
    }
}

export async function PATCH(request: Request) {
    try {
        const formData = await request.formData();
        const id = parseInt(formData.get('id') as string);
        const title = formData.get('title') as string;
        const date = formData.get('date') as string;
        const dateFormat = formData.get('dateFormat') as string;
        const description = formData.get('description') as string;
        const existingPhotosStr = formData.get('existingPhotos') as string;
        const existingAlignsStr = formData.get('existingAligns') as string;
        const file1 = formData.get('file1') as File | null;
        const file2 = formData.get('file2') as File | null;
        const photo1Align = formData.get('photo1Align') as string || 'center';
        const photo2Align = formData.get('photo2Align') as string || 'center';

        const milestones = getTimeline();
        const milestoneIndex = milestones.findIndex((m: Milestone) => m.id === id);

        if (milestoneIndex === -1) {
            return NextResponse.json({ error: 'Milestone not found' }, { status: 404 });
        }

        // Update text fields. formData.get() returns null (not undefined) for
        // an absent field, so an omitted field must leave the value alone.
        if (title != null) milestones[milestoneIndex].title = title;
        if (date != null) milestones[milestoneIndex].date = date;
        if (dateFormat != null) milestones[milestoneIndex].dateFormat = dateFormat;
        if (description != null) milestones[milestoneIndex].description = description;

        // Parse existing photos and alignments
        let existingPhotos: string[] = [];
        let existingAligns: string[] = [];
        try {
            existingPhotos = JSON.parse(existingPhotosStr || '[]');
            existingAligns = JSON.parse(existingAlignsStr || '[]');
        } catch {
            existingPhotos = [];
            existingAligns = [];
        }

        // Keep old photos until the replacement has been saved.
        const oldPhotos = milestones[milestoneIndex].photos || [];
        const photosToDelete = oldPhotos.filter((p: string) => !existingPhotos.includes(p));

        // Start with existing photos and alignments
        const updatedPhotos = [...existingPhotos];
        const updatedAligns = [...existingAligns];

        const error = await addPhotos([[file1, photo1Align], [file2, photo2Align]], updatedPhotos, updatedAligns);
        if (error) return NextResponse.json({ error }, { status: 400 });

        milestones[milestoneIndex].photos = updatedPhotos;
        milestones[milestoneIndex].photoAligns = updatedAligns;

        saveTimeline(milestones);
        photosToDelete.forEach(removeStored);
        return NextResponse.json({ success: true, milestone: milestones[milestoneIndex] });
    } catch (error) {
        console.error('Timeline update error:', error);
        return NextResponse.json({ error: 'Update failed' }, { status: 500 });
    }
}

export async function DELETE(request: Request) {
    try {
        const { id } = await request.json();
        const milestones = getTimeline();
        const milestoneIndex = milestones.findIndex((m: Milestone) => m.id === id);

        if (milestoneIndex === -1) {
            return NextResponse.json({ error: 'Milestone not found' }, { status: 404 });
        }

        const milestone = milestones[milestoneIndex];

        // Delete associated photos if they exist
        if (milestone.photos && Array.isArray(milestone.photos)) {
            milestone.photos.forEach((photo: string) => removeStored(photo));
        }
        // Backwards compatibility: handle old single photo field
        if (milestone.photo) removeStored(milestone.photo);

        milestones.splice(milestoneIndex, 1);
        saveTimeline(milestones);

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Timeline delete error:', error);
        return NextResponse.json({ error: 'Delete failed' }, { status: 500 });
    }
}
