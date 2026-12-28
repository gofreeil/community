import { publicName } from '$lib/generatedName';
import { redirect, fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { createItem } from '$lib/server/db';
import { getUserByIdRetry, effectiveUserLocation } from '$lib/server/userLocation';
import { categoryConfig } from '$lib/categoryFields';
import { loadTierGate } from '$lib/server/tierGate';
import { extraContactsPatch } from '$lib/extraContacts';

export const load: PageServerLoad = async (event) => {
    let session = null;
    try { session = await event.locals.auth(); } catch {}

    const gate = await loadTierGate(event, 'giveaway');

    if (!session?.user?.id) {
        return {
            userId: null,
            defaults: { name: '', phone: '', neighborhood: '', city: '' },
            ...gate,
        };
    }

    let defaults = { name: '', phone: '', neighborhood: '', city: '' };
    try {
        const jwt = event.cookies.get('strapi_jwt');
        // getUserByIdRetry + effectiveUserLocation: כשל Strapi רגעי לא מאפס את הפרופיל,
        // ורכז שכונה בלי עיר בפרופיל מקבל את האזור שהוא מרכז
        const user = await getUserByIdRetry(session.user.id, jwt);
        if (user) {
            const loc = effectiveUserLocation(user);
            defaults = {
                name:         publicName(user.name, user.email),
                phone:        user.phone ?? '',
                neighborhood: loc.neighborhood,
                city:         loc.city,
            };
        }
    } catch (e) {
        console.warn('[giveaways/add] failed to load user defaults:', e instanceof Error ? e.message : e);
    }

    return { userId: session.user.id, defaults, ...gate };
};

export const actions: Actions = {
    default: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) throw redirect(302, '/login?redirect=/giveaways/add');

        const fd           = await event.request.formData();
        const label        = fd.get('label')?.toString().trim()        ?? '';
        const category     = fd.get('category')?.toString().trim()     ?? '';
        const condition    = fd.get('condition')?.toString().trim()    ?? '';
        const description  = fd.get('description')?.toString().trim()  ?? '';
        const address      = fd.get('address')?.toString().trim()      ?? '';
        const contact      = fd.get('contact')?.toString().trim()      ?? '';
        const phone        = fd.get('phone')?.toString().trim()        ?? '';
        const tags         = fd.get('tags')?.toString().trim()         ?? '';
        let   neighborhood = fd.get('neighborhood')?.toString().trim() ?? '';
        const city         = fd.get('city')?.toString().trim()         ?? '';
        // ביישוב חד-שכונתי (כמו כפר תפוח - רק "מרכז") ייתכן שלא נבחרה שכונה במפורש;
        // משלימים "מרכז" כדי שהפרסום לא ייכשל על משתמש תקין עם עיר.
        if (!neighborhood && city) neighborhood = 'מרכז';
        const latRaw       = fd.get('lat')?.toString().trim()          ?? '';
        const lngRaw       = fd.get('lng')?.toString().trim()          ?? '';
        const lat          = latRaw !== '' && Number.isFinite(+latRaw) ? +latRaw : null;
        const lng          = lngRaw !== '' && Number.isFinite(+lngRaw) ? +lngRaw : null;
        const images_json  = fd.get('images_json')?.toString()         ?? '';
        let images: string[] = [];
        try { const parsed = JSON.parse(images_json); if (Array.isArray(parsed)) images = parsed.filter(s => typeof s === 'string'); } catch {}

        const priceRaw = fd.get('price')?.toString().trim() ?? '';
        const priceNum = priceRaw ? parseInt(priceRaw, 10) : 0;
        const price    = Number.isFinite(priceNum) && priceNum > 0 ? Math.min(priceNum, 500) : 0;

        const validConditions = categoryConfig.giveaway.fields.find(f => f.key === 'condition')?.options ?? [];

        if (!label)                              return fail(400, { error: 'יש למלא שם פריט' });
        if (!condition || !validConditions.includes(condition))
                                                 return fail(400, { error: 'יש לבחור מצב פריט' });
        if (!description)                        return fail(400, { error: 'יש לכתוב תיאור' });
        if (!contact)                            return fail(400, { error: 'יש למלא שם ליצירת קשר' });
        if (!phone)                              return fail(400, { error: 'יש למלא טלפון ליצירת קשר' });
        if (!city)                               return fail(400, { error: 'יש לבחור עיר' });
        if (!neighborhood)                       return fail(400, { error: 'יש לבחור שכונה' });

        const isDraft = images.length === 0;

        try {
            await createItem({
                category:     'giveaway',
                label,
                description,
                contact,
                phone,
                address,
                neighborhood,
                city,
                ...(lat != null && lng != null ? { lat, lng } : {}),
                icon:         categoryConfig.giveaway.icon,
                color:        categoryConfig.giveaway.color,
                extra_fields: {
                    condition,
                    category: category || undefined,
                    tags: tags ? tags.split(',').map(t => t.trim()).filter(Boolean) : [],
                    ...(images.length > 0 ? { image: images[0], images } : {}),
                    ...(price > 0 ? { price } : {}),
                    ...extraContactsPatch(fd.get('extra_contacts')),
                },
                user_id:      session.user.id,
                status:       isDraft ? 'draft' : 'active',
            });
        } catch (e) {
            console.error('[giveaways] createItem failed:', e);
            return fail(500, { error: 'שגיאה בשמירת הפריט, נסה שוב' });
        }

        if (isDraft) throw redirect(303, '/giveaways/my?draft=saved');
        throw redirect(303, '/giveaways');
    },
};
