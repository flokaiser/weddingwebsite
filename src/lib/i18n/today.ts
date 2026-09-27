import { formatDate } from '../honeymoon';
import { parseIsoDate } from './format';
import type { Locale } from './locales';

// The admin planner always uses English. Only the read-only link opts into
// German. Keep the screen and its plain-text copy on the same vocabulary.
export const englishToday = {
    date: formatDate,
    day: (n: number, total?: number | null) => `Day ${n}${total ? ` of ${total}` : ''}`,
    night: (n: number, total: number) => `Night ${n} of ${total}`,
    today: 'Today', yesterday: 'Yesterday', tomorrow: 'Tomorrow',
    future: (n: number) => `In ${n} days`, past: (n: number) => `${n} days ago`,
    until: (n: number) => n === 0 ? 'You leave today.'
        : `${n} ${n === 1 ? 'day' : 'days'} until you leave — this is day one.`,
    welcome: 'Welcome home. This is the last day of the trip.',
    undated: 'The trip has no start date yet, so there is no “today” — showing day one.',
    noPlan: 'No days have been planned yet.', noDays: 'No days yet', noDates: 'No dates set',
    landing: 'Landing today', left: (n: number) => `left on day ${n}`,
    travel: 'Travel today', overnight: '(+1 day)', sunrise: 'Sunrise', sunset: 'sunset', rain: 'rain',
    tonight: 'Tonight', noStay: 'No stay set for this day.', call: 'Call the hotel',
    ref: 'Ref', checkIn: 'check in', checkOut: 'out by', table: 'table for',
    schedule: 'The day', empty: 'Nothing planned', free: 'A free day.',
    location: (name: string) => `You are at ${name}.`,
    next: 'Next', best: 'Best', navigate: 'Navigate', notes: 'Notes for the day', shortNotes: 'Notes',
    emergency: 'Emergency & documents', noCountry: 'no country set for today’s base',
    missingInfo: 'Insurance, embassy and contact details can be filled in on the portal’s Settings tab — they show up here.',
    label: (label: string) => label,
    daylight: 'Switch to daylight', dark: 'Switch to night',
    previousDay: 'Previous day', nextDay: 'Next day', first: 'First day', last: 'Last day',
    copied: 'Copied', failed: 'Couldn’t copy', copy: 'Copy day',
    shared: 'Shared with', readOnly: 'Read-only.', allDays: 'Every day of the trip.', onlyToday: 'Today only.',
};

const germanLabels = new Map([
    ['Wherever you are', 'Euer Aufenthaltsort'], ['Emergency (GSM)', 'Notruf (GSM)'],
    ['Emergency', 'Notruf'], ['Police', 'Polizei'], ['Ambulance', 'Rettungsdienst'],
    ['Fire', 'Feuerwehr'], ['Emergency contacts', 'Notfallkontakte'], ['Insurance', 'Versicherung'],
    ['Embassy', 'Botschaft'], ['Medical', 'Medizinisches'], ['On the ground', 'Kontakte vor Ort'],
    ['Money', 'Geld'],
]);

const germanToday: typeof englishToday = {
    date: raw => parseIsoDate(raw)?.toLocaleDateString('de-DE', {
        weekday: 'short', day: 'numeric', month: 'long',
    }) ?? null,
    day: (n, total) => `Tag ${n}${total ? ` von ${total}` : ''}`,
    night: (n, total) => `Nacht ${n} von ${total}`,
    today: 'Heute', yesterday: 'Gestern', tomorrow: 'Morgen',
    future: n => `In ${n} Tagen`, past: n => `Vor ${n} Tagen`,
    until: n => n === 0 ? 'Heute geht es los.'
        : `Noch ${n} ${n === 1 ? 'Tag' : 'Tage'} bis zur Abreise. Hier ist der erste Tag.`,
    welcome: 'Willkommen zurück. Das ist der letzte Reisetag.',
    undated: 'Für die Reise ist noch kein Startdatum eingetragen. Hier ist der erste Tag.',
    noPlan: 'Es sind noch keine Tage geplant.', noDays: 'Noch keine Tage', noDates: 'Noch kein Datum',
    landing: 'Heutige Ankünfte', left: n => `Abreise an Tag ${n}`,
    travel: 'Heute unterwegs', overnight: '(+1 Tag)', sunrise: 'Sonnenaufgang', sunset: 'Sonnenuntergang', rain: 'Regen',
    tonight: 'Heute Nacht', noStay: 'Für diesen Tag ist keine Unterkunft eingetragen.', call: 'Hotel anrufen',
    ref: 'Buchungsnummer', checkIn: 'Check-in', checkOut: 'Check-out bis', table: 'Tisch für',
    schedule: 'Tagesplan', empty: 'Nichts geplant', free: 'Ein freier Tag.',
    location: name => `Ihr seid hier: ${name}.`,
    next: 'Als Nächstes', best: 'Beste Zeit', navigate: 'Route', notes: 'Notizen zum Tag', shortNotes: 'Notizen',
    emergency: 'Notfall & Dokumente', noCountry: 'keine lokalen Notrufnummern für diesen Ort hinterlegt',
    missingInfo: 'Hier erscheinen die in den Einstellungen hinterlegten Angaben zu Versicherung, Botschaft und Kontakten.',
    label: label => germanLabels.get(label) ?? label,
    daylight: 'Zum Tagmodus wechseln', dark: 'Zum Nachtmodus wechseln',
    previousDay: 'Vorheriger Tag', nextDay: 'Nächster Tag', first: 'Erster Tag', last: 'Letzter Tag',
    copied: 'Kopiert', failed: 'Kopieren fehlgeschlagen', copy: 'Tag kopieren',
    shared: 'Geteilt mit', readOnly: 'Nur zum Lesen.', allDays: 'Alle Reisetage.', onlyToday: 'Nur heute.',
};

export function sharedTodayMessages(locale: Locale) {
    return locale === 'de' ? germanToday : englishToday;
}
