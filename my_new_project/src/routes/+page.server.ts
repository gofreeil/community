import { getAllItems, getUserById, getEvents, type DbItem } from '$lib/server/db';
import { getIndexBusinesses } from '$lib/server/indexBusinesses';
import { isPrivateCategory } from '$lib/itemCategories';
import { getMapImage } from '$lib/mapImage';
import { imageStamp, publicEvent } from '$lib/server/inlineImage';
import { isAdmin } from '$lib/server/auth';
import { getOpenChats, legacyChats } from '$lib/server/neighborhoodChats';
import type { PageServerLoad } from './$types';

// extra_fields מלא מכיל תמונות base64 (גלריות פנויים, שעות פתיחה, תגובות...)
// ששקלו ~1MB בכל טעינת דף בית. דף הבית קורא משם רק את המפתחות האלה:
// map_image/service_type (פין על המפה), type (אבידה/מציאה), answered (הרמת יד).
const HOME_EXTRA_KEYS = ['map_image', 'service_type', 'type', 'answered'] as const;

function slimForHome(i: DbItem): DbItem {
    if (!i.extra_fields || i.extra_fields === '{}') return i;
    let extra: Record<string, unknown> = {};
    try { extra = JSON.parse(i.extra_fields); } catch { return { ...i, extra_fields: '{}' }; }
    // הבעלים ביקש (hide_address) לא לפרסם את הכתובת - כמו בדף הפריט, היא לא
    // יוצאת לדפדפן בכלל: חיפוש המפה (itemSearchFields) לא יחפש בה ולא יציג אותה.
    if (extra.hide_address === true || extra.hide_address === 'true') i = { ...i, address: '' };
    const slim: Record<string, unknown> = {};
    for (const k of HOME_EXTRA_KEYS) if (extra[k] !== undefined) slim[k] = extra[k];
    // הפין על המפה עובר ככתובת ולא כ-base64: גם אחרי הדילול נשארו כאן
    // 730KB של תמונות מוטבעות שיצאו מהשרת בכל צפייה בדף הבית. הצרכן
    // (JerusalemMap דרך isDisplayableImage) מקבל נתיב בדיוק כמו data URI.
    const mapImage = getMapImage(slim);
    if (mapImage.startsWith('data:')) {
        slim.map_image = `/api/item-image/${i.id}/map?v=${i.img_version ?? imageStamp(mapImage)}`;
    }
    return { ...i, extra_fields: JSON.stringify(slim) };
}

// כרטיסי פנויים/פנויות: הלוח (/singles) סגור למי שלא אושר, אבל דף הבית שלח את
// הכרטיסים כמות שהם - שם, תיאור, טלפון וכתובת - לכל גולש, גם אנונימי (נמצא
// 14.9.2026). המפה צריכה מהם רק קטגוריה + עיר (ספירת פנויים לכל עיר בתצוגה
// הארצית), ולכן כל שאר השדות מרוקנים כאן לפני שהרשומה יוצאת לדפדפן.
function redactSinglesForHome(i: DbItem): DbItem {
    return {
        ...i,
        label: '', description: '', contact: '', phone: '', address: '',
        neighborhood: '', lat: null, lng: null, extra_fields: '{}', user_id: null,
    };
}

export const load: PageServerLoad = async (event) => {
    const session = await event.locals.auth();

    // קבל עיר ושכונה מהפרופיל של המשתמש המחובר
    let userNeighborhood: string | null = null;
    let userCity:         string | null = null;

    if (session?.user?.id) {
        try {
            const jwt = event.cookies.get('strapi_jwt');
            const user = await getUserById(session.user.id, jwt);
            if (user?.neighborhood) userNeighborhood = user.neighborhood;
            if (user?.city)         userCity         = user.city;
        } catch {}
    }

    const [dbItemsRes, eventsRes, indexRes, chatsRes] = await Promise.allSettled([
        getAllItems(),
        getEvents(userCity ?? undefined),
        getIndexBusinesses(),
        getOpenChats(),
    ]);

    const dbItems = dbItemsRes.status === 'fulfilled' ? dbItemsRes.value : [];
    const events  = eventsRes.status === 'fulfilled'  ? eventsRes.value  : [];
    // הצ'אטים שמנהל פתח (/admin/chats). בתקלה - רק אלה שנפתחו לפני מסך הניהול, כדי שהדף ייפתח
    // והצ'אט שכבר פעיל לא ייעלם.
    const openChats = chatsRes.status === 'fulfilled' ? chatsRes.value : legacyChats();

    // עסקי האינדקס (index.gofreeil.com) — כולם חתמו על התנאים ומעניקים הנחה
    // לחברי "יוצאים לחירות", ולכן מיובאים אוטומטית ומוצגים תחת "בעלי מקצוע".
    // הם נקראים דרך cache ואינם פריטי Strapi, ולכן אינם משתתפים בספירות
    // השכונתיות כאן (emergencyTeamCount/vaadMembersCount). את המונה הארצי
    // "פרטים במפה" שבלוח הניהול הם כן מגדילים — buildItemsSummary מוסיף אותם.
    const indexItems = indexRes.status === 'fulfilled' ? indexRes.value : [];

    if (dbItemsRes.status === 'rejected') {
        console.warn('[home] getAllItems failed:', dbItemsRes.reason instanceof Error ? dbItemsRes.reason.message : dbItemsRes.reason);
    }
    if (eventsRes.status === 'rejected') {
        console.warn('[home] getEvents failed:', eventsRes.reason instanceof Error ? eventsRes.reason.message : eventsRes.reason);
    }

    // ספירות שכונתיות לכפתורים בדף הבית (מתוך dbItems שכבר נטענו)
    const inMyNeighborhood = (i: { neighborhood: string }) =>
        !userNeighborhood || i.neighborhood === userNeighborhood;
    const emergencyTeamCount = dbItems.filter(i => i.category === 'emergency_team' && inMyNeighborhood(i)).length;
    const vaadMembersCount   = dbItems.filter(i => i.category === 'vaad_member'   && inMyNeighborhood(i)).length;

    return {
        // עסקי האינדקס כבר "רזים" (אין להם extra_fields כבד) — מצורפים אחרי הדילול.
        // רשומות פרטיות (הודעות, משוב, בקשות, משאלות) מוחרגות: שליחתן לדפדפן
        // הייתה חושפת טקסטים פרטיים ו-user_id לכל גולש. raise_hand/emergency_team/
        // vaad_member נשארים - דף הבית והמפה משתמשים בהם.
        dbItems: [
            ...dbItems
                .filter((i) => !isPrivateCategory(i.category))
                .map((i) => (i.category === 'singles' ? redactSinglesForHome(i) : slimForHome(i)))
                // user_id מכיל לפעמים את כתובת האימייל של המפרסם, ודף הבית לא משתמש בו
                .map((i) => ({ ...i, user_id: null })),
            ...indexItems,
        ],
        events: events.map(publicEvent),
        openChats,
        userNeighborhood,
        userCity,
        emergencyTeamCount,
        vaadMembersCount,
        isAdmin: isAdmin(session),
        userRole: session?.user?.role ?? 'user',
    };
};
