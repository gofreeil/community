import { handle as authHandle } from './auth';
import { sequence } from '@sveltejs/kit/hooks';
import type { Handle, HandleServerError } from '@sveltejs/kit';
import {
    verifyTrustToken,
    TRUST_COOKIE_NAME,
    COORD_TRUST_COOKIE_NAME,
} from '$lib/server/totp';
import { getUserTotpSecret } from '$lib/server/db';
import { invalidateBefore } from '$lib/server/cache';
import { viewModeOf, maskRole } from '$lib/server/viewAs';
import { VIEW_AS_COOKIE } from '$lib/viewAs';
import { newErrorRef, resolveActor, notifySuperAdminsOfError } from '$lib/server/errorAlert';

/**
 * לוכד כל שגיאה לא-מטופלת בצד השרת (load/render/actions) *לפני* ש-SvelteKit
 * מציג את עמוד השגיאה. עד היום קריסות כאלה יצאו כ-"500 Internal Error" גולמי
 * בלי שום תיעוד — ואי-אפשר היה לדעת מה נפל (למשל בעמוד "הנכסים שלי"/פרופיל).
 *
 * כאן אנחנו: (1) מדפיסים ללוג את הסטטוס, ה-URL והסטאק המלא כדי לאתר את השורש,
 * (2) מחזירים למשתמש הודעה גנרית (בלי לדלוף פרטים פנימיים) + מזהה תקלה קצר
 * שמוצג גם ב-+error.svelte, כך שתלונת משתמש ניתנת לשיוך מול השורה בלוג.
 */
export const handleError: HandleServerError = async ({ error, event, status, message }) => {
    const ref = newErrorRef();
    // 404 אינו תקלת-אמת — לא מרעישים את הלוג בשבילו
    if (status !== 404) {
        const errMsg = error instanceof Error ? error.message : String(error);
        console.error(
            `[error ${ref}] ${status} "${message}" @ ${event.request.method} ${event.url.pathname}${event.url.search}`,
        );
        console.error(error instanceof Error ? (error.stack ?? error.message) : error);
        // בפיתוח לא שולחים — ה-.env המקומי מדבר עם ה-Strapi הייצורי והתיבה תוצף בכל באג.
        // רק 5xx הוא תקלה שלנו: SvelteKit קורא ל-handleError גם על בקשות פסולות של הגולש
        // (405 "POST method not allowed" מבוט שעושה POST ל-/, 403 CSRF, 400) - לא באג, לא מתריעים.
        // await (ולא fire-and-forget): על Vercel ה-lambda קופא אחרי שליחת התשובה,
        // ועבודה תלויה באוויר עלולה להיקטע. תקרת 2.5ש כדי לא לתקוע את עמוד השגיאה.
        if (process.env.NODE_ENV === 'production' && status >= 500) {
            await Promise.race([
                notifySuperAdminsOfError({
                    ref,
                    status,
                    routeId:   event.route?.id ?? event.url.pathname,
                    url:       `${event.request.method} ${event.url.pathname}${event.url.search}`,
                    path:      event.url.pathname + event.url.search,
                    method:    event.request.method,
                    errMsg,
                    stackHead: error instanceof Error && error.stack
                        ? error.stack.split('\n').slice(0, 8).join('\n').slice(0, 1200)
                        : '',
                    origin:    'server',
                    getActor:  () => resolveActor(event),
                }),
                new Promise<void>((resolve) => setTimeout(resolve, 2500)),
            ]);
        }
    }
    return { message: message ?? 'Internal Error', ref };
};

/**
 * memoization ל-event.locals.auth: ה-jwt callback (כולל קריאת DB) רץ בכל
 * קריאת auth(), ויש עד 5-6 קריאות כאלה פר בקשה (hooks + layout + page loads).
 * עוטפים פעם אחת אחרי authHandle כך שהתוצאה מחושבת פעם אחת לבקשה —
 * מוריד דרמטית עומס וזמן תגובה, במיוחד כש-Strapi איטי.
 */
const memoizeAuth: Handle = async ({ event, resolve }) => {
    const original = event.locals.auth;
    if (typeof original === 'function') {
        let memo: ReturnType<typeof original> | null = null;
        event.locals.auth = (() => (memo ??= original())) as typeof original;
    }
    return resolve(event);
};

/** "החלפת חיבור / תצוגה" למנהלים: מוריד את הסשן לפי העוגייה (viewAs.ts) */
const viewAs: Handle = async ({ event, resolve }) => {
    const mode = viewModeOf(event.cookies.get(VIEW_AS_COOKIE));
    const original = event.locals.auth;
    // נתיבי auth נשארים אמיתיים, כדי שהתנתקות והתחברות יעבדו כרגיל
    if (!mode || typeof original !== 'function' || event.url.pathname.startsWith('/api/auth')) {
        return resolve(event);
    }
    let memo: Promise<unknown> | null = null;
    event.locals.auth = (() =>
        (memo ??= Promise.resolve(original()).then((session) => {
            const u = session?.user;
            // רק למנהל/ת: עוגייה שנשארה בדפדפן לא משפיעה על משתמש אחר
            if (!session || !u || !u.role || u.role === 'user') return session;
            event.locals.viewAsReal = u.role;
            event.locals.viewAsId = u.id;
            if (mode === 'guest') return null;
            return { ...session, user: { ...u, role: maskRole(u.role, mode) } };
        }))) as typeof original;
    return resolve(event);
};

/** בדיקת חסימה - אם המשתמש banned מפנים לדף חסימה */
const checkBanned: Handle = async ({ event, resolve }) => {
    // לא חוסם את דף החסימה עצמו, login, ו-API של auth
    const path = event.url.pathname;
    if (path === '/banned' || path.startsWith('/api/auth') || path === '/login') {
        return resolve(event);
    }
    try {
        const session = await event.locals.auth();
        if (session?.user?.banned) {
            return new Response(null, {
                status: 302,
                headers: { location: '/banned' },
            });
        }
    } catch { /* ignore */ }
    return resolve(event);
};

/**
 * זיהוי-SSO אוטומטי: משתמש שכבר מחובר באתר אחר תחת gofreeil.com מגיע עם
 * עוגיית `gofreeil-auth` אך בלי סשן קהילה. במקרה כזה מפנים פעם אחת ל-/sso-adopt
 * שמקים סשן דרך הספק gofreeil-sso — וכך הוא "כבר מחובר" בלי ללחוץ על כלום.
 * עוגיית `sso_adopt_tried` (שעה) מונעת לולאת-הפניות אם ה-JWT פג/לא תקין.
 */
const ssoAutoAdopt: Handle = async ({ event, resolve }) => {
    const path = event.url.pathname;
    const isHtmlGet =
        event.request.method === 'GET' &&
        (event.request.headers.get('accept') ?? '').includes('text/html');
    const hasShared  = !!event.cookies.get('gofreeil-auth');
    const alreadyTried = !!event.cookies.get('sso_adopt_tried');
    // לא מפנים על נתיבי auth/adopt/login עצמם, על נכסים, או על בקשות שאינן ניווט HTML
    const excluded =
        path.startsWith('/api') ||
        path.startsWith('/sso-adopt') ||
        path === '/login' || path === '/register' || path === '/banned';

    if (isHtmlGet && hasShared && !alreadyTried && !excluded && !event.cookies.get(VIEW_AS_COOKIE)) {
        let loggedIn = false;
        try {
            const session = await event.locals.auth();
            loggedIn = !!session?.user;
        } catch { /* ignore */ }
        if (!loggedIn) {
            event.cookies.set('sso_adopt_tried', '1', {
                path: '/', httpOnly: true, sameSite: 'lax', secure: true, maxAge: 60 * 60,
            });
            const target = event.url.pathname + event.url.search;
            return new Response(null, {
                status: 302,
                headers: { location: `/sso-adopt?redirect=${encodeURIComponent(target)}` },
            });
        }
    }
    return resolve(event);
};

/**
 * שער 2FA לאזור הניהול. רץ ב-hook (לפני ניתוב) כך שהוא חוסם גם טעינת דפים
 * וגם POST-ים ל-form actions ההרסניים (ban/setRole/delete...) — לא רק את ה-UI.
 *
 * הלוגיקה: סופר-אדמין שהפעיל 2FA (סוד TOTP שמור על המשתמש ב-DB) אך אין לו עוגיית
 * מכשיר-מהימן תקפה → GET מופנה ל-/admin/verify, POST נחסם 403. מכשיר שכבר אומת
 * פעם אחת נושא עוגייה חתומה ועובר חלק. אם 2FA לא הופעל כלל — השער שקוף.
 *
 * הסוד נשמר ב-DB (לא ב-env) כדי שההפעלה תהיה שירות-עצמי אטומי: מאמתים קוד מול
 * הסוד ושומרים אותו באותו צעד — אי-אפשר ש-ה-QR שנסרק לא יתאים לסוד השמור.
 */
const adminGate: Handle = async ({ event, resolve }) => {
    const path = event.url.pathname;
    const guarded =
        path.startsWith('/admin') &&
        path !== '/admin/verify' &&
        path !== '/admin/2fa-setup';
    if (!guarded) return resolve(event);

    let session = null;
    try { session = await event.locals.auth(); } catch { /* ignore */ }
    // לא-אדמין: נותנים ל-load/route עצמו לזרוק 403 כרגיל
    if (session?.user?.role !== 'super_admin' || !session.user.id) return resolve(event);

    let secret: string | null = null;
    try { secret = await getUserTotpSecret(session.user.id); } catch { /* ignore */ }
    if (!secret) return resolve(event); // 2FA לא הופעל → שער שקוף

    const identity = session.user.email ?? session.user.id;
    const trusted = verifyTrustToken(event.cookies.get(TRUST_COOKIE_NAME), identity, secret);
    if (trusted) return resolve(event);

    // לא מאומת במכשיר זה
    if (event.request.method === 'GET') {
        const target = event.url.pathname + event.url.search;
        return new Response(null, {
            status: 302,
            headers: { location: `/admin/verify?redirect=${encodeURIComponent(target)}` },
        });
    }
    return new Response('נדרש אימות דו-שלבי', { status: 403 });
};

/**
 * שער 2FA לאזור הרכזים (/coordinator). מקביל ל-adminGate אך פר-משתמש:
 * הסוד נשמר ב-DB (totp_secret על המשתמש) ולא ב-env, כך שכל רכז מגדיר 2FA
 * משלו. רכז שלא הפעיל 2FA → השער שקוף. רכז שהפעיל אך אין לו עוגיית מכשיר-
 * מהימן → GET מופנה ל-/coordinator/verify, POST נחסם 403 (חוסם גם form actions).
 * דפי ההגדרה והאימות עצמם פטורים כדי לא ליצור לולאה.
 */
const coordinatorGate: Handle = async ({ event, resolve }) => {
    const path = event.url.pathname;
    const guarded =
        path.startsWith('/coordinator') &&
        path !== '/coordinator/verify' &&
        path !== '/coordinator/2fa-setup' &&
        path !== '/coordinator/apply';
    if (!guarded) return resolve(event);

    let session = null;
    try { session = await event.locals.auth(); } catch { /* ignore */ }
    // לא מחובר: ה-load של הדף יפנה ל-/login כרגיל
    if (!session?.user?.id) return resolve(event);

    let secret: string | null = null;
    try { secret = await getUserTotpSecret(session.user.id); } catch { /* ignore */ }
    if (!secret) return resolve(event); // 2FA לא הופעל → שער שקוף

    const identity = session.user.email ?? session.user.id;
    const trusted = verifyTrustToken(event.cookies.get(COORD_TRUST_COOKIE_NAME), identity, secret);
    if (trusted) return resolve(event);

    if (event.request.method === 'GET') {
        const target = event.url.pathname + event.url.search;
        return new Response(null, {
            status: 302,
            headers: { location: `/coordinator/verify?redirect=${encodeURIComponent(target)}` },
        });
    }
    return new Response('נדרש אימות דו-שלבי', { status: 403 });
};

const setStrApiCookie: Handle = async ({ event, resolve }) => {
    const isProd = process.env.NODE_ENV === 'production';
    // עוגייה משותפת לכל 13 אתרי gofreeil.com: זיהוי מאוחד מול רשימת המשתמשים
    // האחת ב-Strapi המשותף. כל אתר תחת .gofreeil.com קורא אותה ומזהה את המשתמש
    // ישירות — בלי redirect ובלי הקלדת פרטים.
    //
    // רענון ולא רק יצירה: ה-jwt callback מרענן strapiJwt פג בסשן, אבל בעבר
    // העוגיות נכתבו רק כשהיו חסרות — ונשארו עם טוקן מת עד פקיעתן (90/365 יום).
    // לכן משווים את ערך העוגייה לטוקן שבסשן ומעדכנים בכל אי-התאמה.
    try {
        const session = await event.locals.auth();
        const jwt = (session?.user as { strapiJwt?: string } | undefined)?.strapiJwt;
        if (jwt) {
            // יש סשן תקין → מנקים את דגל ניסיון ה-SSO כדי שמחזור logout/login הבא יעבוד
            if (event.cookies.get('sso_adopt_tried')) {
                event.cookies.delete('sso_adopt_tried', { path: '/' });
            }
            if (event.cookies.get('strapi_jwt') !== jwt) {
                event.cookies.set('strapi_jwt', jwt, {
                    httpOnly: true,
                    secure:   isProd,
                    sameSite: 'strict',
                    path:     '/',
                    maxAge:   60 * 60 * 24 * 365,
                });
            }
            if (isProd && event.cookies.get('gofreeil-auth') !== jwt) {
                event.cookies.set('gofreeil-auth', jwt, {
                    httpOnly: true,
                    secure:   true,
                    sameSite: 'lax',
                    path:     '/',
                    domain:   '.gofreeil.com',
                    maxAge:   60 * 60 * 24 * 365,
                });
            }
        }
    } catch { /* ignore - session unavailable */ }
    return resolve(event);
};

/**
 * עוטפים את ה-handle של Auth ב-try/catch.
 * אם ה-JWT קיים בעוגייה אבל לא תקין (למשל AUTH_SECRET שונה),
 * @auth/sveltekit עלול לזרוק - ואז כל הדפים מקבלים 500.
 * הפתרון: אם handle זורק, נמשיך ב-resolve רגיל (משתמש אנונימי).
 */
/**
 * נתיבי תמונה ציבוריים לחלוטין: תמונת הקדימון (OG) של פריט, תמונות
 * הפרסומות, והתמונה שעל הפין במפה. כולם לא תלויי-משתמש, ולכן עוקפים את
 * ה-auth - אחרת @auth/sveltekit מוסיף Set-Cookie לתשובה, ו-Vercel לעולם
 * לא שומר בקאש תשובה עם עוגייה. בלי העקיפה ה-CDN מחזיר MISS בכל בקשה
 * והתמונה יוצאת מהשרת מחדש בכל פעם.
 */
const PUBLIC_IMAGE_PATH =
    /^\/api\/(?:items\/[^/]+\/og\.jpg|ad-image\/[^/]+\/[^/]+|item-image\/[^/]+\/map|singles-image\/[^/]+\/\d+|user-avatar\/[^/]+|event-image\/[^/]+|coordinators\/[^/]+)$/;

/**
 * כותרות אבטחה (הגנת-עומק) על כל תשובה. בכוונה *בלי* Content-Security-Policy:
 * CSP מחמיר עלול לחסום מפה (Leaflet), Google Analytics ותגובות פייסבוק. אם נרצה
 * CSP - נוסיף בנפרד וקודם ב-Report-Only. שלוש הכותרות כאן לא נוגעות בטעינת משאבים.
 */
function withSecurityHeaders(res: Response): Response {
    res.headers.set('X-Content-Type-Options', 'nosniff');
    res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    // הגנת clickjacking דרך frame-ancestors בלבד (לא CSP מלא!): מתירה לכל האתרים
    // שלך (*.gofreeil.com) להטמיע ב-iframe, חוסמת זרים. לא נוגעת בסקריפטים/מפה/פייסבוק.
    res.headers.set('Content-Security-Policy', "frame-ancestors 'self' https://*.gofreeil.com");
    // HSTS: כופה HTTPS. בלי includeSubDomains/preload בכוונה - לא לכפות על סאב-דומיינים אחרים (footgun שקשה לבטל).
    res.headers.set('Strict-Transport-Security', 'max-age=31536000');
    return res;
}

/**
 * קריאה-אחרי-כתיבה חוצת-מופעים (read-your-writes).
 *
 * ה-cache של השרת (cache.ts) יושב בזיכרון של כל מופע Vercel בנפרד, ו-invalidate
 * אחרי כתיבה מנקה רק את המופע שכתב. הבקשה הבאה של אותו משתמש נוחתת לא פעם
 * במופע אחר - ומקבלת ממנו ערך שנשלף לפני הכתיבה (עד שתי דקות של "השינוי לא
 * נקלט": קציבת תקופה לפרסומת נשמרה ב-Strapi והדף המשיך להציג את הישן).
 *
 * הפתרון: כל תשובה לכתיבה (form action בכל דף, או כל בקשה משנה תחת /admin)
 * מקבלת עוגייה עם חותמת הזמן של סיום הכתיבה. בכל בקשה נכנסת עם העוגייה,
 * המופע שקיבל אותה לומד שכל מה שנשלף לפני החותמת מיושן ושולף מחדש.
 * זול: שליפה חוזרת אחת לכל מפתח לכל מופע, ורק בעקבות כתיבה אמיתית.
 */
const RW_COOKIE = 'rw_since';
const RW_MAX_AGE_SEC = 10 * 60; // ארוך מכל TTL בשכבת ה-cache (המקסימום כיום 2 דקות)
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const readYourWrites: Handle = async ({ event, resolve }) => {
    const seen = Number(event.cookies.get(RW_COOKIE));
    if (Number.isFinite(seen) && seen > 0) invalidateBefore('', seen);

    const res = await resolve(event);

    const isWrite = MUTATING.has(event.request.method)
        && (event.url.search.startsWith('?/') || event.url.pathname.startsWith('/admin'));
    if (isWrite) {
        // אחרי resolve בכוונה - החותמת חייבת להיות מאוחרת מסיום הכתיבה עצמה.
        // cookies.set לא נכנס לתשובה בשלב הזה, ולכן הכותרת נכתבת ישירות.
        res.headers.append('set-cookie', event.cookies.serialize(RW_COOKIE, String(Date.now()), {
            path: '/', httpOnly: true, sameSite: 'lax',
            secure: process.env.NODE_ENV === 'production',
            maxAge: RW_MAX_AGE_SEC,
        }));
    }
    return res;
};

/**
 * נתיבי סריקה של בוטים (וורדפרס/PHP/קבצי סודות) — לאתר הזה אין אף אחד מהם. בלי הקיצור כל
 * ניסיון כזה מרנדר את דף ה-404 המלא (כולל ה-layout) ועולה זמן CPU; כאן עונים בשורה אחת,
 * ו-s-maxage נותן ל-CDN של Vercel לזכור את התשובה כך שחזרה על אותו נתיב לא מגיעה לפונקציה.
 */
const JUNK_PATH =
    /\.(?:php\d*|aspx?|jsp|cgi)$|^\/(?:wp-[^/]*|wordpress|phpmyadmin|cgi-bin|\.env[^/]*|\.git|\.aws|\.ssh)(?:\/|$)/i;

// עוגיית הסשן של Auth.js (גם בגרסה המאובטחת __Secure-, וגם כשהיא מפוצלת ל-.0/.1)
const SESSION_COOKIE = /(?:^|;\s*)[^=;\s]*session-token[^=;]*=/;

/**
 * מבקר בלי עוגיית סשן הוא אנונימי בהכרח, ו-Auth.js היה מחזיר לו null בכל מקרה — אבל רק אחרי
 * שבנה את כל ההגדרות מחדש (וזה קורה בכל בקשה, גם של בוטים). בלי עוגייה — null מיד.
 */
const skipAuthWhenAnonymous: Handle = async ({ event, resolve }) => {
    if (!SESSION_COOKIE.test(event.request.headers.get('cookie') ?? '')) {
        (event.locals as unknown as Record<string, unknown>).auth = async () => null;
    }
    return resolve(event);
};

export const handle: Handle = async ({ event, resolve }) => {
    if (event.request.method === 'GET' && JUNK_PATH.test(event.url.pathname)) {
        return new Response('Not found', {
            status: 404,
            headers: {
                'content-type': 'text/plain; charset=utf-8',
                'cache-control': 'public, s-maxage=86400',
            },
        });
    }

    if (PUBLIC_IMAGE_PATH.test(event.url.pathname)) {
        (event.locals as unknown as Record<string, unknown>).auth = async () => null;
        return withSecurityHeaders(await resolve(event));
    }

    try {
        return withSecurityHeaders(await sequence(readYourWrites, authHandle, skipAuthWhenAnonymous, memoizeAuth, viewAs, ssoAutoAdopt, adminGate, coordinatorGate, checkBanned, setStrApiCookie)({ event, resolve }));
    } catch (err) {
        console.warn('[hooks] auth handle threw - continuing anonymously:', err);
        // fallback: מגדיר auth בטוח כדי שקוד downstream לא יזרוק TypeError
        if (!event.locals.auth) {
            (event.locals as unknown as Record<string, unknown>).auth = async () => null;
        }
        return withSecurityHeaders(await resolve(event));
    }
};
