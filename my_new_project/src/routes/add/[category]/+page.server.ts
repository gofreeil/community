import { error, redirect } from '@sveltejs/kit';
import { categoryConfig } from '$lib/categoryFields';
import { getDbItemById, getItemsByUserId } from '$lib/server/db';
import { withSinglesItemImageUrls } from '$lib/server/singlesImages';
import { getUserByIdRetry, effectiveUserLocation } from '$lib/server/userLocation';
import { categoryTier, tierMet, type TierUserFields } from '$lib/tiers';
import { isDisplayName, publicName, realName } from '$lib/generatedName';
import type { PageServerLoad } from './$types';

const DEDICATED_ROUTES: Record<string, string> = {
    gemachim: '/gmachim/add',
};

// קטגוריות שבהן יש כרטיס אחד למשתמש - הטופס יטען אוטומטית את הכרטיס הקיים
// לעריכה גם בלי ?edit=<id> (חייב להישאר מסונכרן עם api/items/+server.ts).
const ONE_PER_USER_CATEGORIES = new Set(['singles']);

export const load: PageServerLoad = async (event) => {
    const dedicated = DEDICATED_ROUTES[event.params.category];
    if (dedicated) throw redirect(302, dedicated);

    const session = await event.locals.auth();

    const config = categoryConfig[event.params.category];
    if (!config) {
        error(404, `קטגוריה "${event.params.category}" לא קיימת`);
    }

    let userProfile: { nickname: string; phone: string; neighborhood: string; city: string; family_status: string } | null = null;
    // שער דרגה: הדרגה הנדרשת לפרסום בקטגוריה, והאם המשתמש (המחובר) עומד בה.
    // אם לא — הדף יציג את LevelUpCard במקום הטופס (השלמה במקום, בלי ניתוב).
    const requiredTier = categoryTier(event.params.category);
    let tierUser: TierUserFields | null = null;
    let needsUpgrade = false;
    if (session?.user?.id) {
        const jwt = event.cookies.get('strapi_jwt');
        // getUserByIdRetry: כשל רגעי של Strapi לא מפיל את הפרופיל לברירת המחדל (ירושלים)
        const u = await getUserByIdRetry(session.user.id as string, jwt);
        if (u) {
            // עיר+שכונה אפקטיביות: פרופיל, ולרכז בלי עיר - מהשכונה שהוא מרכז ("שכונה (עיר)")
            const loc = effectiveUserLocation(u);
            userProfile = {
                nickname:      publicName(u.nickname || u.name, u.email),
                phone:         u.phone ?? '',
                neighborhood:  loc.neighborhood,
                city:          loc.city,
                family_status: u.family_status ?? '',
            };
            tierUser = {
                name: u.name, email: u.email, email_confirmed: u.email_confirmed,
                phone: u.phone, city: u.city, neighborhood: u.neighborhood,
                gender: u.gender, birth_date: u.birth_date,
            };
            // עריכת פריט קיים (?edit=) לא נחסמת מאחורי שער דרגה
            needsUpgrade = !event.url.searchParams.get('edit') && !tierMet(u, requiredTier);
        }
    }

    // ---- Edit mode: ?edit=<id> טוען את הפריט הקיים לעריכה ----
    // רק בעל הפריט יכול לערוך (בודקים user_id מול session).
    const editId = event.url.searchParams.get('edit');
    type EditItem = {
        id: string;
        label: string;
        description: string;
        phone: string;
        contact: string;
        address: string;
        neighborhood: string;
        city: string;
        lat: number | null;
        lng: number | null;
        extra_fields: Record<string, unknown>;
    };
    const toEditItem = (dbItem: { id: string; label?: string | null; description?: string | null; phone?: string | null; contact?: string | null; address?: string | null; neighborhood?: string | null; city?: string | null; lat?: number | null; lng?: number | null; extra_fields?: unknown }): EditItem => ({
        id: dbItem.id,
        label: dbItem.label ?? '',
        description: dbItem.description ?? '',
        phone: dbItem.phone ?? '',
        contact: realName(dbItem.contact, session?.user?.email),
        address: dbItem.address ?? '',
        neighborhood: dbItem.neighborhood ?? '',
        city: dbItem.city ?? '',
        lat: dbItem.lat ?? null,
        lng: dbItem.lng ?? null,
        extra_fields: typeof dbItem.extra_fields === 'string'
            ? (() => { try { return JSON.parse(dbItem.extra_fields as string); } catch { return {}; } })()
            : ((dbItem.extra_fields as Record<string, unknown>) ?? {}),
    });

    let editItem: EditItem | null = null;
    if (editId && session?.user?.id) {
        try {
            const dbItem = await getDbItemById(editId);
            if (dbItem && dbItem.user_id === session.user.id) {
                // תמונות פנויים: כתובות חתומות במקום base64 (ראה singlesImages.ts);
                // api/items ממיר אותן חזרה לתמונות השמורות בעת העדכון.
                editItem = toEditItem(withSinglesItemImageUrls(dbItem));
            }
        } catch { /* פריט לא נמצא או שגיאה - נמשיך כיצירת פריט חדש */ }
    }

    // ---- כרטיס אחד למשתמש: טען אוטומטית את הכרטיס הקיים לעריכה ----
    // למשתמש מחובר שכבר יש לו כרטיס בקטגוריה (למשל פנויים) - מציגים את
    // הפרטים השמורים שלו במקום טופס ריק, גם בלי ?edit=<id> בכתובת.
    if (!editItem && session?.user?.id && ONE_PER_USER_CATEGORIES.has(event.params.category)) {
        try {
            const existing = (await getItemsByUserId(session.user.id as string))
                .find(it => it.category === event.params.category);
            if (existing) editItem = toEditItem(withSinglesItemImageUrls(existing));
        } catch { /* אם הטעינה נכשלה - נמשיך כיצירת כרטיס חדש */ }
    }

    // כרטיס ישן שנשמר עם שם כניסה אוטומטי: השדה נפתח בלי השם הזה, כדי שימלאו שם אמיתי
    if (editItem && typeof editItem.extra_fields.nickname === 'string') {
        editItem.extra_fields = { ...editItem.extra_fields, nickname: isDisplayName(editItem.extra_fields.nickname) ? realName(editItem.extra_fields.nickname, session?.user?.email) : '' };
    }

    return {
        categoryId: event.params.category,
        config,
        userId: session?.user?.id ?? null,
        userProfile,
        editItem,
        requiredTier,
        tierUser,
        needsUpgrade,
    };
};
