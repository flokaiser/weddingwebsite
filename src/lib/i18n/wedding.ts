import { parseEventTime } from '../schedule';
import { weddingDateTime } from '../weddingDate';
import { formatDate } from './format';
import type { Locale } from './locales';

/** German guest pages localize recognised dates and times, leaving free text intact. */
export function guestWeddingDate(locale: Locale, raw: string | undefined): string {
    if (locale !== 'de') return raw ?? '';
    const date = weddingDateTime(raw);
    return date ? formatDate(locale, date, { day: 'numeric', month: 'long', year: 'numeric' }) : raw ?? '';
}

export function guestTime(locale: Locale, raw: string): string {
    if (locale !== 'de') return raw;
    const minutes = parseEventTime(raw);
    if (minutes === null) return raw;
    const hours = String(Math.floor(minutes / 60)).padStart(2, '0');
    return `${hours}:${String(minutes % 60).padStart(2, '0')} Uhr`;
}
