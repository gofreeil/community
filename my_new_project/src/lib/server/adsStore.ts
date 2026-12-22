// ============================================================
// adsStore.ts - מאגר פרסומות שנשלחו לאישור / אושרו
// אחסון מבוסס Strapi (Content Type: submitted-ad)
// API ציבורי זהה לגרסה הקודמת (JSON-on-disk) כדי שלא ישבר קוד קורא.
// ============================================================

import { strapiGet, strapiGetAll, strapiPost, strapiPut, strapiDelete, StrapiContentTypeError } from './strapiClient.js';
import { createItem } from './db.js';
import { cached, invalidate, peekCached } from './cache.js';
import { parseAdImageFit, type AdImageFit } from '../adImageFit.js';
import { parseAdStyle, type AdStyle } from '../adStyle.js';
import { imageStamp, decodeDataImage } from './inlineImage.js';
import { AD_SLOT_COUNT } from '../adSlots.js';

// פרסומות מאושרות נטענות בכל ניווט (ב-+layout.server) — cache קצר חוסך round-trip
const TTL_ADS = 120_000;
// ממתינות/נדחו משתנות תוך כדי עבודה של המנהל, ולכן TTL קצר. המטרה העיקרית
// כאן היא dedup: טעינה אחת של /admin/ads-review קוראת לאותן רשימות חמש פעמים
// (רשימות, סטטיסטיקות, תזמון, מפרסמים, תזכורות).
const TTL_REVIEW = 15_000;

const ENDPOINT = '/api/submitted-ads';

// האוסף הזה משותף עם אתרים אחרים ברשת (index) ואין בו עמודת אתר. הסימון
// נשמר ב-landing._site, עמודת json שכבר נושאת מפתחות פנימיים, ולכן לא נדרש
// שינוי סכמה. פרסומת בלי _site היא פרסומת ותיקה של האתר הזה - ממשיכה
// להיות מוצגת כאן, ובאתרים האחרים היא מסוננת החוצה.
const SITE_ID = 'community';

/** האם הפרסומת שייכת לאתר הזה (כולל ותיקות בלי סימון). */
function belongsToThisSite(s: { landing?: unknown }): boolean {
    const site = (s?.landing as { _site?: unknown } | null | undefined)?._site;
    return site === undefined || site === null || site === SITE_ID;
}

const DEFAULT_DURATION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export type AdStatus = 'pending' | 'approved' | 'rejected';
export type ReminderStage = '30d' | '7d' | '1d';

export interface SubmittedAd {
    id: string;
    status: AdStatus;
    submittedBy?: { id?: string; email?: string; name?: string };
    submittedAt: string;
    decidedAt?: string;
    decidedBy?: string;
    rejectionReason?: string;

    // תזמון, תשלום, תזכורות
    expiresAt?: string;
    durationDays?: number;
    companyName?: string;
    paymentAmount?: number;
    remindersSent?: ReminderStage[];

    /**
     * מספר המקום בטור הפרסומות, 0-based (0 = מקום 1). המספר קבוע לפרסומת:
     * הוא לא זז כשמאשרים פרסומות אחרות, ונשמר לה גם דרך השהיה ופקיעה.
     * undefined = פרסומת ותיקה שטרם הוקצה לה מספר (מקבלת אחד בפעולת
     * הניהול/האישור הבאה, לפי מקומה הנוכחי על האתר).
     */
    order?: number;
    /**
     * שכפל פרסומת: מקומות נוספים בטור (0-based) שבהם אותה פרסומת מוצגת
     * בנוסף למקומה - למשל 2 ו-6, כך שהיא לא מתחלפת בסבב הרביעיות. נקבע
     * בידי סופר-אדמין; מקום ראשי של פרסומת אחרת גובר עליו.
     */
    extraSlots?: number[];
    /** מושהית: יורדת מהאתר אבל שומרת את הימים שנותרו לה */
    paused?: boolean;
    /** כמה ימים נותרו לה ברגע ההשהיה - מהם היא ממשיכה כשמפעילים מחדש */
    pausedDaysLeft?: number;

    // ----- מפרסם חוזר: גרסה מעודכנת שמחליפה את הפרסומת הקיימת שלו -----
    /** הפרסומת הקודמת של אותו מפרסם שהגרסה הזו באה להחליף (נשמר ב-landing._replacesAdId) */
    replacesAdId?: string;
    /** כותרת אותה גרסה קודמת - כדי שהמנהל יראה מה בדיוק מוחלף */
    replacesTitle?: string;
    /** הסטטוס של הגרסה הקודמת בזמן השליחה. רק 'approved' באמת יורדת מהאתר באישור */
    replacesStatus?: AdStatus;
    /** מי החליפה אותה. פרסומת מסומנת כך היא היסטוריה - לא באה בחשבון להחלפה נוספת */
    supersededBy?: string;
    /** באשפה: נמחקה במסך הניהול ואפשר לשחזר אותה (ראה trashAd) */
    deletedAt?: string;

    // ----- שדות רגעיים: מה קרה בפעולה הנוכחית, לא נשמרים ב-Strapi -----
    /** submitAd: בקשות ממתינות קודמות של אותו מפרסם שהוסרו כרגע מתור האישורים */
    retiredPendingIds?: string[];
    /** approveAd: כותרת הפרסומת שירדה מהאתר כי הגרסה הזו נכנסה במקומה */
    replacedNowTitle?: string;
    /** approveAd: המזהה שלה - כדי שגם ההתראה עליה תרד מתיבת המנהלים */
    replacedNowId?: string;
    /** approveAd: כל מי שירדה עכשיו (מפרסם שנתקע עם יותר מאחת באוויר) */
    replacedNowIds?: string[];

    // Card fields
    title: string;
    subtitle: string;
    hoverText: string;
    cta: string;
    gradient: string;
    logo: string;
    mainImage: string;
    /** מיקום+זום של התמונה הראשית במשבצת (מהבילדר) */
    mainImageFit: AdImageFit;
    /**
     * פרסומת *נוספת* שנקנתה בכוונה (המפרסם נכנס לסטודיו דרך המחירון ולא
     * דרך "עריכת הפרסומת"). לא מתקשרת לקודמת ולא מורידה אותה באישור.
     */
    standalone?: boolean;
    /**
     * הגישה לבילדר נפתחה בהצהרת "כבר שילמתי" במחירון, בלי שהתשלום אומת.
     * האדמין מוודא שהתשלום אכן התקבל לפני שהוא מאשר את הפרסומת.
     */
    paymentUnverified?: boolean;
    /** תמונה ייעודית לגרסת הנייד; ריק = הנייד מציג את התמונה הראשית */
    mobileImage: string;
    /** מיקום+זום של תמונת הנייד */
    mobileImageFit: AdImageFit;
    /**
     * חותם התוכן של שלוש התמונות - משמש כ-?v= בכתובת שמגישה אותן, כדי
     * שקאש "לנצח" בדפדפן ובקצה יתחלף ברגע שהתמונה מוחלפת. ראה imageStamp.
     */
    imgVersion: string;
    /** העיצוב שנקבע בבילדר (לוגו, רצועה, כותרת). null = מודעה ותיקה */
    adStyle: AdStyle | null;

    // Landing
    landing: {
        headline: string;
        pitch: string;
        extended: string;
        image: string;
        advantages: [string, string, string];
        uniqueness: string;
        phone: string;
        whatsapp: string;
        website: string;
        email: string;
        address: string;
        hours: string;
        products: Array<{ id: number; name: string; price: string; image: string; description: string }>;
    };
}

// ----- מיפוי בין סכמת Strapi לטיפוס שלנו -----

interface StrapiAdAttrs {
    ad_status: AdStatus;
    title: string;
    subtitle: string | null;
    hover_text: string | null;
    cta: string | null;
    gradient: string | null;
    logo: string | null;
    main_image: string | null;
    // ה-fit ומיקום התצוגה חיים בתוך ה-JSON של landing — לסכמת submitted-ad
    // ב-Strapi אין עמודות ייעודיות, ושדה json מקבל מפתחות נוספים בלי שינוי סכמה.
    landing:
        | (SubmittedAd['landing'] & {
              mainImageFit?: unknown;
              _standalone?: unknown;
              _paymentUnverified?: unknown;
              mobileImage?: unknown;
              mobileImageFit?: unknown;
              adStyle?: unknown;
              _order?: unknown;
              _extraSlots?: unknown;
              _paused?: unknown;
              _pausedDaysLeft?: unknown;
              _replacesAdId?: unknown;
              _replacesTitle?: unknown;
              _supersededBy?: unknown;
              _deletedAt?: unknown;
              _deletedStatus?: unknown;
          })
        | null;
    submitted_by_id: string | null;
    submitted_by_email: string | null;
    submitted_by_name: string | null;
    submitted_at: string | null;
    decided_at: string | null;
    decided_by: string | null;
    rejection_reason: string | null;
    expires_at: string | null;
    duration_days: number | null;
    company_name: string | null;
    payment_amount: number | string | null;
    reminders_sent: ReminderStage[] | null;
}

interface StrapiAd extends StrapiAdAttrs {
    /** חותם התמונות מהשרת - רק ברשימה הרזה (light=1) */
    img_version?: string;
    id: number;
    documentId: string;
    createdAt?: string;
    updatedAt?: string;
}

function emptyLanding(): SubmittedAd['landing'] {
    return {
        headline: '', pitch: '', extended: '', image: '',
        advantages: ['', '', ''],
        uniqueness: '', phone: '', whatsapp: '', website: '', email: '',
        address: '', hours: '', products: [],
    };
}

function fromStrapi(s: StrapiAd): SubmittedAd {
    const logo = s.logo ?? '';
    const mainImage = s.main_image ?? '';
    const mobileImage = typeof s.landing?.mobileImage === 'string' ? s.landing.mobileImage : '';
    // גם תמונות דף הנחיתה נכנסות לחותם: כולן מוגשות מאותה כתובת עם אותו ?v=,
    // ולכן החלפת אחת מהן חייבת להחליף אותו - אחרת קאש ה-immutable יחזיק ישנה.
    const landingImages: string[] = [
        typeof s.landing?.image === 'string' ? s.landing.image : '',
        ...(Array.isArray(s.landing?.products)
            ? s.landing.products.map((p: { image?: string }) => p?.image ?? '')
            : []),
    ];
    return {
        id: s.documentId,
        status: s.ad_status,
        submittedBy: (s.submitted_by_id || s.submitted_by_email || s.submitted_by_name)
            ? {
                id: s.submitted_by_id ?? undefined,
                email: s.submitted_by_email ?? undefined,
                name: s.submitted_by_name ?? undefined,
              }
            : undefined,
        submittedAt: s.submitted_at ?? s.createdAt ?? new Date().toISOString(),
        decidedAt: s.decided_at ?? undefined,
        decidedBy: s.decided_by ?? undefined,
        rejectionReason: s.rejection_reason ?? undefined,
        expiresAt: s.expires_at ?? undefined,
        durationDays: s.duration_days ?? undefined,
        companyName: s.company_name ?? undefined,
        paymentAmount: s.payment_amount != null ? Number(s.payment_amount) : undefined,
        remindersSent: Array.isArray(s.reminders_sent) ? s.reminders_sent : [],
        order: typeof s.landing?._order === 'number' ? s.landing._order : undefined,
        extraSlots: parseExtraSlots(s.landing?._extraSlots),
        paused: s.landing?._paused === true,
        pausedDaysLeft: typeof s.landing?._pausedDaysLeft === 'number' ? s.landing._pausedDaysLeft : undefined,
        replacesAdId: typeof s.landing?._replacesAdId === 'string' ? s.landing._replacesAdId : undefined,
        replacesTitle: typeof s.landing?._replacesTitle === 'string' ? s.landing._replacesTitle : undefined,
        supersededBy: typeof s.landing?._supersededBy === 'string' ? s.landing._supersededBy : undefined,
        // באשפה - מחיקה רכה: הרשומה נשארת כ-rejected והמצב הקודם נשמר לשחזור
        deletedAt: typeof s.landing?._deletedAt === 'string' ? s.landing._deletedAt : undefined,
        title: s.title ?? '',
        subtitle: s.subtitle ?? '',
        hoverText: s.hover_text ?? '',
        cta: s.cta ?? '',
        gradient: s.gradient ?? '',
        logo,
        mainImage,
        mainImageFit: parseAdImageFit(s.landing?.mainImageFit),
        standalone: s.landing?._standalone === true,
        paymentUnverified: s.landing?._paymentUnverified === true,
        mobileImage,
        mobileImageFit: parseAdImageFit(s.landing?.mobileImageFit),
        // ברשימה הרזה (listApprovedLive) אין תמונות לגזור מהן - השרת שולח את החותם
        imgVersion: s.img_version ?? imageStamp(logo, mainImage, mobileImage, ...landingImages),
        // null במודעות שנשלחו לפני שהעיצוב נשמר — הצרכן נופל ל-legacyAdStyle
        adStyle: parseAdStyle(s.landing?.adStyle),
        landing: s.landing ?? emptyLanding(),
    };
}

async function fetchByStatus(status: AdStatus): Promise<SubmittedAd[]> {
    try {
        const data = await strapiGetAll<StrapiAd>(ENDPOINT, {
            'filters[ad_status][$eq]': status,
            'sort':                    'submitted_at:desc',
        });
        // סינון לפי אתר: האוסף משותף, ובלי זה פרסומות של אתרים אחרים ברשת
        // היו נכנסות לכאן. בקוד ולא ב-Strapi כי אין עמודה ייעודית.
        return data.filter(belongsToThisSite).map(fromStrapi);
    } catch (e) {
        if (e instanceof StrapiContentTypeError) {
            console.warn('[adsStore] submitted-ad content type לא רשום ב-Strapi - מחזיר []');
            return [];
        }
        throw e;
    }
}

/**
 * רשימה לפי סטטוס - דרך ה-cache, עם dedup לקריאות מקבילות.
 *
 * חובה: התמונות שמורות כ-base64 בתוך הרשומה, ולכן כל פרסומת שוקלת ~700KB
 * וכל שליפה של הרשימה היא מטען כבד. טעינה אחת של /admin/ads-review קוראת
 * לרשימת המאושרות חמש פעמים במקביל; בלי ה-dedup הזה השרת נחנק, כל בקשה
 * חצתה את ה-timeout של 6 שניות והדף נפתח ריק ("הבאקאנד לא זמין") - בלי
 * הפרסומת הממתינה ובלי כפתורי אשר/דחה.
 */
function listByStatus(status: AdStatus): Promise<SubmittedAd[]> {
    return cached(
        `ads:by-status:${status}`,
        status === 'approved' ? TTL_ADS : TTL_REVIEW,
        () => fetchByStatus(status),
    );
}

/** סדר התצוגה באתר: קודם מי שקיבל מיקום ידני, אחריהם החדשות ביותר. */
function byDisplayOrder(a: SubmittedAd, b: SubmittedAd): number {
    const ao = a.order ?? Number.MAX_SAFE_INTEGER;
    const bo = b.order ?? Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    return new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime();
}

/**
 * מסנן גרסאות שהוחלפו: מי שיש לה ברשימה יורשת מאושרת (עדכון שלה שכבר
 * אושר, שאינו מוחלף בעצמו) - גם אם סימון ההחלפה לא נכתב, למשל כשה-PUT
 * של ההורדה ב-supersedeAd נכשל אחרי שהאישור כבר עבר. בלי זה אותה פרסומת
 * הופיעה פעמיים: הגרסה החדשה "באוויר" והישנה "פג התוקף", באותו מקום בטור.
 *
 * בכוונה לא מסתיר לפי הדגל _supersededBy לבדו: דגל שנשאר מגלגול קודם על
 * פרסומת חיה (ראה approveAd) היה מעלים אותה מהאתר. הדגל ממשיך להיבדק
 * במקומות שכבר בודקים אותו (getMyAds, findPredecessors).
 */
function withoutReplaced(list: SubmittedAd[]): SubmittedAd[] {
    const replaced = new Set(
        list
            .filter(a => a.status === 'approved' && a.replacesAdId && !a.supersededBy)
            .map(a => a.replacesAdId as string),
    );
    // גם מה שבאשפה מסונן - האשפה מוצגת רק במסך הניהול (listTrash)
    return list.filter(a => !replaced.has(a.id) && !a.deletedAt);
}

async function findByDocumentId(id: string): Promise<StrapiAd | null> {
    try {
        const res = await strapiGet<{ data: StrapiAd | null }>(`${ENDPOINT}/${id}`);
        return res.data ?? null;
    } catch (e) {
        if (e instanceof StrapiContentTypeError) return null;
        // 404 - לא קיים
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes('404')) return null;
        throw e;
    }
}

// ============================================================
// מפרסם חוזר: זיהוי גרסה מעודכנת של פרסומת קיימת
// ------------------------------------------------------------
// מפרסם ששב לשפר את הפרסומת שלו שולח רשומה חדשה לגמרי - אין בבילדר
// "עריכה" של רשומה קיימת. בלי הקישור שכאן המנהל היה מקבל התראה שנייה
// שנראית כמו בקשה חדשה, ואישור שלה היה מוסיף פרסומת שנייה ליד הישנה
// במקום להחליף אותה.
// ============================================================

/** טלפון ישראלי מנורמל להשוואה: ספרות בלבד, 972 → 0 */
function normPhone(raw: string | undefined | null): string {
    const digits = (raw ?? '').replace(/\D/g, '').replace(/^972/, '0');
    return digits.length >= 9 ? digits : '';
}

type AdvertiserIdentity = Pick<SubmittedAd, 'submittedBy'> & { landing?: { email?: string; phone?: string } };

/**
 * מפתחות הזהות של מפרסם. יותר ממפתח אחד בכוונה: אפשר לשלוח פרסומת גם
 * בלי להתחבר, ואז אין submittedBy כלל והזיהוי היחיד הוא פרטי הקשר שבדף
 * הנחיתה. שתי פרסומות הן של אותו מפרסם אם הן חולקות ולו מפתח אחד.
 */
function identityKeys(ad: AdvertiserIdentity): string[] {
    const keys: string[] = [];
    if (ad.submittedBy?.id) keys.push(`id:${ad.submittedBy.id}`);
    const email = (ad.submittedBy?.email || ad.landing?.email || '').trim().toLowerCase();
    if (email) keys.push(`email:${email}`);
    const phone = normPhone(ad.landing?.phone);
    if (phone) keys.push(`phone:${phone}`);
    return keys;
}

function sameAdvertiser(a: AdvertiserIdentity, b: AdvertiserIdentity): boolean {
    const keysB = new Set(identityKeys(b));
    return identityKeys(a).some(k => keysB.has(k));
}

const byNewest = (a: SubmittedAd, b: SubmittedAd) =>
    new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime();

/**
 * עוקב אחרי שרשרת ההחלפות (_supersededBy) עד הגלגול העדכני ביותר של
 * הפרסומת. נחוץ כשעורכים לפי מזהה ישן: בין השליחה לאישור יכלה להיכנס
 * גרסה נוספת, והפעולה צריכה לפגוש את מה שחי על האתר בפועל.
 */
async function resolveLatestVersion(id: string): Promise<SubmittedAd | null> {
    let cur = await getAd(id).catch(() => null);
    for (let hops = 0; cur?.supersededBy && hops < 6; hops++) {
        const next = await getAd(cur.supersededBy).catch(() => null);
        if (!next) break;
        cur = next;
    }
    return cur;
}

/**
 * בקשות ממתינות קודמות שהן עריכות של אותה פרסומת ספציפית - השליחה
 * החדשה מייתרת אותן. בקשות של פרסומות אחרות של אותו מפרסם לא נוגעות:
 * הוא רשאי לערוך כמה מהמשבצות שלו במקביל.
 */
async function findStalePendingEditsOf(targetId: string, identity: AdvertiserIdentity): Promise<SubmittedAd[]> {
    try {
        const pending = await listByStatus('pending');
        return pending
            .filter(a => !a.supersededBy && a.replacesAdId === targetId && sameAdvertiser(a, identity))
            .sort(byNewest);
    } catch (e) {
        console.warn('[adsStore] findStalePendingEditsOf failed:', e instanceof Error ? e.message : e);
        return [];
    }
}

/**
 * מה כבר יש למפרסם הזה במערכת:
 *  target       - הפרסומת שהשליחה החדשה היא גרסה מעודכנת שלה. סדר העדיפות
 *                 מאושרת → ממתינה → נדחתה: המאושרת היא זו שנמצאת בפועל על
 *                 האתר וצריכה לרדת כשהחדשה תאושר.
 *  stalePending - כל הבקשות הממתינות שלו. השליחה החדשה מייתרת את כולן,
 *                 והן יורדות מהתור כדי שהמנהל יראה בקשה אחת לכל מפרסם.
 *
 * גם נדחתה נחשבת: "נדחה, תיקן ושלח שוב" הוא המסלול הנפוץ ביותר של מפרסם
 * חוזר, ובלעדיו ההתראה הייתה מנוסחת כבקשה חדשה לגמרי. מנדחתה אין מה
 * להוריד מהאתר - הקישור שם נועד לניסוח ולהקשר בלבד.
 * שגיאה כאן לעולם לא מפילה שליחה - מפרסם חוזר שלא זוהה מתנהג כמפרסם חדש.
 */
async function findPredecessors(
    identity: AdvertiserIdentity,
): Promise<{ target: SubmittedAd | null; stalePending: SubmittedAd[] }> {
    let candidates: SubmittedAd[];
    try {
        const [approved, pending, rejected] = await Promise.all([
            listByStatus('approved'),
            listByStatus('pending'),
            listByStatus('rejected'),
        ]);
        candidates = [...approved, ...pending, ...rejected];
    } catch (e) {
        console.warn('[adsStore] findPredecessors failed:', e instanceof Error ? e.message : e);
        return { target: null, stalePending: [] };
    }
    const mine = candidates.filter(a => !a.supersededBy && sameAdvertiser(a, identity));
    const live = mine.filter(a => a.status === 'approved').sort(byNewest);
    const stalePending = mine.filter(a => a.status === 'pending').sort(byNewest);
    const past = mine.filter(a => a.status === 'rejected').sort(byNewest);
    return { target: live[0] ?? stalePending[0] ?? past[0] ?? null, stalePending };
}

/**
 * מוציא גרסה ישנה מהמחזור אחרי שגרסה מעודכנת נכנסה במקומה.
 * הסטטוס 'rejected' הוא הארכיון היחיד שיש בסכמה - הפרסומת יורדת מהאתר
 * ומהתור, אבל נשארת בטאב "נדחו" עם הסיבה, כך שאפשר להחזיר אותה אם
 * ההחלפה הייתה בטעות. שום דבר לא נמחק.
 */
async function supersedeAd(old: SubmittedAd, newAdId: string, decidedBy: string, reason: string): Promise<void> {
    await strapiPut(`${ENDPOINT}/${old.id}`, {
        data: {
            ad_status:        'rejected',
            decided_at:       new Date().toISOString(),
            decided_by:       decidedBy,
            rejection_reason: reason,
            // null ולא '' - Strapi פוסל מחרוזת ריקה בשדה datetime, וה-PUT
            // היה נכשל בשקט אחרי שהגרסה החדשה כבר אושרה
            expires_at:       null,
            landing: {
                ...(old.landing as unknown as Record<string, unknown>),
                _supersededBy: newAdId,
            },
        },
    });
    invalidate('ads:');
}

// ============================================================
// API ציבורי
// ============================================================

export async function listPending(): Promise<SubmittedAd[]> {
    // "pending" ו-"rejected" שמורים יחד כדי לשמר את התנהגות הגרסה הקודמת
    // (שם listPending החזיר גם נדחות, וה-UI מסנן לפי status)
    const [pending, rejected] = await Promise.all([
        listByStatus('pending'),
        listByStatus('rejected'),
    ]);
    // מה שבאשפה שמור כ-rejected, אבל הוא לא "נדחה" - מוצג בלשונית האשפה
    return [...pending, ...rejected.filter(a => !a.deletedAt)];
}

/** כל המאושרות - כולל מושהות ופגות תוקף. לתצוגת הניהול בלבד. */
export async function listApproved(): Promise<SubmittedAd[]> {
    // withoutReplaced מחזיר מערך חדש (או את המקורי) - עותק לפני מיון,
    // כי המערך עצמו יושב ב-cache ומשותף לכל הקוראים.
    // גרסה שהוחלפה בעדכון מאושר לא מוצגת לצד היורשת שלה.
    return [...withoutReplaced(await listByStatus('approved'))].sort(byDisplayOrder);
}

/**
 * המאושרות בלי התמונות, לתצוגה באתר: ה-layout רץ בכל ניווט, והרשימה המלאה שוקלת ~11MB
 * (base64 של כל אתרי הרשת). light=1 (community-backend) מחזיר 'data:' במקום כל תמונה,
 * בתשובה אחת בלי עמודים. בלי site - פרסומות ותיקות של האתר הזה הן בלי _site.
 * לקריאה בלבד: אסור לכתוב רשומה כזו חזרה ל-Strapi, התמונות שלה יימחקו.
 */
async function fetchApprovedLight(): Promise<SubmittedAd[]> {
    try {
        const res = await strapiGet<{ data: StrapiAd[] }>(ENDPOINT, {
            light: '1',
            'filters[ad_status][$eq]': 'approved',
            'pagination[pageSize]':    '100',
        });
        return (res.data ?? []).filter(belongsToThisSite).map(fromStrapi);
    } catch (e) {
        if (e instanceof StrapiContentTypeError) return [];
        throw e;
    }
}

/** האם הפרסומת אמורה להיות מוצגת לגולש עכשיו */
function isLiveNow(ad: SubmittedAd, now = Date.now()): boolean {
    if (ad.paused) return false;
    if (!ad.expiresAt) return true;
    const t = new Date(ad.expiresAt).getTime();
    return !Number.isFinite(t) || t > now;
}

/**
 * מה שהאתר עצמו מציג: מאושרות שאינן מושהות ושתוקפן לא פג.
 * בלי הסינון הזה תאריך הפקיעה היה מספר בלבד - פרסומת "פגה" המשיכה
 * להופיע בטור, וקיצוב תקופה במסך הניהול לא היה משפיע על מה שרואים.
 */
export async function listApprovedLive(): Promise<SubmittedAd[]> {
    const now = Date.now();
    const list = await cached('ads:light:approved', TTL_ADS, fetchApprovedLight);
    return [...withoutReplaced(list)].sort(byDisplayOrder).filter(a => isLiveNow(a, now));
}

// ============================================================
// הגשת תמונות הפרסומת ככתובת, לא כ-base64 בתוך הדף
// ------------------------------------------------------------
// התמונות שמורות ב-Strapi כ-data:image/...;base64 בתוך הרשומה. כשה-layout
// החזיר אותן כמות שהן, כל טעינת דף *באתר כולו* סחבה אותן שוב: דף הבית שקל
// 4.44MB, מתוכם 4.07MB תמונות (וכל תמונה נשלחה פעמיים - פעם ב-HTML ופעם
// בנתוני ההידרציה). זה שרף את מכסת ה-Fast Origin Transfer של Vercel תוך
// ~2,300 צפיות, ומשם התחיל throttling ו-503 אקראיים.
//
// במקום זה ה-layout מחזיר כתובת ל-/api/ad-image/<id>/<kind>, והתמונה נשלפת
// פעם אחת ונשמרת בקאש של הדפדפן ושל הקצה - כך היא לא נספרת שוב בכל צפייה.
// ============================================================

/**
 * שלוש הראשונות הן תמונות הכרטיס בטור. `landing` ו-`product-<n>` הן של דף
 * הנחיתה (/ads/<id>) - הדף שאליו מגיעה כל לחיצה על פרסומת, ולכן גם הוא
 * חייב להגיש תמונות מכתובת ולא מוטבעות (הוא שקל 1.2-2MB לצפייה).
 */
export type AdImageKind = 'logo' | 'main' | 'mobile' | 'landing' | `product-${number}`;

const FIXED_KINDS = ['logo', 'main', 'mobile', 'landing'];

export function isAdImageKind(v: string | undefined): v is AdImageKind {
    if (!v) return false;
    return FIXED_KINDS.includes(v) || /^product-\d+$/.test(v);
}

function pickImage(ad: SubmittedAd, kind: AdImageKind): string {
    if (kind === 'logo') return ad.logo;
    if (kind === 'main') return ad.mainImage;
    if (kind === 'mobile') return ad.mobileImage;
    if (kind === 'landing') return ad.landing?.image ?? '';
    const idx = Number(kind.slice('product-'.length));
    return ad.landing?.products?.[idx]?.image ?? '';
}

/**
 * הכתובת שבה הצרכן (RightAdBanner / הפופ-אפ בנייד) ימשוך את התמונה.
 * ריק נשאר ריק (הצרכן בודק אמת/שקר), וערך שאינו data: - למשל כתובת חיצונית
 * במודעה ותיקה - עובר כמות שהוא.
 */
export function adImageUrl(ad: SubmittedAd, kind: AdImageKind): string {
    const raw = pickImage(ad, kind);
    if (!raw) return '';
    if (!raw.startsWith('data:')) return raw;
    return `/api/ad-image/${ad.id}/${kind}?v=${ad.imgVersion}`;
}

/**
 * אותה רשומה, כשכל שדות התמונה שבה הוחלפו בכתובות - לדף הנחיתה /ads/<id>,
 * שמחזיר את הפרסומת המלאה ולכן סחב את כל התמונות המוטבעות (1.2-2MB לצפייה,
 * 94-98% מהדף). הדף הזה הוא היעד של כל לחיצה על פרסומת, כלומר בדיוק המסך
 * של מי שכבר התעניין - ושם המשקל הכי כואב.
 *
 * חל רק על פרסומת מאושרת: התצוגה המקדימה של המנהל (?preview=1) מציגה גם
 * ממתינות/נדחות, ולהן הנתיב לא מגיש תמונות בכוונה - שם התמונות נשארות
 * מוטבעות, וזה בסדר כי זה מסך ניהול נדיר.
 */
export function withAdImageUrls(ad: SubmittedAd): SubmittedAd {
    if (ad.status !== 'approved') return ad;
    const products = Array.isArray(ad.landing?.products)
        ? ad.landing.products.map((p, i) => ({
            ...p,
            image: p?.image ? adImageUrl(ad, `product-${i}`) : '',
        }))
        : [];
    return {
        ...ad,
        logo: adImageUrl(ad, 'logo'),
        mainImage: adImageUrl(ad, 'main'),
        mobileImage: adImageUrl(ad, 'mobile'),
        landing: {
            ...ad.landing,
            image: adImageUrl(ad, 'landing'),
            products,
        },
    };
}

/**
 * פרסומת מאושרת אחת לנתיב התמונה. כשרשימת המאושרות כבר חמה במופע - ממנה,
 * בלי round-trip. במופע קר - רק הרשומה הבודדת: הרשימה המלאה (~700KB לכל
 * פרסומת) בשביל תמונה אחת חצתה את ה-timeout מול Strapi והפילה 500.
 */
async function findApprovedAd(id: string): Promise<SubmittedAd | undefined> {
    const list = peekCached<SubmittedAd[]>('ads:by-status:approved');
    if (list) return list.find(a => a.id === id);
    return cached(`ads:img:${id}`, TTL_ADS, async () => {
        const res = await strapiGet<{ data: StrapiAd[] }>(ENDPOINT, {
            'filters[documentId][$eq]': id,
            'filters[ad_status][$eq]':  'approved',
            'pagination[pageSize]':     '1',
        });
        const s = res.data?.[0];
        return s && belongsToThisSite(s) ? fromStrapi(s) : undefined;
    });
}

/**
 * הבייטים עצמם, לנתיב שמגיש אותם. רק מפרסומת מאושרת - שומר סף: תמונות של
 * פרסומת שלא אושרה לא נחשפות. שגיאת רשת נזרקת החוצה (הנתיב מחזיר 503).
 */
export async function getApprovedAdImage(
    id: string,
    kind: AdImageKind,
): Promise<{ mime: string; bytes: ArrayBuffer } | null> {
    const ad = await findApprovedAd(id);
    if (!ad) return null;
    return decodeDataImage(pickImage(ad, kind));
}

/**
 * מצב הפרסומת האחרונה של משתמש - לכרטיס "הנכסים שלי" באזור האישי.
 * בלי זה האזור האישי הכיר רק את הטיוטה שב-localStorage, ולכן קרא
 * "פרסומת בעריכה · מחק טיוטה" גם למי שהפרסומת שלו כבר מזמן על האתר.
 * מאושרת קודמת לממתינה קודמת לנדחתה - זה מה שמעניין את המפרסם לראות.
 */
export async function getMyLatestAdStatus(
    identity: { id?: string; email?: string },
): Promise<{ status: AdStatus; title: string; id: string } | null> {
    if (!identity.id && !identity.email) return null;
    try {
        const all = await Promise.all([
            listByStatus('approved'), listByStatus('pending'), listByStatus('rejected'),
        ]);
        const mine = all.flat().filter(a => !a.supersededBy && sameAdvertiser(a, {
            submittedBy: { id: identity.id, email: identity.email },
        }));
        const pick = (s: AdStatus) => mine.filter(a => a.status === s).sort(byNewest)[0];
        const ad = pick('approved') ?? pick('pending') ?? pick('rejected');
        return ad ? { status: ad.status, title: ad.title, id: ad.id } : null;
    } catch (e) {
        console.warn('[adsStore] getMyLatestAdStatus failed:', e instanceof Error ? e.message : e);
        return null;
    }
}

export async function getAd(id: string): Promise<SubmittedAd | null> {
    const s = await findByDocumentId(id);
    return s ? fromStrapi(s) : null;
}

export interface MyAdSummary {
    id: string;
    title: string;
    subtitle: string;
    status: AdStatus;
    /** מקום בטור הפרסומות (1..12) - רק למאושרות */
    slot?: number;
    expiresAt?: string;
    paused: boolean;
    /** מוצגת בפועל על האתר עכשיו (מאושרת, לא מושהית ולא פגה) */
    live: boolean;
    rejectionReason?: string;
    /** מתי פורסמה לאחרונה בכל אתרי הרשת (סנדיקציה) - לכפתור הסופר-אדמין */
    syndicatedAt?: string;
    /** כתובת תמונת הכרטיס (קאש immutable, ראה adImageUrl) - רק למאושרות; לממתינה/נדחית אין נתיב תמונה */
    thumb?: string;
}

/**
 * כל הפרסומות של המשתמש - לרשימת "הנכסים שלי" באזור האישי, שם לכל
 * פרסומת יש כפתור עריכה משלה. גרסאות שהוחלפו לא נכללות - הן היסטוריה
 * של פרסומת אחרת. בלי תמונות: רשומה מלאה שוקלת ~700KB ואי אפשר לצרף
 * כמה כאלה לכל טעינת פרופיל.
 */
export async function getMyAds(identity: { id?: string; email?: string }): Promise<MyAdSummary[]> {
    if (!identity.id && !identity.email) return [];
    try {
        const [approved, pending, rejected] = await Promise.all([
            listByStatus('approved'), listByStatus('pending'), listByStatus('rejected'),
        ]);
        const me = { submittedBy: { id: identity.id, email: identity.email } };
        // גרסה שהוחלפה בעדכון מאושר יורדת מהרשימה (גם בלי דגל) - הפרסומת
        // מופיעה פעם אחת, ומספר המקום מחושב בלי הגרסה הרפאים
        const approvedShown = withoutReplaced(approved);
        const slots = computeSlots(approvedShown);
        const now = Date.now();
        const statusRank: Record<AdStatus, number> = { approved: 0, pending: 1, rejected: 2 };
        return [...approvedShown, ...pending, ...rejected]
            .filter(a => !a.supersededBy && !a.deletedAt && sameAdvertiser(a, me))
            .map(a => {
                // חותמת הסנדיקציה חיה בתוך ה-JSON של landing (אין עמודה בסכמה)
                const syncAt = (a.landing as unknown as { _syndicatedAt?: unknown } | null)?._syndicatedAt;
                return {
                    id: a.id,
                    title: a.title,
                    subtitle: a.subtitle,
                    status: a.status,
                    slot: a.status === 'approved' ? (slots.get(a.id) ?? 0) + 1 : undefined,
                    expiresAt: a.expiresAt,
                    paused: a.paused === true,
                    live: a.status === 'approved' && isLiveNow(a, now),
                    rejectionReason: a.rejectionReason,
                    syndicatedAt: typeof syncAt === 'string' ? syncAt : undefined,
                    thumb: a.status === 'approved' ? adImageUrl(a, 'main') || undefined : undefined,
                };
            })
            .sort((a, b) => statusRank[a.status] - statusRank[b.status] || (a.slot ?? 99) - (b.slot ?? 99));
    } catch (e) {
        console.warn('[adsStore] getMyAds failed:', e instanceof Error ? e.message : e);
        return [];
    }
}

/**
 * הפרסומת המלאה לעריכה בבילדר - לבעליה בלבד. הבדיקה לפי מפתחות הזהות
 * של המפרסם (id/email, וגם פרטי הקשר שבדף הנחיתה), כדי שאי אפשר יהיה
 * למשוך תוכן של פרסומת זרה בניחוש מזהה. מזהה של גלגול ישן מוביל
 * לגרסה העדכנית ביותר של אותה פרסומת.
 */
export async function getOwnAdForEdit(
    id: string,
    identity: { id?: string; email?: string },
): Promise<SubmittedAd | null> {
    if (!identity.id && !identity.email) return null;
    const ad = await resolveLatestVersion(id);
    if (!ad) return null;
    const me = { submittedBy: { id: identity.id, email: identity.email } };
    return sameAdvertiser(ad, me) ? ad : null;
}

/**
 * העברת בעלות על פרסומת למשתמש רשום אחר - אותו דגם כמו העברת נכס
 * (action transfer_owner ב-/api/items/[id]). הפרסומת עצמה לא משתנה: אותו
 * מקום בטור, אותו תוקף ואותו עיצוב. מתחלף רק submitted_by, ואיתו מי
 * שרואה אותה ב"הפרסומות שלי" ויכול לערוך אותה בבילדר.
 *
 * submitted_by_email קודם לאימייל שבדף הנחיתה במפתחות הזהות, ולכן אחרי
 * ההעברה הנותן כבר לא מזוהה כבעלים גם כשפרטי הקשר בדף הם שלו.
 *
 * בקשות עדכון ממתינות של אותה פרסומת עוברות איתה - אחרת הנותן היה נשאר
 * עם גרסה ממתינה של פרסומת שכבר לא שלו, והמקבל לא היה רואה אותה.
 *
 * null = לא נמצאה, או שהמבקש אינו הבעלים (ואינו סופר-אדמין).
 */
export async function transferAdOwner(
    id: string,
    giver: { id?: string; email?: string; name?: string },
    recipient: { id: string; email?: string; name?: string },
    opts: { asSuperAdmin?: boolean } = {},
): Promise<SubmittedAd | null> {
    const ad = await resolveLatestVersion(id);
    if (!ad) return null;
    const me = { submittedBy: { id: giver.id, email: giver.email } };
    if (!opts.asSuperAdmin && !sameAdvertiser(ad, me)) return null;

    const pendingEdits = ad.status === 'pending' ? [] : await findStalePendingEditsOf(ad.id, ad);
    const now = new Date().toISOString();
    for (const a of [ad, ...pendingEdits]) {
        await strapiPut(`${ENDPOINT}/${a.id}`, {
            data: {
                submitted_by_id:    recipient.id,
                submitted_by_email: recipient.email || null,
                submitted_by_name:  recipient.name || null,
                landing: {
                    ...(a.landing as unknown as Record<string, unknown>),
                    // תיעוד על הרשומה עצמה - שקיפות למקבל ולמנהלים
                    _transferredFrom: giver.name || giver.email || '',
                    _transferredAt:   now,
                },
            },
        });
    }
    invalidate('ads:');
    return ad;
}

function toAdStatus(raw: unknown): AdStatus | null {
    return raw === 'pending' || raw === 'approved' || raw === 'rejected' ? raw : null;
}

/** בירור סטטוס של פרסומת אחת. null = לא הצלחנו לברר (תקלה) - שונה מ-'missing' */
async function fetchAdStatusOne(id: string): Promise<AdStatus | 'missing' | null> {
    try {
        const res = await strapiGet<{ data: { ad_status?: string } | null }>(
            `${ENDPOINT}/${id}`,
            { 'fields[0]': 'ad_status' },
        );
        if (!res?.data) return 'missing';
        return toAdStatus(res.data.ad_status);
    } catch (e) {
        if (e instanceof StrapiContentTypeError) return null;
        const msg = e instanceof Error ? e.message : String(e);
        return msg.includes('404') ? 'missing' : null;
    }
}

/**
 * הסטטוס הנוכחי של פרסומות לפי מזהה - בשליפת ad_status בלבד. הרשומה המלאה
 * נושאת תמונות base64 של ~700KB, ואי אפשר למשוך אותה בכל טעינת עמוד רק כדי
 * לדעת אם הבקשה עדיין ממתינה להחלטה.
 *
 * 'missing' = הרשומה כבר לא קיימת (נמחקה). מזהה שלא הצלחנו לברר עליו כלום
 * פשוט לא נכנס למפה - כדי שהקורא לא יסיק ממנו בטעות שהבקשה טופלה.
 */
export async function getAdStatuses(ids: string[]): Promise<Map<string, AdStatus | 'missing'>> {
    const out = new Map<string, AdStatus | 'missing'>();
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return out;

    const params: Record<string, string> = {
        'fields[0]':         'ad_status',
        'pagination[limit]': String(unique.length),
    };
    unique.forEach((id, i) => { params[`filters[documentId][$in][${i}]`] = id; });
    try {
        const res = await strapiGet<{ data: Array<{ documentId?: string; ad_status?: string }> }>(ENDPOINT, params);
        for (const row of res?.data ?? []) {
            const st = toAdStatus(row?.ad_status);
            if (row?.documentId && st) out.set(row.documentId, st);
        }
    } catch (e) {
        console.warn('[adsStore] getAdStatuses failed:', e instanceof Error ? e.message : e);
    }
    // מה שלא חזר בשליפה הקבוצתית - בדיקה פרטנית, כי "לא חזר" יכול להיות גם
    // רשומה שנמחקה וגם תקלה בשליפה, ורק 404 ודאי מצדיק לסמן בקשה כטופלה.
    await Promise.all(unique.filter(id => !out.has(id)).map(async (id) => {
        const st = await fetchAdStatusOne(id);
        if (st) out.set(id, st);
    }));
    return out;
}

export async function submitAd(
    // imgVersion נגזר מהתמונות עצמן בקריאה מ-Strapi (fromStrapi) ולא נשלח פנימה
    payload: Omit<SubmittedAd, 'id' | 'status' | 'submittedAt' | 'imgVersion'> & {
        /** עריכה ממוקדת: מזהה הפרסומת הספציפית ש"ערוך" נלחץ עליה בנכסים */
        editOfAdId?: string;
    },
): Promise<SubmittedAd> {
    const now = new Date().toISOString();
    // עריכה ממוקדת: המפרסם לחץ "ערוך" על פרסומת מסוימת בנכסים שלו והמזהה
    // שלה הגיע עם השליחה. הגרסה החדשה מקושרת אליה בלבד - האישור יחליף
    // בדיוק אותה ולא ייגע בשאר הפרסומות של המפרסם. מזהה שלא שייך לאותו
    // מפרסם (טעות/זיוף) לא מכובד, ונופלים לזיהוי הרגיל לפי זהות.
    const explicitRaw = !payload.standalone && payload.editOfAdId
        ? await resolveLatestVersion(payload.editOfAdId)
        : null;
    const explicitTarget = explicitRaw && sameAdvertiser(explicitRaw, payload) ? explicitRaw : null;
    // מפרסם חוזר: מחפשים לפני היצירה, כדי שהרשומה החדשה עצמה לא תופיע ברשימה.
    // פרסומת נוספת שנקנתה בכוונה (הגעה דרך המחירון) לא מחפשת קודמת בכלל -
    // היא לא באה במקום שום דבר, וזיהוי "מפרסם חוזר" לפי זהות היה הורג את
    // הפרסומת שהוא כבר משלם עליה.
    const { target: predecessor, stalePending } = payload.standalone
        ? { target: null, stalePending: [] as SubmittedAd[] }
        : explicitTarget
            ? { target: explicitTarget, stalePending: await findStalePendingEditsOf(explicitTarget.id, payload) }
            : await findPredecessors(payload);
    const res = await strapiPost<{ data: StrapiAd }>(ENDPOINT, {
        data: {
            ad_status:           'pending',
            title:               payload.title,
            subtitle:            payload.subtitle,
            hover_text:          payload.hoverText,
            cta:                 payload.cta,
            gradient:            payload.gradient,
            logo:                payload.logo,
            main_image:          payload.mainImage,
            // ה-fit והעיצוב נארזים בתוך landing (json) — אין עמודה ייעודית בסכמה,
            // ומפתח לא-מוכר ברמת ה-attributes היה מפיל את הבקשה ב-400.
            // _site משייך את הפרסומת לאתר הזה באוסף המשותף
            // _replacesAdId מקשר לגרסה הקודמת של אותו מפרסם: ההתראה למנהל
            // מדברת על עדכון, והאישור מחליף את הישנה במקום להוסיף לידה.
            landing:             {
                ...payload.landing,
                mainImageFit: parseAdImageFit(payload.mainImageFit),
                // תמונת הנייד נוסעת גם היא בתוך landing — אין לה עמודה בסכמה
                mobileImage: payload.mobileImage ?? '',
                mobileImageFit: parseAdImageFit(payload.mobileImageFit),
                // נשמר עם המודעה: גם באישור, שבא אחר-כך, אסור להוריד את הקיימת
                ...(payload.standalone ? { _standalone: true } : {}),
                // הצהרת "כבר שילמתי" שלא אומתה - האדמין רואה אזהרה לפני האישור
                ...(payload.paymentUnverified ? { _paymentUnverified: true } : {}),
                // העיצוב שהמפרסם קבע בבילדר — בלעדיו המודעה מתפרסמת עם
                // ברירות המחדל של האתר ולא עם מה שהוא ראה על המסך
                adStyle: parseAdStyle(payload.adStyle),
                _site: SITE_ID,
                ...(predecessor ? { _replacesAdId: predecessor.id, _replacesTitle: predecessor.title } : {}),
            },
            submitted_by_id:     payload.submittedBy?.id ?? null,
            submitted_by_email:  payload.submittedBy?.email ?? null,
            submitted_by_name:   payload.submittedBy?.name ?? null,
            submitted_at:        now,
            // התקופה שהמפרסם קנה (חודש / חצי שנה). בלי זה approveAd נפל
            // תמיד ל-30 יום, ומי ששילם על חצי שנה קיבל חודש.
            duration_days:       payload.durationDays ?? null,
        },
    });
    // בלי זה הבקשה החדשה לא נראית במסך הניהול עד שה-cache פג, וגם שליחה
    // נוספת בתוך אותו חלון לא הייתה מזהה אותה כקודמת שלה
    invalidate('ads:');
    const ad = fromStrapi(res.data);
    // לא נשענים על מה ש-Strapi מחזיר בתשובת ה-POST: אם עמודת ה-json לא
    // הוחזרה, ההתראה למנהל הייתה מנוסחת בטעות כבקשה חדשה במקום כעדכון
    if (predecessor) {
        ad.replacesAdId   = predecessor.id;
        ad.replacesTitle  = predecessor.title;
        ad.replacesStatus = predecessor.status;
    }
    // כמו replacesAdId: לא נשענים על מה שחזר ב-POST, כדי שההתראה למנהל
    // תדע בוודאות שמדובר במשבצת נוספת ולא בעדכון
    if (payload.standalone) ad.standalone = true;
    if (payload.paymentUnverified) ad.paymentUnverified = true;

    // בקשות קודמות שעדיין ממתינות לאישור לא צריכות להישאר בתור: המנהל אמור
    // לראות בקשה אחת לכל מפרסם - האחרונה - ולא שתי בקשות שנראות כפולות.
    // מאושרת קודמת נשארת חיה עד שהחדשה תאושר, אחרת האתר היה נשאר בלי פרסומת.
    const retired: string[] = [];
    for (const stale of stalePending) {
        try {
            await supersedeAd(stale, ad.id, 'system', 'הוחלפה בגרסה מעודכנת שהמפרסם שלח');
            retired.push(stale.id);
        } catch (e) {
            console.warn('[adsStore] retire pending predecessor failed:', e instanceof Error ? e.message : e);
        }
    }
    if (retired.length > 0) ad.retiredPendingIds = retired;
    return ad;
}

export interface ApproveOptions {
    /** אשר כפרסומת נוספת ואל תוריד את הקודמת - למפרסם שבאמת רוצה שתיים במקביל */
    keepPrevious?: boolean;
}

export async function approveAd(
    id: string,
    decidedBy: string,
    durationDays?: number,
    opts: ApproveOptions = {},
): Promise<SubmittedAd | null> {
    const existing = await findByDocumentId(id);
    if (!existing) return null;
    const current = fromStrapi(existing);

    // פרסומת נוספת שנקנתה בכוונה מתנהגת בדיוק כמו keepPrevious: היא לא
    // באה במקום כלום, והמפרסם משלם על שתי המשבצות.
    const keepPrevious = opts.keepPrevious || current.standalone === true;

    // גרסה מעודכנת נכנסת *במקום* הפרסומת שאליה היא מקושרת - ורק במקומה:
    // אותו מקום בטור ואותו תאריך סיום, ומיד אחרי האישור המקושרת יורדת
    // מהאתר. הקישור נקבע בשליחה (עריכה ממוקדת מהנכסים, או זיהוי מפרסם
    // חוזר), וכאן עוקבים אחרי שרשרת ההחלפות למקרה שבינתיים אושרה גרסה
    // נוספת. שאר הפרסומות החיות של אותו מפרסם לא נוגעות: מפרסם עם כמה
    // משבצות מעדכן אחת בלי שהאחרות יירדו מהאתר.
    const linked = current.replacesAdId && !keepPrevious
        ? await resolveLatestVersion(current.replacesAdId)
        : null;
    const replacing = linked && linked.id !== id && linked.status === 'approved' && !linked.supersededBy
        ? linked
        : null;
    const replacingAll = replacing ? [replacing] : [];

    const now = new Date();
    // התקופה שהמפרסם כבר שילם עליה ממשיכה כרגיל: אותו תאריך פקיעה, לא
    // ספירה חדשה. שדרוג הפרסומת לא מאריך ולא מקצר את הזמן שנותר לה.
    // מבין כמה גרסאות שיורדות - הרחוקה ביותר, שלא לגזול זמן ששולם עליו.
    const inheritedExpiry = replacingAll
        .filter(a => !a.paused && a.expiresAt && new Date(a.expiresAt).getTime() > now.getTime())
        .map(a => a.expiresAt as string)
        .sort()
        .pop() ?? null;
    const days = durationDays ?? existing.duration_days
        ?? (inheritedExpiry ? (replacing?.durationDays ?? DEFAULT_DURATION_DAYS) : DEFAULT_DURATION_DAYS);
    const expires = inheritedExpiry ?? new Date(now.getTime() + days * DAY_MS).toISOString();

    // ----- מספר המקום בטור (1..16) -----
    // ברירת המחדל: פרסומת חדשה תופסת את המספר הפנוי הנמוך ביותר ואף אחת
    // לא זזה ממקומה. גרסה מחליפה יורשת את המספר של הישנה; פרסומת שהורדה
    // ואושרה מחדש חוזרת למקומה הקודם אם הוא עדיין פנוי.
    let slot: number | undefined;
    try {
        const approvedNow = (await listByStatus('approved')).filter(a => a.id !== id);
        const slots = await ensureSlotsPersisted(approvedNow);
        const taken = new Set(slots.values());
        for (const a of approvedNow) for (const n of a.extraSlots ?? []) taken.add(n);
        const inherited = replacing ? slots.get(replacing.id) : undefined;
        if (inherited !== undefined) {
            slot = inherited;
        } else if (typeof current.order === 'number' && current.order >= 0 && !taken.has(current.order)) {
            slot = current.order;
        } else {
            slot = 0;
            while (taken.has(slot)) slot++;
        }
    } catch (e) {
        // כשל בהקצאה לא מפיל אישור - הפרסומת תקבל מספר בפעולת הניהול הבאה
        console.warn('[adsStore] slot assignment failed:', e instanceof Error ? e.message : e);
        slot = typeof current.order === 'number' && current.order >= 0 ? current.order : undefined;
    }

    const data: Record<string, unknown> = {
        ad_status:        'approved',
        decided_at:       now.toISOString(),
        decided_by:       decidedBy,
        rejection_reason: null,
        duration_days:    days,
        expires_at:       expires,
        reminders_sent:   [],
    };
    if (slot !== undefined) {
        const landing: Record<string, unknown> = { ...(current.landing as unknown as Record<string, unknown>), _order: slot };
        // גרסה מחליפה יורשת גם את השכפולים של הישנה
        if (replacing?.extraSlots?.length) landing._extraSlots = replacing.extraSlots;
        // פרסומת שמאושרת עכשיו היא בהגדרה לא "גרסה ישנה שהוחלפה". דגל
        // _supersededBy שנשאר מגלגול קודם גרם לפרסומת חיה להיראות מוחלפת:
        // גרסה מעודכנת של המפרסם לא זיהתה אותה ולא הורידה אותה באישור.
        delete landing._supersededBy;
        data.landing = landing;
    }
    if (replacing?.companyName && !current.companyName)     data.company_name   = replacing.companyName;
    if (replacing?.paymentAmount && !current.paymentAmount) data.payment_amount = replacing.paymentAmount;

    const res = await strapiPut<{ data: StrapiAd }>(`${ENDPOINT}/${id}`, { data });
    invalidate('ads:');
    const approved = fromStrapi(res.data);

    // סדר הפעולות מכוון: קודם החדשה עולה, רק אחר-כך הישנות יורדות. כשל
    // כאן משאיר אותן באוויר (מצב שהמנהל רואה ויכול לתקן) - עדיף מלהוריד
    // את הישנה ואז להיכשל בהעלאת החדשה ולהשאיר את המפרסם בלי פרסומת.
    const retiredNow: string[] = [];
    const retiredTitles: string[] = [];
    for (const old of replacingAll) {
        try {
            await supersedeAd(old, id, decidedBy, 'הוחלפה בגרסה מעודכנת שאישרת');
            retiredNow.push(old.id);
            retiredTitles.push(old.title);
        } catch (e) {
            console.warn('[adsStore] supersede on approve failed:', e instanceof Error ? e.message : e);
        }
    }
    if (retiredNow.length > 0) {
        approved.replacedNowTitle = retiredTitles.join('", "');
        approved.replacedNowId    = retiredNow[0];
        approved.replacedNowIds   = retiredNow;
    }
    return approved;
}

export async function rejectAd(id: string, decidedBy: string, reason?: string): Promise<SubmittedAd | null> {
    const existing = await findByDocumentId(id);
    if (!existing) return null;
    const res = await strapiPut<{ data: StrapiAd }>(`${ENDPOINT}/${id}`, {
        data: {
            ad_status:        'rejected',
            decided_at:       new Date().toISOString(),
            decided_by:       decidedBy,
            rejection_reason: reason ?? null,
        },
    });
    invalidate('ads:');
    return fromStrapi(res.data);
}

export async function unrejectAd(id: string): Promise<SubmittedAd | null> {
    const existing = await findByDocumentId(id);
    if (!existing) return null;
    const data: Record<string, unknown> = {
        ad_status:        'pending',
        decided_at:       null,
        decided_by:       null,
        rejection_reason: null,
    };
    // פרסומת שירדה כי גרסה מעודכנת נכנסה במקומה, והמנהל מחזיר אותה בכוונה:
    // מסירים את סימון ההחלפה כדי שתתנהג שוב כבקשה ממתינה רגילה
    if (existing.landing?._supersededBy != null) {
        const landing = { ...(existing.landing as unknown as Record<string, unknown>) };
        delete landing._supersededBy;
        data.landing = landing;
    }
    const res = await strapiPut<{ data: StrapiAd }>(`${ENDPOINT}/${id}`, { data });
    invalidate('ads:');
    return fromStrapi(res.data);
}

export async function unapproveAd(id: string): Promise<SubmittedAd | null> {
    const existing = await findByDocumentId(id);
    if (!existing) return null;
    const res = await strapiPut<{ data: StrapiAd }>(`${ENDPOINT}/${id}`, {
        data: {
            ad_status:        'pending',
            decided_at:       null,
            decided_by:       null,
            rejection_reason: null,
            // ממתינה אין לה תוקף; null ולא '' - Strapi פוסל '' בשדה datetime.
            // בלי זה "הפרסומות שלי" הציגה "עד <תאריך>" על פרסומת שירדה מהאתר.
            expires_at:       null,
        },
    });
    invalidate('ads:');
    return fromStrapi(res.data);
}

// ----- אשפה: מחיקה רכה, שחזור, ופגות תוקף לחידוש -----

/**
 * "מחק" במסך הניהול - לאשפה ולא לצמיתות: הפרסומת יורדת מהאתר (ad_status
 * rejected) ונעלמת מהרשימות, אבל התוכן שלה נשמר ואפשר לשחזר אותה. המצב
 * הקודם נשמר ב-landing (_deletedStatus), יחד עם המקום בטור והתוקף.
 */
export async function trashAd(id: string): Promise<{ title: string } | null> {
    const existing = await findByDocumentId(id);
    if (!existing) return null;
    if (typeof existing.landing?._deletedAt === 'string') return { title: existing.title ?? '' };
    await strapiPut(`${ENDPOINT}/${id}`, {
        data: {
            ad_status: 'rejected',
            landing: {
                ...(existing.landing ?? {}),
                _deletedAt: new Date().toISOString(),
                _deletedStatus: existing.ad_status ?? 'pending',
            },
        },
    });
    invalidate('ads:');
    return { title: existing.title ?? '' };
}

/** שחזור מהאשפה למצב שלפני המחיקה. מאושרת חוזרת לאוויר אם התוקף שלה עוד
 *  לא עבר; אם עבר - היא מופיעה באשפה כפגה, לחידוש. */
export async function restoreAd(id: string): Promise<{ title: string } | null> {
    const existing = await findByDocumentId(id);
    if (!existing || typeof existing.landing?._deletedAt !== 'string') return null;
    const landing = { ...existing.landing } as Record<string, unknown>;
    const prev = landing._deletedStatus;
    const status: AdStatus = prev === 'approved' || prev === 'rejected' ? prev : 'pending';
    delete landing._deletedAt;
    delete landing._deletedStatus;
    await strapiPut(`${ENDPOINT}/${id}`, { data: { ad_status: status, landing } });
    invalidate('ads:');
    return { title: existing.title ?? '' };
}

export interface TrashItem {
    id: string;
    title: string;
    advertiserName: string;
    kind: 'deleted' | 'expired';
    at: string;
}

/** האשפה של מסך הניהול: מה שנמחק (לשחזור) ומאושרות שפג תוקפן (לחידוש),
 *  החדשות בראש. */
export async function listTrash(): Promise<TrashItem[]> {
    const [rejected, approved] = await Promise.all([listByStatus('rejected'), listByStatus('approved')]);
    const now = Date.now();
    const deleted = rejected.filter(a => a.deletedAt);
    const expired = withoutReplaced(approved)
        .filter(a => !a.paused && !!a.expiresAt && Date.parse(a.expiresAt) <= now);
    return [...deleted, ...expired]
        .map((a): TrashItem => ({
            id: a.id,
            title: a.title,
            advertiserName: a.submittedBy?.name || a.submittedBy?.email || '-',
            kind: a.deletedAt ? 'deleted' : 'expired',
            at: a.deletedAt || a.expiresAt || '',
        }))
        .sort((x, y) => (Date.parse(y.at) || 0) - (Date.parse(x.at) || 0));
}

export async function removeAd(id: string): Promise<boolean> {
    const existing = await findByDocumentId(id);
    if (!existing) return false;
    try {
        await strapiDelete(`${ENDPOINT}/${id}`);
        invalidate('ads:');
        return true;
    } catch {
        return false;
    }
}

// ----- מקומות ממוספרים בטור הפרסומות (1..16) -----

export type MoveDirection = 'up' | 'down';

/** מקומות השכפול השמורים ב-landing._extraSlots (0-based, בלי כפילויות) */
function parseExtraSlots(raw: unknown): number[] {
    if (!Array.isArray(raw)) return [];
    const nums = raw.filter(
        (n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < AD_SLOT_COUNT,
    );
    return [...new Set(nums)].sort((a, b) => a - b);
}

/**
 * כותב מספר מקום לפרסומת. המספר נשמר ב-landing._order, אותה עמודת json
 * שכבר נושאת מפתחות פנימיים (_site, mainImageFit) - כדי לא לשנות סכמה
 * ב-Strapi. שולחים את כל אובייקט ה-landing כי Strapi מחליף עמודת json
 * במלואה, ומפתח חסר היה נמחק.
 */
async function writeOrder(ad: SubmittedAd, order: number): Promise<void> {
    await strapiPut(`${ENDPOINT}/${ad.id}`, {
        data: { landing: { ...(ad.landing as unknown as Record<string, unknown>), _order: order } },
    });
}

/**
 * המספר האפקטיבי של כל פרסומת ברשימה (0-based). מי שכבר נקבע לה מספר -
 * שומרת עליו (בהתנגשות, הראשונה בסדר התצוגה גוברת); מי שאין לה מקבלת את
 * המספר הפנוי הנמוך ביותר, לפי סדר התצוגה הנוכחי. כך פרסומות ותיקות בלי
 * מספר מקבלות בדיוק את מקומן של היום - ההקצאה הראשונה לא מזיזה כלום.
 */
function computeSlots(list: SubmittedAd[]): Map<string, number> {
    const bySlot = new Map<string, number>();
    const taken = new Set<number>();
    const display = [...list].sort(byDisplayOrder);
    for (const ad of display) {
        if (typeof ad.order === 'number' && ad.order >= 0 && !taken.has(ad.order)) {
            bySlot.set(ad.id, ad.order);
            taken.add(ad.order);
        }
    }
    // מקומות השכפול שמורים - פרסומת בלי מספר לא נוחתת עליהם
    for (const ad of display) {
        for (const n of ad.extraSlots ?? []) taken.add(n);
    }
    let next = 0;
    for (const ad of display) {
        if (bySlot.has(ad.id)) continue;
        while (taken.has(next)) next++;
        bySlot.set(ad.id, next);
        taken.add(next);
    }
    return bySlot;
}

/** מספרי המקומות לתצוגה (1-based) - לדפי שרת שמציגים "מקום N מתוך 16" */
export function computeAdSlots(list: SubmittedAd[]): Map<string, number> {
    return new Map([...computeSlots(list)].map(([id, s]) => [id, s + 1]));
}

/**
 * שכפל פרסומת: המקומות הנוספים האפקטיביים של כל פרסומת (1-based). מקום
 * ראשי של פרסומת אחרת גובר על שכפול, ובהתנגשות בין שני שכפולים - הראשונה
 * בסדר התצוגה.
 */
export function computeAdExtraSlots(
    list: SubmittedAd[],
    slots: Map<string, number> = computeSlots(list),
): Map<string, number[]> {
    const taken = new Set(slots.values());
    const out = new Map<string, number[]>();
    for (const ad of [...list].sort(byDisplayOrder)) {
        const mine: number[] = [];
        for (const n of ad.extraSlots ?? []) {
            if (taken.has(n)) continue;
            taken.add(n);
            mine.push(n + 1);
        }
        if (mine.length > 0) out.set(ad.id, mine);
    }
    return out;
}

/**
 * כותב את מקומות השכפול של פרסומת, יחד עם המקום הראשי שלה - כי Strapi
 * מחליף את עמודת ה-landing במלואה, ו-_order שנכתב רגע קודם
 * (ensureSlotsPersisted) עוד לא נמצא בעותק שבזיכרון.
 */
async function writeSlots(ad: SubmittedAd, order: number, extra: number[]): Promise<void> {
    await strapiPut(`${ENDPOINT}/${ad.id}`, {
        data: {
            landing: {
                ...(ad.landing as unknown as Record<string, unknown>),
                _order: order,
                _extraSlots: extra,
            },
        },
    });
}

/**
 * מקבע ב-Strapi מספר מקום לכל פרסומת ברשימה שעדיין אין לה (או שהמספר
 * השמור מתנגש). כותב רק את מי שהשתנה - בהקצאה הראשונה זו כל הרשימה,
 * ומכאן והלאה כלום. רץ בפעולות ניהול בלבד, לא בנתיבי קריאה.
 */
async function ensureSlotsPersisted(list: SubmittedAd[]): Promise<Map<string, number>> {
    const slots = computeSlots(list);
    const dirty = list.filter(ad => ad.order !== slots.get(ad.id));
    if (dirty.length > 0) {
        await Promise.all(dirty.map(ad => writeOrder(ad, slots.get(ad.id)!)));
        invalidate('ads:');
    }
    return slots;
}

/**
 * מזיז פרסומת מאושרת מקום אחד למעלה/למטה: מחליפה מספרים עם השכנה
 * בסדר התצוגה. שאר הפרסומות לא זזות.
 * מחזיר null אם הפרסומת לא נמצאה או שהיא כבר בקצה הרשימה.
 */
export async function moveApprovedAd(
    id: string,
    direction: MoveDirection,
): Promise<{ title: string; position: number; total: number } | null> {
    const list = await listApproved();
    const slots = await ensureSlotsPersisted(list);
    const sorted = [...list].sort((a, b) => (slots.get(a.id) ?? 0) - (slots.get(b.id) ?? 0));
    const from = sorted.findIndex(a => a.id === id);
    if (from === -1) return null;
    const to = direction === 'up' ? from - 1 : from + 1;
    if (to < 0 || to >= sorted.length) return null;

    const moved = sorted[from];
    const other = sorted[to];
    const movedSlot = slots.get(moved.id)!;
    const otherSlot = slots.get(other.id)!;
    await Promise.all([writeOrder(moved, otherSlot), writeOrder(other, movedSlot)]);
    invalidate('ads:');
    return { title: moved.title, position: otherSlot + 1, total: AD_SLOT_COUNT };
}

/**
 * מציב פרסומת מאושרת במקום מספרי מסוים בטור (1..16). מקום תפוס - השתיים
 * מתחלפות זו בזו; שאר הפרסומות לא זזות. המספר נשאר קבוע לפרסומת גם דרך
 * השהיה ופקיעה - כשהיא חוזרת לאוויר היא חוזרת לאותו מקום.
 */
export async function setAdSlot(
    id: string,
    requested: number,
): Promise<{ title: string; slot: number; swappedTitle?: string; swappedSlot?: number } | null> {
    const n = Math.round(Number(requested));
    if (!Number.isFinite(n)) return null;
    const target = Math.min(AD_SLOT_COUNT, Math.max(1, n)) - 1;

    const list = await listApproved();
    const ad = list.find(a => a.id === id);
    if (!ad) return null;
    const slots = await ensureSlotsPersisted(list);
    const cur = slots.get(id) ?? 0;
    if (cur === target) return { title: ad.title, slot: target + 1 };

    const occupant = list.find(a => a.id !== id && slots.get(a.id) === target) ?? null;
    // מקום שהוא שכפול של הפרסומת עצמה - הראשי והשכפול מתחלפים, והיא
    // ממשיכה לתפוס את אותם מקומות. שכפול של פרסומת אחרת - מתפנה עבורה.
    const ownExtra = (ad.extraSlots ?? []).includes(target);
    const extraOwner = occupant
        ? null
        : (list.find(a => a.id !== id && (a.extraSlots ?? []).includes(target)) ?? null);
    const writes: Promise<void>[] = [];
    if (ownExtra) {
        writes.push(writeSlots(ad, target, (ad.extraSlots ?? []).map(n => (n === target ? cur : n))));
    } else {
        writes.push(writeOrder(ad, target));
    }
    if (occupant) writes.push(writeOrder(occupant, cur));
    if (extraOwner) {
        writes.push(writeSlots(
            extraOwner,
            slots.get(extraOwner.id)!,
            (extraOwner.extraSlots ?? []).filter(n => n !== target),
        ));
    }
    await Promise.all(writes);
    invalidate('ads:');
    return {
        title: ad.title,
        slot: target + 1,
        ...(occupant ? { swappedTitle: occupant.title, swappedSlot: cur + 1 } : {}),
    };
}

/**
 * שכפל פרסומת: מוסיף לפרסומת מאושרת מקום נוסף בטור (1..16), כך שהיא מוצגת
 * בכמה רביעיות - למשל 2 ו-6, והיא נשארת באותה משבצת בלי להתחלף. רק מקום
 * פנוי: מקום של פרסומת אחרת (גם מושהית/פגה) או שכפול שלה - נדחה.
 * 'same' = כל המקומות הפנויים באותה רביעייה (2 → 6, 10, 14), כך שהפרסומת
 * קבועה בטור לאורך כל הסבב.
 */
export async function addAdExtraSlot(
    id: string,
    requested: number | 'same',
): Promise<{ ok: true; title: string; slots: number[] } | { ok: false; error: string } | null> {
    const same = requested === 'same';
    const n = same ? 0 : Math.round(Number(requested));
    if (!same && (!Number.isFinite(n) || n < 1 || n > AD_SLOT_COUNT)) {
        return { ok: false, error: `מקום לא תקין - בחרו מספר בין 1 ל-${AD_SLOT_COUNT}` };
    }
    const list = await listApproved();
    const ad = list.find(a => a.id === id);
    if (!ad) return null;
    const slots = await ensureSlotsPersisted(list);
    const own = slots.get(id)!;
    const extras = ad.extraSlots ?? [];
    const occupantOf = (t: number) =>
        list.find(a => a.id !== id && (slots.get(a.id) === t || (a.extraSlots ?? []).includes(t))) ?? null;

    let targets: number[];
    if (same) {
        targets = [];
        for (let t = own % 4; t < AD_SLOT_COUNT; t += 4) {
            if (t !== own && !extras.includes(t) && !occupantOf(t)) targets.push(t);
        }
        if (targets.length === 0) {
            return {
                ok: false,
                error: `אין מקום פנוי נוסף ברביעייה של המקום הזה - "${ad.title}" כבר שם או שהמקומות תפוסים`,
            };
        }
    } else {
        const target = n - 1;
        if (own === target || extras.includes(target)) {
            return { ok: false, error: `"${ad.title}" כבר מוצגת במקום ${n}` };
        }
        const occupant = occupantOf(target);
        if (occupant) {
            return {
                ok: false,
                error: `מקום ${n} תפוס בידי "${occupant.title}" - העבירו אותה קודם או בחרו מקום פנוי`,
            };
        }
        targets = [target];
    }
    await writeSlots(ad, own, [...extras, ...targets].sort((a, b) => a - b));
    invalidate('ads:');
    return { ok: true, title: ad.title, slots: targets.map(t => t + 1) };
}

/** מבטל שכפול: מסיר מקום נוסף מהפרסומת. המקום הראשי שלה לא זז. */
export async function removeAdExtraSlot(
    id: string,
    requested: number,
): Promise<{ title: string; slot: number } | null> {
    const n = Math.round(Number(requested));
    const list = await listApproved();
    const ad = list.find(a => a.id === id);
    if (!ad || !(ad.extraSlots ?? []).includes(n - 1)) return null;
    const slots = await ensureSlotsPersisted(list);
    await writeSlots(ad, slots.get(id)!, (ad.extraSlots ?? []).filter(x => x !== n - 1));
    invalidate('ads:');
    return { title: ad.title, slot: n };
}

// ----- ניהול תקופת הפרסום: קציבה, השהיה, המשך -----

const MIN_DURATION_DAYS = 1;
const MAX_DURATION_DAYS = 730;

/** מנרמל קלט ימים מהטופס לטווח שפוי */
export function normalizeDurationDays(raw: unknown): number {
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n)) return DEFAULT_DURATION_DAYS;
    return Math.min(MAX_DURATION_DAYS, Math.max(MIN_DURATION_DAYS, n));
}

/**
 * קוצב לפרסומת תקופה חדשה. התקופה נספרת מיום הפרסום, ולכן קציבה ל-7 ימים
 * לפרסומת שכבר רצה 10 ימים מורידה אותה מהאתר מיד - וזו בדיוק המשמעות של
 * "לקצוב". התזכורות מתאפסות כדי שהמפרסם יקבל התראה לפי התאריך החדש.
 */
export async function setAdDuration(id: string, days: number): Promise<{ title: string; expiresAt: string; daysLeft: number } | null> {
    const existing = await findByDocumentId(id);
    if (!existing) return null;
    const from = existing.decided_at ?? existing.submitted_at ?? existing.createdAt ?? new Date().toISOString();
    const expires = new Date(new Date(from).getTime() + days * DAY_MS);
    const res = await strapiPut<{ data: StrapiAd }>(`${ENDPOINT}/${id}`, {
        data: {
            duration_days:  days,
            expires_at:     expires.toISOString(),
            reminders_sent: [],
        },
    });
    invalidate('ads:');
    const ad = fromStrapi(res.data);
    return {
        title: ad.title,
        expiresAt: expires.toISOString(),
        daysLeft: Math.ceil((expires.getTime() - Date.now()) / DAY_MS),
    };
}

/**
 * קובע תאריך תפוגה שרירותי (מחלון הקציבה). המשך (duration_days) נגזר
 * ממנו ביחס ליום הפרסום, כדי שהטבלה תמשיך להציג "X מתוך Y" עקבי.
 * התזכורות מתאפסות כדי שהמפרסם יקבל התראה לפי התאריך החדש.
 */
export async function setAdExpiry(id: string, expiresIso: string): Promise<{ title: string; expiresAt: string; daysLeft: number } | null> {
    const existing = await findByDocumentId(id);
    if (!existing) return null;
    const expires = new Date(expiresIso);
    if (isNaN(expires.getTime())) return null;
    const from = existing.decided_at ?? existing.submitted_at ?? existing.createdAt ?? new Date().toISOString();
    const days = Math.max(0, Math.ceil((expires.getTime() - new Date(from).getTime()) / DAY_MS));
    const res = await strapiPut<{ data: StrapiAd }>(`${ENDPOINT}/${id}`, {
        data: {
            duration_days:  days,
            expires_at:     expires.toISOString(),
            reminders_sent: [],
        },
    });
    invalidate('ads:');
    const ad = fromStrapi(res.data);
    return {
        title: ad.title,
        expiresAt: expires.toISOString(),
        daysLeft: Math.ceil((expires.getTime() - Date.now()) / DAY_MS),
    };
}

/**
 * השהיה: הפרסומת יורדת מהאתר אבל שומרת את הימים שנותרו לה, וממשיכה
 * מאותה נקודה כשמפעילים אותה מחדש. בשונה מ"הורד מהאתר" - המפרסם לא
 * מפסיד ימים ששילם עליהם, והפרסומת לא חוזרת לתור האישורים.
 */
export async function pauseAd(id: string): Promise<{ title: string; daysLeft: number } | null> {
    const existing = await findByDocumentId(id);
    if (!existing) return null;
    const ad = fromStrapi(existing);
    if (ad.paused) return { title: ad.title, daysLeft: ad.pausedDaysLeft ?? 0 };
    const daysLeft = ad.expiresAt
        ? Math.max(0, Math.ceil((new Date(ad.expiresAt).getTime() - Date.now()) / DAY_MS))
        : (ad.durationDays ?? DEFAULT_DURATION_DAYS);
    await strapiPut(`${ENDPOINT}/${id}`, {
        data: {
            landing: {
                ...(ad.landing as unknown as Record<string, unknown>),
                _paused: true,
                _pausedDaysLeft: daysLeft,
            },
        },
    });
    invalidate('ads:');
    return { title: ad.title, daysLeft };
}

/** המשך אחרי השהיה: הימים שנשמרו נספרים מחדש מהיום. */
export async function resumeAd(id: string): Promise<{ title: string; expiresAt: string; daysLeft: number } | null> {
    const existing = await findByDocumentId(id);
    if (!existing) return null;
    const ad = fromStrapi(existing);
    const daysLeft = ad.pausedDaysLeft ?? ad.durationDays ?? DEFAULT_DURATION_DAYS;
    const expires = new Date(Date.now() + daysLeft * DAY_MS);
    const landing = { ...(ad.landing as unknown as Record<string, unknown>) };
    delete landing._paused;
    delete landing._pausedDaysLeft;
    await strapiPut(`${ENDPOINT}/${id}`, {
        data: {
            landing,
            expires_at:     expires.toISOString(),
            reminders_sent: [],
        },
    });
    invalidate('ads:');
    return { title: ad.title, expiresAt: expires.toISOString(), daysLeft };
}

type EditableFields = Partial<Pick<SubmittedAd, 'title' | 'subtitle' | 'cta' | 'hoverText'>>;

export async function updateAdFields(id: string, fields: EditableFields): Promise<SubmittedAd | null> {
    const data: Record<string, string> = {};
    if (typeof fields.title === 'string')     data.title      = fields.title;
    if (typeof fields.subtitle === 'string')  data.subtitle   = fields.subtitle;
    if (typeof fields.cta === 'string')       data.cta        = fields.cta;
    if (typeof fields.hoverText === 'string') data.hover_text = fields.hoverText;
    if (Object.keys(data).length === 0) return null;

    const existing = await findByDocumentId(id);
    if (!existing) return null;
    const res = await strapiPut<{ data: StrapiAd }>(`${ENDPOINT}/${id}`, { data });
    invalidate('ads:');
    return fromStrapi(res.data);
}

/** מה שהבילדר שולח בשמירה - אותו מטען של הגשת פרסומת רגילה */
export interface AdBuilderPayload {
    title?: string;
    subtitle?: string;
    hoverText?: string;
    cta?: string;
    gradient?: string;
    logo?: string;
    mainImage?: string;
    mainImageFit?: unknown;
    mobileImage?: string;
    mobileImageFit?: unknown;
    adStyle?: unknown;
    landing?: Record<string, unknown>;
}

/**
 * עריכה בסטודיו של פרסומת קיימת *במקום* - הסופר-אדמין ערך אותה מ"ערוך"
 * בטבלת התזמון, ולכן אין גרסה שממתינה לאישור: הרשומה עצמה מתעדכנת.
 * כל המפתחות הפנימיים של landing (_order, _paused, _site, _syndicatedAt...)
 * נשמרים כמות שהם - המקום בטור, ההשהיה והתאריכים לא זזים.
 * פרסומת מוצר של החנות לא נגעת כאן: יש לה מסלול משלה (saveShopAdFromBuilder).
 */
export async function saveAdFromBuilderInPlace(id: string, payload: AdBuilderPayload): Promise<SubmittedAd | null> {
    const row = await findByDocumentId(id);
    if (!row) return null;
    const existing = (row.landing ?? {}) as Record<string, unknown>;
    if (typeof existing._shopProduct === 'string' && existing._shopProduct) return null;

    const internal = Object.fromEntries(Object.entries(existing).filter(([k]) => k.startsWith('_')));
    const landing: Record<string, unknown> = {
        ...(payload.landing ?? {}),
        ...internal,
        mainImageFit:   parseAdImageFit(payload.mainImageFit),
        mobileImage:    typeof payload.mobileImage === 'string' ? payload.mobileImage : '',
        mobileImageFit: parseAdImageFit(payload.mobileImageFit),
        adStyle:        parseAdStyle(payload.adStyle),
    };
    // שדה שנשאר ריק בבילדר לא מוחק את מה שיש בכרטיס - נשאר הקיים
    const res = await strapiPut<{ data: StrapiAd }>(`${ENDPOINT}/${id}`, {
        data: {
            title:      payload.title?.trim() || row.title,
            subtitle:   payload.subtitle?.trim() ?? row.subtitle,
            hover_text: payload.hoverText ?? row.hover_text,
            cta:        payload.cta ?? row.cta,
            gradient:   payload.gradient || row.gradient,
            logo:       payload.logo ?? '',
            main_image: payload.mainImage || row.main_image,
            landing,
        },
    });
    invalidate('ads:');
    return fromStrapi(res.data);
}

// ----- סטטיסטיקות -----

export interface AdsStats {
    pending: number;
    rejected: number;
    approved: number;
    approvedThisWeek: number;
    submittedThisWeek: number;
    total: number;
}

export async function getAdsStats(): Promise<AdsStats> {
    const [pending, rejectedAll, approved] = await Promise.all([
        listByStatus('pending'),
        listByStatus('rejected'),
        listByStatus('approved'),
    ]);
    // מה שבאשפה לא נספר כנדחה
    const rejected = rejectedAll.filter(a => !a.deletedAt);
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const submittedThisWeek = [...pending, ...rejected, ...approved]
        .filter(a => new Date(a.submittedAt).getTime() >= weekAgo).length;
    const approvedThisWeek = approved
        .filter(a => a.decidedAt && new Date(a.decidedAt).getTime() >= weekAgo).length;
    return {
        pending: pending.length,
        rejected: rejected.length,
        approved: approved.length,
        approvedThisWeek,
        submittedThisWeek,
        total: pending.length + rejected.length + approved.length,
    };
}

export async function countPending(): Promise<number> {
    const list = await listByStatus('pending');
    return list.length;
}

// ============================================================
// תזמון + תזכורות פגות תוקף
// ============================================================

export interface AdSchedule {
    id: string;
    title: string;
    advertiserName: string;
    advertiserEmail: string;
    publishedAt: string;
    expiresAt: string;
    durationDays: number;
    daysLeft: number;
    state: 'expired' | 'ending' | 'active' | 'paused';   // ending = ≤7 ימים
    paymentAmount: number;
    /** מספר המקום בטור הפרסומות (1..16) - מוזן ב-listSchedules */
    slot?: number;
    /** שכפל פרסומת: מקומות נוספים (1-based) - מוזן ב-listSchedules */
    extraSlots?: number[];
    /** מתי המפרסם הגיש - מוצג בחלון הקציבה */
    submittedAt: string;
    /** המפרסם הצהיר "כבר שילמתי" והתשלום טרם אומת ידנית */
    paymentUnverified: boolean;
}

export function computeSchedule(ad: SubmittedAd): AdSchedule | null {
    if (ad.status !== 'approved' || !ad.decidedAt) return null;
    const days = ad.durationDays ?? DEFAULT_DURATION_DAYS;
    const publishedAt = ad.decidedAt;
    const expiresAt = ad.expiresAt ?? new Date(new Date(publishedAt).getTime() + days * DAY_MS).toISOString();
    // מושהית: הזמן לא רץ. הימים שנותרו הם אלה שנשמרו ברגע ההשהיה.
    const daysLeft = ad.paused
        ? (ad.pausedDaysLeft ?? days)
        : Math.ceil((new Date(expiresAt).getTime() - Date.now()) / DAY_MS);
    const state: AdSchedule['state'] = ad.paused ? 'paused'
        : daysLeft < 0 ? 'expired'
        : daysLeft <= 7 ? 'ending'
        : 'active';
    return {
        id: ad.id,
        title: ad.title,
        advertiserName: ad.submittedBy?.name ?? ad.companyName ?? '-',
        advertiserEmail: ad.submittedBy?.email ?? '',
        publishedAt,
        expiresAt,
        durationDays: days,
        daysLeft,
        state,
        paymentAmount: ad.paymentAmount ?? 0,
        submittedAt: ad.submittedAt ?? '',
        paymentUnverified: ad.paymentUnverified === true,
    };
}

export async function listSchedules(): Promise<AdSchedule[]> {
    // גרסה שהוחלפה בעדכון מאושר לא מופיעה בטבלת התזמון לצד היורשת שלה
    const approved = withoutReplaced(await listByStatus('approved'));
    // המספר האפקטיבי מחושב בזיכרון בלבד - נתיב קריאה לא כותב ל-Strapi
    const slots = computeSlots(approved);
    const extras = computeAdExtraSlots(approved, slots);
    return approved
        .map(ad => {
            const s = computeSchedule(ad);
            if (s) {
                s.slot = (slots.get(ad.id) ?? 0) + 1;
                s.extraSlots = extras.get(ad.id) ?? [];
            }
            return s;
        })
        .filter((s): s is AdSchedule => s !== null)
        .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
}

// ----- תזכורות אוטומטיות לאזור האישי של המפרסמים -----

interface ReminderRule {
    stage: ReminderStage;
    label: string;
    minDays: number;   // כולל
    maxDays: number;   // כולל
}

const REMINDER_RULES: ReminderRule[] = [
    { stage: '30d', label: '30 ימים',  minDays: 25, maxDays: 30 },
    { stage: '7d',  label: 'שבוע',     minDays: 5,  maxDays: 7 },
    { stage: '1d',  label: 'יום אחרון', minDays: 0,  maxDays: 1 },
];

function nextReminderForAd(ad: SubmittedAd): ReminderRule | null {
    const sched = computeSchedule(ad);
    // מושהית: הזמן עצר, ואין טעם להתריע על פקיעה שלא מתקרבת
    if (!sched || sched.state === 'expired' || sched.state === 'paused') return null;
    const sent = new Set(ad.remindersSent ?? []);
    for (const rule of REMINDER_RULES) {
        if (sent.has(rule.stage)) continue;
        if (sched.daysLeft >= rule.minDays && sched.daysLeft <= rule.maxDays) {
            return rule;
        }
    }
    return null;
}

async function sendReminderMessage(ad: SubmittedAd, rule: ReminderRule): Promise<void> {
    const userId = ad.submittedBy?.id;
    if (!userId) return;
    const sched = computeSchedule(ad);
    if (!sched) return;
    const expiryDate = new Date(sched.expiresAt).toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const label =
        rule.stage === '30d' ? `הפרסומת שלך "${ad.title}" תפוג בעוד ${rule.label}` :
        rule.stage === '7d'  ? `נותר ${rule.label} עד שהפרסומת שלך "${ad.title}" תפוג`  :
                                `היום היום האחרון של הפרסומת שלך "${ad.title}"`;
    const description = rule.stage === '1d'
        ? `הפרסומת תוסר מהאתר בסוף היום (${expiryDate}).\n\nרוצה להאריך? הכנס לאזור האישי שלך וצור איתנו קשר.`
        : `הפרסומת תפוג בתאריך ${expiryDate}.\n\nכדי להאריך את הפרסום או לעדכן את התוכן - היכנס לאזור האישי שלך.`;
    try {
        await createItem({
            category:    'message',
            label,
            description,
            icon:        rule.stage === '1d' ? '⏰' : '📅',
            color:       rule.stage === '1d' ? 'red' : rule.stage === '7d' ? 'amber' : 'blue',
            user_id:     userId,
            extra_fields: {
                type:        'ad_expiry_reminder',
                stage:       rule.stage,
                ad_id:       ad.id,
                ad_title:    ad.title,
                expires_at:  sched.expiresAt,
                sent_at:     new Date().toISOString(),
            },
        });
    } catch (e) {
        console.warn('[adsStore] sendReminderMessage failed:', e);
    }
}

/**
 * רושם ב-Strapi שהשלב הזה כבר נשלח. מחזיר האם הרישום הצליח.
 *
 * ה-invalidate כאן הוא לב העניין: רשימת המאושרות יושבת ב-cache, וה-PUT
 * לבדו לא נגע בו. לכן כל טעינה נוספת של דף הניהול בתוך חלון ה-cache קראה
 * רשימה ישנה שבה reminders_sent עדיין ריק - ושלחה למפרסם את אותה תזכורת
 * שוב ושוב. כך נערמו ארבע הודעות "הפרסומת שלך תפוג בעוד 30 ימים".
 */
async function markReminderSent(ad: SubmittedAd, stage: ReminderStage): Promise<boolean> {
    const next = Array.from(new Set([...(ad.remindersSent ?? []), stage]));
    try {
        await strapiPut(`${ENDPOINT}/${ad.id}`, { data: { reminders_sent: next } });
        ad.remindersSent = next;   // הרשומה שבזיכרון, למקרה שהיא עוד בשימוש בסבב הזה
        invalidate('ads:');
        return true;
    } catch (e) {
        console.warn('[adsStore] markReminderSent failed:', e);
        return false;
    }
}

// שתי טעינות של דף הניהול באותו רגע היו מריצות את הלולאה במקביל ושולחות
// כפול, כי שתיהן קראו את הרשימה לפני שהראשונה הספיקה לסמן
let remindersInFlight: Promise<{ sent: number; checked: number }> | null = null;

// אידימפוטנטי: רץ ככל שצריך, שולח תזכורת רק אחת לכל שלב.
// קוראים לזה בכל טעינה של דף ה-admin (lazy cron).
export async function processExpiryReminders(): Promise<{ sent: number; checked: number }> {
    if (remindersInFlight) return remindersInFlight;
    remindersInFlight = runExpiryReminders().finally(() => { remindersInFlight = null; });
    return remindersInFlight;
}

async function runExpiryReminders(): Promise<{ sent: number; checked: number }> {
    let approved: SubmittedAd[];
    try {
        approved = await listByStatus('approved');
    } catch {
        return { sent: 0, checked: 0 };
    }
    let sent = 0;
    for (const ad of approved) {
        const rule = nextReminderForAd(ad);
        if (!rule) continue;
        // מסמנים לפני ששולחים: אם הסימון נכשל עדיף לוותר על התזכורת הזו
        // מאשר לשלוח אותה שוב בכל טעינת עמוד
        if (!(await markReminderSent(ad, rule.stage))) continue;
        await sendReminderMessage(ad, rule);
        sent++;
    }
    return { sent, checked: approved.length };
}

// ============================================================
// סיכומי מפרסמים - קיבוץ לפי email/id
// ============================================================

export interface AdvertiserSummary {
    key: string;             // email או id (לא שני אנשים שונים)
    name: string;
    email: string;
    phone: string;
    address: string;
    companyName: string;
    totalPaid: number;
    adsCount: number;
    activeCount: number;
    firstSubmittedAt: string;
    lastSubmittedAt: string;
    isReturning: boolean;    // יותר מפרסומת אחת
}

export async function listAdvertisers(): Promise<AdvertiserSummary[]> {
    const [pending, approved, rejectedAll] = await Promise.all([
        listByStatus('pending'),
        listByStatus('approved'),
        listByStatus('rejected'),
    ]);
    // גרסאות שהוחלפו הן אותה פרסומת בגלגול קודם - ספירה שלהן הייתה מציגה
    // "3 פרסומות" למפרסם שפשוט שיפר פעמיים את הפרסומת האחת שלו
    const all = [...pending, ...approved, ...rejectedAll].filter(a => !a.supersededBy && !a.deletedAt);
    const map = new Map<string, AdvertiserSummary>();
    for (const ad of all) {
        const key = ad.submittedBy?.email || ad.submittedBy?.id || ad.id;
        const existing = map.get(key);
        // "פעילה עכשיו" = באמת על האתר: לא פגה ולא מושהית
        const schedState = computeSchedule(ad)?.state;
        const isActiveNow = ad.status === 'approved' && schedState !== 'expired' && schedState !== 'paused';
        if (!existing) {
            map.set(key, {
                key,
                name: ad.submittedBy?.name ?? '',
                email: ad.submittedBy?.email ?? '',
                phone: ad.landing?.phone ?? '',
                address: ad.landing?.address ?? '',
                companyName: ad.companyName || ad.title || '',
                totalPaid: ad.paymentAmount ?? 0,
                adsCount: 1,
                activeCount: isActiveNow ? 1 : 0,
                firstSubmittedAt: ad.submittedAt,
                lastSubmittedAt: ad.submittedAt,
                isReturning: false,
            });
        } else {
            existing.adsCount++;
            existing.activeCount += isActiveNow ? 1 : 0;
            existing.totalPaid += ad.paymentAmount ?? 0;
            if (!existing.name && ad.submittedBy?.name) existing.name = ad.submittedBy.name;
            if (!existing.phone && ad.landing?.phone)   existing.phone = ad.landing.phone;
            if (!existing.address && ad.landing?.address) existing.address = ad.landing.address;
            if (!existing.companyName && (ad.companyName || ad.title)) existing.companyName = ad.companyName || ad.title;
            if (new Date(ad.submittedAt) < new Date(existing.firstSubmittedAt)) existing.firstSubmittedAt = ad.submittedAt;
            if (new Date(ad.submittedAt) > new Date(existing.lastSubmittedAt)) existing.lastSubmittedAt = ad.submittedAt;
            existing.isReturning = existing.adsCount > 1;
        }
    }
    return Array.from(map.values()).sort((a, b) => b.totalPaid - a.totalPaid);
}
