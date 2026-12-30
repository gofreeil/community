import { publicEvent } from '$lib/server/inlineImage';
import type { PageServerLoad, Actions } from './$types';
import { fail } from '@sveltejs/kit';
import { getEvents, getPendingEvents, createEvent, updateEventStatus, deleteEvent, getUserById, getEventApprovers, createItem } from '$lib/server/db';
import { strapiPut } from '$lib/server/strapiClient.js';

export const load: PageServerLoad = async (event) => {
    let session = null;
    try { session = await event.locals.auth(); } catch {}

    let user = null;
    try {
        if (session?.user?.id) {
            const jwt = event.cookies.get('strapi_jwt');
            user = await getUserById(session.user.id, jwt ?? undefined);
        }
    } catch {}

    // הלוח מחולק לפי עיר - לא לפי שכונה.
    const city          = user?.city ?? '';
    const isCoordinator = (user?.coordinator_of?.length ?? 0) > 0;
    const isAdmin       = user?.role === 'neighborhood_admin' || user?.role === 'super_admin';

    const [events, pendingEvents] = await Promise.all([
        getEvents(city || undefined).catch((e) => {
            console.error('[events] getEvents failed:', e instanceof Error ? e.message : e);
            return [];
        }),
        ((isCoordinator || isAdmin) && city)
            ? getPendingEvents(city).catch((e) => {
                console.error('[events] getPendingEvents failed:', e instanceof Error ? e.message : e);
                return [];
            })
            : Promise.resolve([]),
    ]);

    return { user, events: events.map(publicEvent), pendingEvents, isCoordinator, isAdmin };
};

export const actions: Actions = {

    // ── כל משתמש מחובר מציע אירוע → ממתין לאישור רכז ──
    suggestEvent: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) return fail(401, { error: 'יש להתחבר כדי להציע אירוע' });

        const jwt  = event.cookies.get('strapi_jwt');
        const user = await getUserById(session.user.id, jwt ?? undefined);
        if (!user) return fail(401, { error: 'משתמש לא נמצא' });

        const fd          = await event.request.formData();
        const title       = fd.get('title')?.toString().trim()       ?? '';
        const date        = fd.get('date')?.toString().trim()        ?? '';
        const time        = fd.get('time')?.toString().trim()        ?? '';
        const location    = fd.get('location')?.toString().trim()    ?? '';
        const description = fd.get('description')?.toString().trim() ?? '';
        const icon        = fd.get('icon')?.toString().trim()        || '📅';
        const image       = fd.get('image')?.toString()             ?? '';

        if (!title || !date) return fail(400, { error: 'כותרת ותאריך חובה' });

        const created = await createEvent({
            title, date, time, location, description, icon, image,
            neighborhood:    user.neighborhood,
            city:            user.city,
            creator_id:   session.user.id,
            submitted_by_id: session.user.id,
            status:          'pending',
            price:           0,
        });

        // התראה לרכז השכונה (ואם אין רכז לאזור - לסופר-אדמין) שתופיע לו בתיבת ההודעות.
        // best-effort: כשל בהתראה לא מפיל את הצעת האירוע.
        try {
            const approvers = await getEventApprovers(user.neighborhood, user.city);
            const who = user.name?.trim() || user.nickname?.trim() || 'תושב/ת';
            const area = user.neighborhood
                ? `${user.neighborhood}${user.city && !user.neighborhood.includes('(') ? ` (${user.city})` : ''}`
                : (user.city || '');
            await Promise.all(approvers.map((a) => createItem({
                category: 'message',
                label: `🗓️ אירוע חדש ממתין לאישור: ${title}`,
                description: `${who} הציע/ה אירוע חדש${area ? ` בשכונת ${area}` : ''}. אפשר לאשר, לערוך או לדחות מדף רכז השכונה.`,
                icon: '🗓️',
                color: 'amber',
                user_id: a.id,
                extra_fields: {
                    type: 'event_pending',
                    event_id: created.id,
                    neighborhood: user.neighborhood || '',
                    city: user.city || '',
                    read: false,
                },
            })));
        } catch (e) {
            console.warn('[events] suggestEvent notify failed:', e instanceof Error ? e.message : e);
        }

        return { success: true, action: 'suggested' };
    },

    // ── רכז / מנהל מפרסם אירוע מיידית (מאושר אוטומטית) ──
    addEvent: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) return fail(401, { error: 'לא מחובר' });

        const jwt  = event.cookies.get('strapi_jwt');
        const user = await getUserById(session.user.id, jwt ?? undefined);
        if (!user) return fail(401, { error: 'משתמש לא נמצא' });

        const isCoordinator = (user.coordinator_of?.length ?? 0) > 0;
        const isAdmin       = user.role === 'neighborhood_admin' || user.role === 'super_admin';
        if (!isCoordinator && !isAdmin) return fail(403, { error: 'אין הרשאה' });

        const fd                = await event.request.formData();
        const title             = fd.get('title')?.toString().trim()             ?? '';
        const date              = fd.get('date')?.toString().trim()              ?? '';
        const time              = fd.get('time')?.toString().trim()              ?? '';
        const location          = fd.get('location')?.toString().trim()          ?? '';
        const icon              = fd.get('icon')?.toString().trim()              || '📅';
        const image             = fd.get('image')?.toString()                    ?? '';
        const color             = fd.get('color')?.toString().trim()             || 'blue';
        const description       = fd.get('description')?.toString().trim()       ?? '';
        const neighborhood      = fd.get('neighborhood')?.toString().trim()      || user.neighborhood;
        const price             = parseInt(fd.get('price')?.toString()           ?? '0') || 0;
        const price_description = fd.get('price_description')?.toString().trim() ?? '';

        if (!title || !date) return fail(400, { error: 'כותרת ותאריך חובה' });

        // הלוח מחולק לפי עיר: רכז/מנהל מפרסם תמיד לעיר שלו (city=user.city),
        // כך שמידע של עיר אחת לעולם לא גולש לאחרת. השכונה היא תווית-משנה בלבד.
        if (isCoordinator && !isAdmin && !user.city) {
            return fail(403, { error: 'חסרה עיר בפרופיל - לא ניתן לפרסם' });
        }

        await createEvent({
            title, date, time, location, icon, image, color, description,
            neighborhood, city: user.city,
            creator_id: session.user.id,
            status:        'approved',
            price, price_description,
        });
        return { success: true, action: 'added' };
    },

    // ── רכז מאשר הצעה (ואפשר לקבוע מחיר) ──
    approveEvent: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) return fail(401, { error: 'לא מחובר' });

        const jwt  = event.cookies.get('strapi_jwt');
        const user = await getUserById(session.user.id, jwt ?? undefined);
        const isCoordinator = (user?.coordinator_of?.length ?? 0) > 0;
        const isAdmin       = user?.role === 'neighborhood_admin' || user?.role === 'super_admin';
        if (!isCoordinator && !isAdmin) return fail(403, { error: 'אין הרשאה' });

        const fd                = await event.request.formData();
        const id                = fd.get('id')?.toString().trim()                ?? '';
        const price             = parseInt(fd.get('price')?.toString()           ?? '0') || 0;
        const price_description = fd.get('price_description')?.toString().trim() ?? '';

        if (!id) return fail(400, { error: 'מזהה חסר' });

        await updateEventStatus(id, 'approved');
        if (price > 0 || price_description) {
            await strapiPut(`/api/events/${id}`, { data: { price, price_description } });
        }
        return { success: true, action: 'approved' };
    },

    // ── רכז דוחה הצעה ──
    rejectEvent: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) return fail(401, { error: 'לא מחובר' });

        const jwt  = event.cookies.get('strapi_jwt');
        const user = await getUserById(session.user.id, jwt ?? undefined);
        const isCoordinator = (user?.coordinator_of?.length ?? 0) > 0;
        const isAdmin       = user?.role === 'neighborhood_admin' || user?.role === 'super_admin';
        if (!isCoordinator && !isAdmin) return fail(403, { error: 'אין הרשאה' });

        const fd = await event.request.formData();
        const id = fd.get('id')?.toString().trim() ?? '';
        if (!id) return fail(400, { error: 'מזהה חסר' });

        await updateEventStatus(id, 'rejected');
        return { success: true, action: 'rejected' };
    },

    // ── מחיקה (רכז / מנהל) ──
    deleteEvent: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) return fail(401, { error: 'לא מחובר' });

        const jwt  = event.cookies.get('strapi_jwt');
        const user = await getUserById(session.user.id, jwt ?? undefined);
        const isCoordinator = (user?.coordinator_of?.length ?? 0) > 0;
        const isAdmin       = user?.role === 'neighborhood_admin' || user?.role === 'super_admin';
        if (!isCoordinator && !isAdmin) return fail(403, { error: 'אין הרשאה' });

        const fd = await event.request.formData();
        const id = fd.get('id')?.toString().trim() ?? '';
        if (!id) return fail(400, { error: 'מזהה חסר' });

        await deleteEvent(id);
        return { success: true, action: 'deleted' };
    },
};
