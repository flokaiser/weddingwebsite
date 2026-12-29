import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { cleanName, foldName, foldNameSql } from '@/lib/names';
import { getSiteConfig } from '@/lib/config';
import { createTransporter, escapeHtml, getCoupleName, getMailFrom, isMailConfigured } from '@/lib/mail';
import { verifyRsvpLink } from '@/lib/rsvpLink';
import { effectiveRsvpMode, hasRsvpReply, type EffectiveRsvpMode } from '@/lib/rsvpMode';
import { includeDietaryNotes, type DietaryEntry } from '@/lib/dietary';
import { isPastWeddingDay } from '@/lib/weddingDate';
import { cleanAnswers, formatAnswer, type Answers } from '@/lib/rsvpQuestions';
import { getI18n } from '@/lib/i18n/server';

interface RsvpInput {
    guestName: string;
    email: string;
    phone: string;
    attending: boolean;
    guestCount: number;
    /** One entry per attending person; answers are cleaned against the questions when saved. */
    dietary: Record<string, unknown>[] | null;
    /** The household's answers, as sent. */
    householdAnswers: unknown;
    /** What was actually stored, for the emails. Set by `saveRsvp`. */
    savedAnswers?: { household: Answers; dietary: string | null };
    message: string | null;
    resolvedMembers: { name: string | null; attending: boolean | null }[] | null;
    /** The named guest's own answer; null from an older client that asked the household instead. */
    primaryAttending: boolean | null;
}

/**
 * Validate the body. Everything the form sends is checked for shape here so a
 * hand-built request cannot write a negative headcount, a non-boolean
 * attendance or a JSON-invalid string into the JSONB column.
 */
function parseInput(body: unknown): RsvpInput | string {
    const api = getI18n().m.api;
    if (!body || typeof body !== 'object') return api.badRequest;
    const b = body as Record<string, unknown>;
    const guestName = typeof b.guestName === 'string' ? b.guestName.trim() : '';
    const email = typeof b.email === 'string' ? b.email.trim() : '';
    const phone = typeof b.phone === 'string' ? b.phone.trim() : '';
    if (!guestName || !email || !phone || typeof b.attending !== 'boolean') {
        return api.missingFields;
    }
    if (guestName.length > 255 || email.length > 255 || phone.length > 50) return api.tooLong;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return api.badEmail;

    const rawCount = Number(b.guestCount);
    const guestCount = Number.isInteger(rawCount) && rawCount >= 0 ? rawCount : (b.attending ? 1 : 0);

    const dietary = Array.isArray(b.dietaryRestrictions)
        ? b.dietaryRestrictions.slice(0, 50).filter((d): d is Record<string, unknown> => !!d && typeof d === 'object' && !Array.isArray(d))
        : null;

    const message = typeof b.message === 'string' ? b.message.slice(0, 5000) : null;

    const resolvedMembers = Array.isArray(b.resolvedMembers) && b.resolvedMembers.length
        ? b.resolvedMembers.slice(0, 50).map((m) => {
            const obj = m && typeof m === 'object' ? (m as { name?: unknown; attending?: unknown }) : {};
            return {
                name: typeof obj.name === 'string' ? obj.name.slice(0, 255) : null,
                // Per-person answer. Absent (an older client) stays null rather than
                // becoming a guess — the seating chart treats null as "not answered".
                attending: typeof obj.attending === 'boolean' ? obj.attending : null,
            };
        })
        : null;

    // Answered per person (v0.10.42): the household is coming when anyone is, so
    // the flag can never disagree with the cards it came from.
    const primaryAttending = typeof b.primaryAttending === 'boolean' ? b.primaryAttending : null;
    const attending = primaryAttending === null
        ? b.attending
        : primaryAttending || !!resolvedMembers?.some((m) => m.attending === true);

    return { guestName, email, phone, attending, guestCount, dietary, householdAnswers: b.answers, message, resolvedMembers, primaryAttending };
}

/**
 * Save an RSVP for a guest on the list.
 *
 * Both POST and PUT land here and behave the same: the household is identified
 * by the primary guest's name — `input.guestName`, resolved to its stored
 * spelling via `guest_list` — and never by a client-supplied household id,
 * whatever the gate in `handle()` did above this call. There is one RSVP row
 * per household: a second submission updates the first rather than adding a
 * duplicate that the dashboard would then count twice.
 *
 * A name that is not on the guest list is refused. It used to be inserted into
 * `guest_list` as an invited guest, which meant the public form could grow the
 * guest list without anyone noticing. That refusal is also why an unlisted
 * name passes every mode's gate uncontested: there is nothing to protect.
 */
async function saveRsvp(input: RsvpInput, mode: EffectiveRsvpMode, householdId?: number): Promise<{ id: number; isUpdate: boolean }> {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const guestRow = await client.query(
            `SELECT id, guest_name, party_size FROM guest_list
              WHERE LOWER(TRIM(guest_name)) = LOWER(TRIM($1)) AND invited = true
              ORDER BY id ASC LIMIT 1 FOR UPDATE`,
            [input.guestName],
        );
        if (guestRow.rows.length === 0) {
            throw Object.assign(new Error('not-on-list'), { status: 404 });
        }
        const guest = guestRow.rows[0];
        const maxParty = Number(guest.party_size) || 1;
        if (input.attending && input.guestCount > maxParty) {
            throw Object.assign(new Error(getI18n().fill(getI18n().m.api.partyTooBig, { n: maxParty })), { status: 400 });
        }
        const count = input.attending ? Math.max(1, input.guestCount) : 0;

        const existing = await client.query(
            'SELECT id, attending, email, dietary_restrictions, answers FROM rsvps WHERE LOWER(TRIM(guest_name)) = LOWER(TRIM($1)) ORDER BY created_at DESC LIMIT 1 FOR UPDATE',
            [guest.guest_name],
        );

        // Answers are checked against the couple's questions; a question the
        // form did not show (hidden since, or added after it loaded) keeps the
        // answer already on file.
        const questions = getSiteConfig().rsvpQuestions ?? [];
        const before = existing.rows[0];
        // Recheck after locking the household so two first replies cannot
        // both pass verification and overwrite each other.
        const isUpdate = hasRsvpReply(before);
        if (mode !== 'simple' && householdId !== guest.id) {
            throw Object.assign(new Error('not-on-list'), { status: 404 });
        }
        if (mode === 'verify' && isUpdate) {
            const onFile = (before.email || '').trim().toLowerCase();
            if (!onFile || onFile !== input.email.trim().toLowerCase()) {
                throw Object.assign(new Error(getI18n().m.api.emailMismatchGoBack), { status: 403 });
            }
        }
        const prevPeople = new Map<string, DietaryEntry>(
            (Array.isArray(before?.dietary_restrictions) ? before.dietary_restrictions : [])
                .map((d: DietaryEntry) => [foldName(cleanName(d?.name)), d]),
        );
        const dietaryJson = input.dietary
            ? JSON.stringify(input.dietary.map((d) => {
                const previous = prevPeople.get(foldName(cleanName(String(d.name ?? ''))));
                const answers = cleanAnswers(questions, 'person', d.answers, previous?.answers);
                const { answers: _sent, ...rest } = d;
                void _sent;
                const entry = mode === 'verify' && !isUpdate ? includeDietaryNotes(rest, previous) : rest;
                return Object.keys(answers).length ? { ...entry, answers } : entry;
            }))
            : null;
        const householdAnswers = cleanAnswers(questions, 'household', input.householdAnswers, before?.answers);
        input.savedAnswers = { household: householdAnswers, dietary: dietaryJson };

        let id: number;
        if (before) {
            id = before.id;
            await client.query(
                `UPDATE rsvps
                    SET email = $1, phone = $2, attending = $3, number_of_guests = $4,
                        dietary_restrictions = $5, message = $6, answers = $8, updated_at = NOW()
                  WHERE id = $7`,
                [input.email, input.phone, input.attending, count, dietaryJson, input.message, id, JSON.stringify(householdAnswers)],
            );
        } else {
            const inserted = await client.query(
                `INSERT INTO rsvps (guest_name, email, phone, attending, number_of_guests, dietary_restrictions, message, answers)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
                [guest.guest_name, input.email, input.phone, input.attending, count, dietaryJson, input.message, JSON.stringify(householdAnswers)],
            );
            id = inserted.rows[0].id;
        }

        await client.query(
            `UPDATE guest_list
                SET email = $1, phone = $2, rsvp_status = $3,
                    party_members = COALESCE($4::jsonb, party_members),
                    primary_attending = $6,
                    updated_at = NOW()
              WHERE id = $5`,
            [input.email, input.phone, input.attending ? 'attending' : 'declined',
             input.resolvedMembers ? JSON.stringify(input.resolvedMembers) : null,
             guest.id,
             // An older client only answered for the household: it meant them too.
             input.primaryAttending ?? input.attending],
        );

        await client.query('COMMIT');
        return { id, isUpdate };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
    } finally {
        client.release();
    }
}

/**
 * The household a name belongs to, with the match semantics of
 * `guest-verification` and the magic-link route: the primary guest, a
 * plus-one, or any named party member; invited households only; an exact
 * primary match wins over being listed inside someone else's party, then
 * lowest id, so the answer is deterministic either way.
 */
async function matchHousehold(name: string): Promise<{ id: number; guest_name: string } | null> {
    const normalized = foldName(name);
    const result = await pool.query(
        `SELECT id, guest_name FROM guest_list
          WHERE invited = true
            AND (
              ${foldNameSql('guest_name')} = $1
              OR ${foldNameSql('plus_one_name')} = $1
              OR EXISTS (
                SELECT 1 FROM jsonb_array_elements(
                  CASE WHEN jsonb_typeof(party_members) = 'array' THEN party_members ELSE '[]'::jsonb END
                ) AS m
                WHERE ${foldNameSql("m->>'name'")} = $1
              )
            )
          ORDER BY (${foldNameSql('guest_name')} = $1) DESC, id ASC
          LIMIT 1`,
        [normalized]
    );
    return result.rows.length > 0 ? result.rows[0] : null;
}

/**
 * The household this write belongs to, resolved before anything is written.
 *
 * A POST is found by the name in the body; a PUT by the existing RSVP row it
 * edits — `body.id`, loaded here and matched by its guest_name — so an update
 * cannot be aimed at a household its row does not belong to.
 */
async function householdFor(
    method: 'POST' | 'PUT',
    body: Record<string, unknown>,
    guestName: string,
): Promise<{ id: number; guest_name: string } | null> {
    if (method === 'POST') return matchHousehold(guestName);
    const rawId = body.id;
    const id = typeof rawId === 'number' && Number.isInteger(rawId)
        ? rawId
        : (typeof rawId === 'string' && /^\d+$/.test(rawId.trim()) ? parseInt(rawId.trim(), 10) : null);
    if (id === null) {
        throw Object.assign(new Error('An existing RSVP id is required to make changes.'), { status: 400 });
    }
    const row = await pool.query('SELECT guest_name FROM rsvps WHERE id = $1', [id]);
    if (row.rows.length === 0) {
        throw Object.assign(new Error('not-on-list'), { status: 404 });
    }
    return matchHousehold(row.rows[0].guest_name);
}

/** The answers to the couple's questions, as lines of text: "Anders — Entrée: Fish". */
function answerLines(input: RsvpInput): string[] {
    const questions = getSiteConfig().rsvpQuestions ?? [];
    if (questions.length === 0 || !input.savedAnswers) return [];
    const lines: string[] = [];
    const people = input.savedAnswers.dietary ? JSON.parse(input.savedAnswers.dietary) as { name?: string; answers?: Answers }[] : [];
    for (const person of people) {
        const parts = questions
            .filter((q) => q.scope === 'person' && person.answers?.[q.id] !== undefined)
            .map((q) => `${q.label}: ${formatAnswer(q, person.answers![q.id])}`);
        if (parts.length) lines.push(`${person.name || getI18n().m.email.guest} — ${parts.join(' · ')}`);
    }
    for (const q of questions) {
        const value = input.savedAnswers.household[q.id];
        if (q.scope === 'household' && value !== undefined) lines.push(`${q.label}: ${formatAnswer(q, value)}`);
    }
    return lines;
}

async function sendEmails(input: RsvpInput) {
    if (!isMailConfigured()) return;
    const couple = getCoupleName();
    try {
        const transporter = createTransporter();
        const { m, fill } = getI18n();
        const e = m.email;
        const answers = answerLines(input);
        const answersText = answers.length ? `\n\n${e.yourAnswers}:\n${answers.map((l) => `- ${l}`).join('\n')}` : '';
        const answersHtml = answers.length
            ? `<p><strong>${escapeHtml(e.yourAnswers)}</strong></p><ul>${answers.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`
            : '';

        const status = input.attending ? e.attending : e.notAttending;
        await transporter.sendMail({
            from: `"${couple.replace(/"/g, '')}" <${getMailFrom()}>`,
            to: input.email,
            subject: e.confirmSubject,
            text: `${fill(e.hi, { name: input.guestName })}\n\n${fill(e.confirmBody, { status })}${answersText}\n\n${e.cantWait}\n\n${e.signOff}\n${couple}`,
            html: `<h1>${escapeHtml(e.confirmHeading)}</h1><p>${escapeHtml(fill(e.hi, { name: input.guestName }))}</p><p>${escapeHtml(fill(e.confirmBody, { status: '\u0000' })).replace('\u0000', `<strong>${escapeHtml(status)}</strong>`)}</p>${answersHtml}<p>${escapeHtml(e.cantWait)}</p><p>${escapeHtml(e.signOff)}<br>${escapeHtml(couple)}</p>`,
        });

        if (process.env.NOTIFICATION_EMAIL) {
            await transporter.sendMail({
                from: `"Wedding Bot" <${getMailFrom()}>`,
                to: process.env.NOTIFICATION_EMAIL,
                subject: fill(e.notifySubject, { name: input.guestName }),
                text: [
                    `${e.nName}: ${input.guestName}`,
                    `${e.nAttending}: ${input.attending ? e.yes : e.no}`,
                    `${e.nGuests}: ${input.attending ? input.guestCount : 0}`,
                    `${e.nEmail}: ${input.email}`,
                    `${e.nPhone}: ${input.phone}`,
                    `${e.nMessage}: ${input.message ?? ''}`,
                ].join('\n') + (answers.length ? `\n\n${e.nAnswers}:\n${answers.join('\n')}` : ''),
            });
        }
    } catch (emailError) {
        console.error('Failed to send email:', emailError);
    }
}

async function handle(request: Request, method: 'POST' | 'PUT') {
    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
    }
    const input = parseInput(body);
    if (typeof input === 'string') return NextResponse.json({ error: input }, { status: 400 });
    const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;

    // Once the wedding day itself arrives, no RSVP write happens at all —
    // first one or an update, whatever the mode. This is checked before the
    // mode gate below and is not part of it: looking an RSVP up still works
    // after this point (every read path still answers; it just marks its
    // answer `locked` so the form it opens into offers no way to submit),
    // only writing stops.
    if (isPastWeddingDay(getSiteConfig().weddingDate)) {
        return NextResponse.json(
            { error: getI18n().m.api.closed },
            { status: 403 },
        );
    }

    try {
        const mode = effectiveRsvpMode(getSiteConfig().rsvpMode, isMailConfigured());
        // POST identifies the household by name, PUT by RSVP id. saveRsvp
        // checks the actual locked guest row against that household in both modes.
        const household = mode === 'simple' ? null : await householdFor(method, record, input.guestName);
        if (mode === 'link') {
            const link = await verifyRsvpLink(typeof record.token === 'string' ? record.token : null);
            if (!link || link.guestListId !== household?.id) {
                return NextResponse.json({ error: getI18n().m.api.needsLink }, { status: 403 });
            }
        }

        const { id, isUpdate } = await saveRsvp(input, mode, household?.id);
        await sendEmails(input);
        return NextResponse.json({ success: true, id, updated: isUpdate });
    } catch (error) {
        const status = (error as { status?: number }).status;
        if (status === 404) {
            return NextResponse.json(
                { error: getI18n().m.api.notOnListGoBack },
                { status: 404 },
            );
        }
        if (status === 400 || status === 403) {
            return NextResponse.json({ error: (error as Error).message }, { status });
        }
        console.error('RSVP API Error:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    return handle(request, 'POST');
}

/**
 * Same gate as POST in 'link' and 'verify' mode, but the household it checks
 * comes from the existing RSVP row the update edits — `body.id` — not from
 * the name in the body. 'simple' mode skips the gate on both the same way.
 * The write itself still lands by the household's primary name, as always.
 */
export async function PUT(request: Request) {
    return handle(request, 'PUT');
}
