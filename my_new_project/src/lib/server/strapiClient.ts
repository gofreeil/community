// ============================================================
// Strapi 5 HTTP Client
// כל הבקשות לבאקאנד עוברות דרך כאן
// ============================================================
import { fitForStrapi, summarizeBody } from './strapiLimits';

const STRAPI_URL   = process.env.STRAPI_URL   ?? 'http://localhost:1337';
// STRAPI_TOKEN - Strapi API Token עם הרשאות Full Access.
// משמש כ-fallback כשאין user JWT (למשל: מיזוג חשבונות OAuth+credentials).
// ניצור אותו ב: Strapi Admin → Settings → API Tokens → Create new token
const STRAPI_TOKEN = process.env.STRAPI_TOKEN ?? '';

const RETRY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 800;
// timeout לכל ניסיון fetch יחיד. בלי זה, כש-Strapi תקוע, הבקשה יכולה להיתלות
// עשרות שניות (× RETRY_ATTEMPTS) ולחסום את ה-load של הדף → הדף "לא נפתח".
const FETCH_TIMEOUT_MS = 6000;

/** שגיאה ייחודית ל-content type לא רשום (404/400 מ-Strapi) */
export class StrapiContentTypeError extends Error {
    constructor(path: string, status: number) {
        super(`[Strapi] Content type not registered: ${path} (${status})`);
        this.name = 'StrapiContentTypeError';
    }
}

/**
 * שגיאת auth מובחנת (login/register): נושאת את הסטטוס ואת הודעת Strapi המקורית
 * כדי שדפי login/register יבחינו בין "סיסמה שגויה", "אימייל לא מאומת",
 * "יותר מדי ניסיונות" ותקלת שרת — במקום הודעה גנרית אחת.
 * status=0 פירושו כשל רשת/timeout (Strapi לא נגיש).
 */
export class StrapiAuthError extends Error {
    status: number;
    strapiMessage: string;
    constructor(op: string, status: number, bodyText: string) {
        let msg = '';
        try { msg = JSON.parse(bodyText)?.error?.message ?? ''; } catch { msg = bodyText.slice(0, 200); }
        super(`[Strapi] ${op} → ${status}: ${msg || bodyText.slice(0, 200)}`);
        this.name = 'StrapiAuthError';
        this.status = status;
        this.strapiMessage = msg;
    }
    get isUnconfirmed()  { return /not confirmed/i.test(this.strapiMessage); }
    get isBadCredentials() { return /invalid identifier or password/i.test(this.strapiMessage); }
    get isRateLimited()  { return this.status === 429; }
    get isTaken()        { return /already taken/i.test(this.strapiMessage); }
    /** תקלה תשתיתית (רשת/5xx) — לא אשמת המשתמש */
    get isServerIssue()  { return this.status === 0 || this.status >= 500; }
}

function getHeaders(jwt?: string): HeadersInit {
    // עדיפות: user JWT → STRAPI_TOKEN (admin fallback) → ללא auth
    const token = jwt || STRAPI_TOKEN || undefined;
    return {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
}

function isRetryable(status: number): boolean {
    return status === 503 || status === 502 || status === 504 || status === 429;
}

function isContentTypeError(status: number, text: string): boolean {
    return status === 404 && (
        text.includes('Route not found') ||
        text.includes('Not Found') ||
        text.includes('url not found')
    );
}

async function delay(ms: number) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export async function strapiGet<T = unknown>(
    path: string,
    params?: Record<string, string>,
    jwt?: string
): Promise<T> {
    const url = new URL(STRAPI_URL + path);
    if (params) {
        Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    }

    let lastError: Error | undefined;
    for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
        try {
            const res = await fetch(url.toString(), {
                headers: getHeaders(jwt),
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
            if (res.ok) return res.json() as Promise<T>;

            const text = await res.text();

            // content type לא רשום - אין טעם לנסות שוב
            if (isContentTypeError(res.status, text)) {
                throw new StrapiContentTypeError(path, res.status);
            }
            // שגיאת HTTP שאינה זמנית - אין טעם לנסות שוב
            if (!isRetryable(res.status)) {
                throw new Error(`[Strapi] GET ${path} → ${res.status}: ${text}`);
            }
            // שגיאה זמנית (5xx/429) - נמשיך לנסות
            lastError = new Error(`[Strapi] GET ${path} → ${res.status}: ${text}`);
        } catch (e) {
            // StrapiContentTypeError + שגיאות HTTP קבועות - זורקים מיד בלי retry
            if (e instanceof StrapiContentTypeError) throw e;
            const err = e instanceof Error ? e : new Error(String(e));
            const isHttp = err.message.startsWith('[Strapi] GET') && !err.message.includes('fetch failed');
            if (isHttp) throw err;
            // שגיאת רשת (fetch failed) - נסה שוב
            lastError = err;
        }

        if (attempt < RETRY_ATTEMPTS) {
            console.warn(`[Strapi] GET ${path} - retry ${attempt}/${RETRY_ATTEMPTS - 1}`);
            await delay(RETRY_DELAY_MS * attempt);
        }
    }
    throw lastError!;
}

// גודל עמוד לשליפות "הכל" — תואם ל-maxLimit של השרת (config/api.ts),
// כלומר מספר הבקשות המינימלי האפשרי.
const ALL_PAGE_SIZE = 1000;
// גבול-בטיחות נגד לולאה אינסופית אם השרת מתעלם מ-start (5M רשומות).
const ALL_MAX_PAGES = 5000;

/**
 * שולף את *כל* התוצאות מ-Strapi ללא שום תקרה, ע"י מעבר עמוד-אחר-עמוד.
 *
 * למה: Strapi חוסם כל שאילתה בודדת ב-maxLimit (config/api.ts = 1000). בקשה עם
 * limit גדול יותר לא נכשלת — היא **נחתכת בשקט**, וכל מה שמעבר נעלם בלי שגיאה.
 * כאן מדפדפים עם start/limit עד שנגמרות התוצאות, כך שהאוסף המשותף יכול לגדול
 * ללא הגבלה בלי שפריטים ישנים ייעלמו מהמפה או מהמונים.
 */
export async function strapiGetAll<T = unknown>(
    path: string,
    params: Record<string, string> = {},
    jwt?: string,
): Promise<T[]> {
    const out: T[] = [];
    for (let page = 0; page < ALL_MAX_PAGES; page++) {
        const res = await strapiGet<{ data: T[] }>(path, {
            ...params,
            'pagination[start]': String(page * ALL_PAGE_SIZE),
            'pagination[limit]': String(ALL_PAGE_SIZE),
        }, jwt);
        const batch = res.data ?? [];
        out.push(...batch);
        // עמוד חלקי = הגענו לסוף
        if (batch.length < ALL_PAGE_SIZE) return out;
    }
    console.warn(`[Strapi] strapiGetAll ${path} hit the ${ALL_MAX_PAGES}-page safety bound`);
    return out;
}

// ---- כתיבות (POST/PUT) ----
// נקודת המעבר היחידה של כל כתיבת JSON לבאקאנד, ולכן כאן יושבות שלוש ההגנות
// ש"טפסים סלחניים" דורשים (ראו strapiLimits.ts):
//  1. ערך string ארוך מ-255 מותאם לעמודה לפני השליחה (במקום 500 גנרי של Strapi
//     שמפיל את כל הרשומה בגלל שדה אחד), וההתאמה נרשמת ביומן;
//  2. כשכתיבה נכשלת - ביומן נרשם סיכום מה נשלח (אורכי שדות, בלי תוכן אישי);
//  3. retry: true - ניסיון חוזר אחד אחרי 1.5 שניות על 5xx. רק קוראים של טפסים
//     פונים לזה: כתיבות רקע (סטטיסטיקה, סנכרון) לא יתעכבו בזמן תקלה.
export interface StrapiWriteOpts {
    /** ניסיון חוזר אחד על 5xx (POST: לא על 504, שייתכן שכבר נשמר) */
    retry?: boolean;
}

const WRITE_RETRY_DELAY_MS = 1500;

function isRetryableWrite(method: string, status: number): boolean {
    if (method === 'PUT') return status >= 500 && status <= 599;
    // POST: 504 = הבקשה אולי כבר נשמרה - לא מנסים שוב כדי לא ליצור כפילות
    return status === 500 || status === 502 || status === 503;
}

async function writeJson(
    method: 'POST' | 'PUT',
    path: string,
    body: unknown,
    jwt: string | undefined,
    opts: StrapiWriteOpts | undefined,
): Promise<Response> {
    const { body: fitted, changed } = fitForStrapi(path, body);
    if (changed.length) {
        console.warn(`[Strapi] ${method} ${path} - ערכים ארוכים הותאמו לעמודה: ${changed.join(', ')}`);
    }
    const payload = JSON.stringify(fitted);
    const send = () => fetch(STRAPI_URL + path, {
        method,
        headers: getHeaders(jwt),
        body:    payload,
        signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const sent = () => `${summarizeBody(fitted)} bytes=${payload.length}`;

    let res: Response;
    try {
        res = await send();
        if (!res.ok && opts?.retry && isRetryableWrite(method, res.status)) {
            console.warn(`[Strapi] ${method} ${path} → ${res.status}, ניסיון חוזר אחד בעוד ${WRITE_RETRY_DELAY_MS}ms`);
            await res.body?.cancel().catch(() => {});
            await delay(WRITE_RETRY_DELAY_MS);
            res = await send();
        }
    } catch (e) {
        // רשת/timeout: בלי הסיכום אי אפשר לדעת מה נשלח ולמה נכשל
        console.error(`[Strapi] ${method} ${path} - הבקשה לא הושלמה (${e instanceof Error ? e.message : e}) | נשלח: ${sent()}`);
        throw e;
    }
    // 404 = אוסף/רשומה שלא קיימים, לא תוכן הבקשה - לא מרעישים את היומן
    if (!res.ok && res.status !== 404) {
        console.error(`[Strapi] ${method} ${path} → ${res.status} | נשלח (אורכי שדות): ${sent()}`);
    }
    return res;
}

export async function strapiPost<T = unknown>(path: string, body: unknown, jwt?: string, opts?: StrapiWriteOpts): Promise<T> {
    const res = await writeJson('POST', path, body, jwt, opts);
    if (!res.ok) {
        const text = await res.text();
        if (isContentTypeError(res.status, text)) throw new StrapiContentTypeError(path, res.status);
        throw new Error(`[Strapi] POST ${path} → ${res.status}: ${text}`);
    }
    return res.json() as Promise<T>;
}

export async function strapiDelete(path: string, jwt?: string): Promise<void> {
    const res = await fetch(STRAPI_URL + path, {
        method:  'DELETE',
        headers: getHeaders(jwt),
        signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(`[Strapi] DELETE ${path} → ${res.status}: ${text}`);
    }
}

export async function strapiPut<T = unknown>(path: string, body: unknown, jwt?: string, opts?: StrapiWriteOpts): Promise<T> {
    const res = await writeJson('PUT', path, body, jwt, opts);
    if (!res.ok) {
        const text = await res.text();
        if (isContentTypeError(res.status, text)) throw new StrapiContentTypeError(path, res.status);
        throw new Error(`[Strapi] PUT ${path} → ${res.status}: ${text}`);
    }
    return res.json() as Promise<T>;
}

// ============================================================
// ---- Auth (users-permissions plugin - ללא token) ----
// ============================================================

export interface StrapiUser {
    id: number;
    username: string;
    email: string;
}

export interface StrapiAuthResponse {
    jwt: string;
    user: StrapiUser;
}

/**
 * שליחת מייל לאיפוס סיסמה.
 * עם origin - ה-Strapi מקבל resetUrl והמייל (בעיצוב החדש, עם הסבר למי שנרשם דרך
 * Google/Facebook) מחזיר את המשתמש לאתר הזה. שרת ישן שדוחה שדה לא מוכר ב-400 -
 * מנסים שוב בלי resetUrl (התנהגות Strapi המקורית).
 */
export async function forgotPassword(email: string, origin?: string): Promise<void> {
    const send = (body: Record<string, string>) =>
        fetch(STRAPI_URL + '/api/auth/forgot-password', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify(body),
            signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
    let res: Response;
    try {
        res = await send(origin ? { email, resetUrl: `${origin}/reset-password` } : { email });
        if (origin && res.status === 400) res = await send({ email });
    } catch (e) {
        throw new StrapiAuthError('FORGOT_PASSWORD', 0, e instanceof Error ? e.message : String(e));
    }
    if (!res.ok) {
        throw new StrapiAuthError('FORGOT_PASSWORD', res.status, await res.text());
    }
}

/**
 * איפוס סיסמה עם קוד מהמייל.
 * מחזיר את תשובת Strapi המלאה (jwt+user) כדי שהמשתמש יחובר אוטומטית
 * מיד אחרי האיפוס — בלי לוגין ידני נוסף.
 */
export async function resetPassword(code: string, password: string, passwordConfirmation: string): Promise<StrapiAuthResponse> {
    let res: Response;
    try {
        res = await fetch(STRAPI_URL + '/api/auth/reset-password', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ code, password, passwordConfirmation }),
            signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
    } catch (e) {
        throw new StrapiAuthError('RESET_PASSWORD', 0, e instanceof Error ? e.message : String(e));
    }
    if (!res.ok) {
        throw new StrapiAuthError('RESET_PASSWORD', res.status, await res.text());
    }
    return res.json() as Promise<StrapiAuthResponse>;
}

/** שליחת מייל אישור מחדש */
export async function resendConfirmation(email: string): Promise<void> {
    let res: Response;
    try {
        res = await fetch(STRAPI_URL + '/api/auth/send-email-confirmation', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ email }),
            signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
    } catch (e) {
        throw new StrapiAuthError('RESEND_CONFIRMATION', 0, e instanceof Error ? e.message : String(e));
    }
    if (!res.ok) {
        throw new StrapiAuthError('RESEND_CONFIRMATION', res.status, await res.text());
    }
}

/**
 * אימות JWT מול ה-Strapi המשותף והחזרת המשתמש (GET /api/users/me).
 * משמש את כניסת ה-SSO ("יוצאים לחירות"): העוגייה המשותפת gofreeil-auth מכילה
 * JWT שנשתל ע"י אתר אחר תחת gofreeil.com — מאמתים אותו וקובעים מי המשתמש.
 * מחזיר null אם ה-JWT חסר/פג/לא תקין.
 */
export async function getStrapiMe(jwt: string): Promise<StrapiUser | null> {
    if (!jwt) return null;
    try {
        const res = await fetch(STRAPI_URL + '/api/users/me', {
            headers: { Authorization: `Bearer ${jwt}` },
            signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        return (await res.json()) as StrapiUser;
    } catch {
        return null;
    }
}

/**
 * כמו getStrapiMe אך מבחין בין דחייה ודאית לתקלה זמנית:
 * definitive=true  → Strapi ענה (טוקן פסול ב-401/403, או משתמש תקף).
 * definitive=false → תקלת רשת/5xx — אסור להסיק שהטוקן מת.
 * משמש את sso-adopt כדי למחוק עוגיית SSO מתה בלי למחוק עוגייה חיה בזמן תקלה.
 */
export async function getStrapiMeVerdict(jwt: string): Promise<{ user: StrapiUser | null; definitive: boolean }> {
    if (!jwt) return { user: null, definitive: true };
    try {
        const res = await fetch(STRAPI_URL + '/api/users/me', {
            headers: { Authorization: `Bearer ${jwt}` },
            signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (res.ok) return { user: (await res.json()) as StrapiUser, definitive: true };
        return { user: null, definitive: res.status === 401 || res.status === 403 };
    } catch {
        return { user: null, definitive: false };
    }
}

/**
 * קוד כניסה חד-פעמי לאתר חיצוני (חירות TV) עבור בעל ה-JWT. הבאקאנד בודק שכתובת
 * החזרה מורשית לאותו אתר ומחזיר אותה - רק אליה מפנים.
 */
export async function requestExternalSsoCode(
    jwt: string,
    client: string,
    redirectUri: string,
): Promise<{ ok: true; code: string; redirectUri: string } | { ok: false; status: number }> {
    try {
        const res = await fetch(STRAPI_URL + '/api/external-sso/code', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
            body:    JSON.stringify({ client, redirectUri }),
            signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) return { ok: false, status: res.status };
        const data = (await res.json()) as { code?: string; redirectUri?: string };
        if (!data.code || !data.redirectUri) return { ok: false, status: 502 };
        return { ok: true, code: data.code, redirectUri: data.redirectUri };
    } catch {
        return { ok: false, status: 0 };
    }
}

/**
 * מנפיק JWT למשתמש קיים דרך נתיב הבאקאנד המותאם (POST /api/sso/issue-jwt),
 * שמאומת ב-STRAPI_TOKEN (Full Access). זו הדרך היחידה שעובדת ל-SSO של משתמש
 * שאין לו סיסמה ידועה (OAuth/מיזוג): איפוס-סיסמה דרך REST לא מייצר סיסמה שמישה
 * לכניסה ב-Strapi 5. מחזיר null אם המשתמש לא קיים / הנתיב עוד לא פרוס / כשל.
 */
export async function issueSsoJwtViaBackend(email: string): Promise<string | null> {
    try {
        const res = await fetch(STRAPI_URL + '/api/sso/issue-jwt', {
            method:  'POST',
            headers: getHeaders(), // STRAPI_TOKEN (Full Access)
            body:    JSON.stringify({ email }),
            signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { jwt?: string };
        return data?.jwt ?? null;
    } catch {
        return null;
    }
}

// ============================================================
// כניסה בקוד SMS (OTP) — נקודות הקצה /api/sso/phone/* בבאקאנד המשותף
// (מאומתות ב-STRAPI_TOKEN). הבאקאנד שולח את ה-SMS (הספקים מוגדרים שם),
// שומר את הקוד, מזהה/יוצר את המשתמש לפי הנייד ומנפיק JWT — כמו issue-jwt.
// ============================================================
export type PhoneOtpError =
    | 'unavailable' | 'invalid_phone' | 'too_soon' | 'too_many' | 'sms_failed'
    | 'no_code' | 'expired' | 'wrong_code' | 'blocked' | 'server';

let phoneOtpStatusCache: { at: number; enabled: boolean } | null = null;
const PHONE_OTP_STATUS_TTL = 5 * 60_000;

/** האם כניסה בקוד SMS זמינה (ספק SMS מוגדר בבאקאנד). מטמון 5 דק'; כשל = לא זמין */
export async function phoneOtpEnabled(): Promise<boolean> {
    if (phoneOtpStatusCache && Date.now() - phoneOtpStatusCache.at < PHONE_OTP_STATUS_TTL) {
        return phoneOtpStatusCache.enabled;
    }
    let enabled = false;
    try {
        const res = await fetch(STRAPI_URL + '/api/sso/phone/status', {
            headers: getHeaders(),
            signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (res.ok) enabled = !!((await res.json()) as { enabled?: boolean })?.enabled;
    } catch { /* לא זמין */ }
    phoneOtpStatusCache = { at: Date.now(), enabled };
    return enabled;
}

async function phoneOtpCall<T extends { ok: boolean }>(path: string, body: Record<string, string>): Promise<T | { ok: false; error: PhoneOtpError }> {
    try {
        const res = await fetch(STRAPI_URL + path, {
            method:  'POST',
            headers: getHeaders(),
            body:    JSON.stringify(body),
            signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        const data = (await res.json().catch(() => null)) as (T | { ok: false; error: PhoneOtpError }) | null;
        if (data && typeof data.ok === 'boolean') return data;
        return { ok: false, error: res.status === 403 || res.status === 404 ? 'unavailable' : 'server' };
    } catch {
        return { ok: false, error: 'server' };
    }
}

/** שליחת קוד לנייד */
export function requestPhoneOtp(phone: string) {
    return phoneOtpCall<{ ok: true; masked: string }>('/api/sso/phone/request', { phone });
}

/** אימות הקוד → JWT חי (והאם נוצר משתמש חדש) */
export function verifyPhoneOtp(phone: string, code: string) {
    return phoneOtpCall<{ ok: true; jwt: string; created: boolean }>('/api/sso/phone/verify', { phone, code });
}

/** לוגין עם אימייל + סיסמה. זורק StrapiAuthError מובחן (סיסמה/לא-מאומת/rate-limit/שרת) */
export async function strapiLogin(identifier: string, password: string): Promise<StrapiAuthResponse> {
    let res: Response;
    try {
        res = await fetch(STRAPI_URL + '/api/auth/local', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ identifier, password }),
            signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
    } catch (e) {
        throw new StrapiAuthError('LOGIN', 0, e instanceof Error ? e.message : String(e));
    }
    if (!res.ok) {
        throw new StrapiAuthError('LOGIN', res.status, await res.text());
    }
    return res.json() as Promise<StrapiAuthResponse>;
}

// ============================================================
// ---- Users-Permissions User API ----
// ============================================================

/**
 * GET /api/users (users-permissions) - returns array directly (no {data} wrapper)
 * Uses STRAPI_TOKEN for admin access by default
 */
/**
 * כמו findStrapiUpUsers, אך ללא תקרה — מדפדף עמוד-אחר-עמוד עד סוף התוצאות.
 * חשוב לשליפות "כל המשתמשים": ברגע שיעברו 1000 משתמשים, בקשה יחידה הייתה
 * נחתכת בשקט והמונים/רשימות היו מציגים חלק בלבד.
 */
export async function findStrapiUpUsersAll(
    params: Record<string, string> = {},
    jwt?: string,
): Promise<unknown[]> {
    // users-permissions (/api/users) מכבד רק start/limit ברמה העליונה ומתעלם מ-pagination[...] -
    // אז עם pagination[...] כל "עמוד" החזיר את *כל* המשתמשים. כל עוד היו פחות מ-1000 זה עבר
    // בשקט (מנה אחת "חלקית"); ברגע שעברנו 1000 (ייבוא 22.9.2026) הלולאה רצה 5,000 עמודים של
    // 1.3MB בכל טעינת רשימה והפילה את השרת (עומס 2.9, דף הבית 19 שניות).
    const out: unknown[] = [];
    const seen = new Set<unknown>();
    for (let page = 0; page < ALL_MAX_PAGES; page++) {
        const batch = await findStrapiUpUsers({
            ...params,
            start: String(page * ALL_PAGE_SIZE),
            limit: String(ALL_PAGE_SIZE),
        }, jwt);
        // הגנה כפולה: מנה גדולה מהמבוקש = השרת התעלם מהעימוד והחזיר הכל; מנה שחוזרת על
        // רשומות שכבר ראינו = start לא כובד. בשני המקרים עוצרים אחרי מנה אחת.
        const ids = batch.map((u) => (u as { id?: unknown })?.id);
        const repeated = ids.some((id) => id != null && seen.has(id));
        for (const u of batch) {
            const id = (u as { id?: unknown })?.id;
            if (id != null && seen.has(id)) continue;
            if (id != null) seen.add(id);
            out.push(u);
        }
        if (batch.length < ALL_PAGE_SIZE || batch.length > ALL_PAGE_SIZE || repeated) return out;
    }
    console.warn(`[Strapi] findStrapiUpUsersAll hit the ${ALL_MAX_PAGES}-page safety bound`);
    return out;
}

/**
 * /api/users מכבד רק start/limit שטוחים ומתעלם מ-pagination[...] — ואז מחזיר את *כל*
 * המשתמשים (userSchemaHasField עם pagination[limit]=1 הוריד את כל 1,888 בכל קריאה).
 * מתרגמים כאן פעם אחת, כך שכל קורא מקבל את העימוד שביקש. start/limit מפורשים גוברים.
 */
export function upUsersQuery(params: Record<string, string>): Record<string, string> {
    const pick = (k: string) => params[`pagination[${k}]`];
    const out = Object.fromEntries(Object.entries(params).filter(([k]) => !k.startsWith('pagination[')));
    const pageSize = pick('pageSize');
    const limit = out.limit ?? pick('limit') ?? pageSize;
    const page = Number(pick('page'));
    const start = out.start ?? pick('start')
        ?? (pageSize && Number.isFinite(page) && page > 1 ? String((page - 1) * Number(pageSize)) : undefined);
    if (limit !== undefined) out.limit = limit;
    if (start !== undefined) out.start = start;
    return out;
}

export async function findStrapiUpUsers(params: Record<string, string>, jwt?: string): Promise<unknown[]> {
    const url = new URL(STRAPI_URL + '/api/users');
    Object.entries(upUsersQuery(params)).forEach(([k, v]) => url.searchParams.set(k, v));
    const res = await fetch(url.toString(), {
        headers: getHeaders(jwt),
        signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
        // 401/403 → [] (התנהגות מקורית): עשרות קוראים (getUserByEmail/AnyId/
        // getAllUsers כ-fallback) מסתמכים על "ריק"=לא-נמצא ואינם עטופים ב-try/catch;
        // זריקה כאן הייתה מפילה אותם ב-500 על תקלת הרשאה רגעית. את התקיעה הדביקה
        // (15 שניות) פותר getUserById שכבר לא שומר undefined ב-cache.
        if (res.status === 401 || res.status === 403) return [];
        const text = await res.text();
        throw new Error(`[Strapi] GET /api/users → ${res.status}: ${text}`);
    }
    const data = await res.json();
    return Array.isArray(data) ? data : (data.data ?? []);
}

/**
 * PUT /api/users/:id (users-permissions)
 * Uses STRAPI_TOKEN by default; pass user jwt to use user's own permissions
 */
export async function updateStrapiUpUser(id: number, data: Record<string, unknown>, jwt?: string, opts?: StrapiWriteOpts): Promise<unknown> {
    const res = await writeJson('PUT', `/api/users/${id}`, data, jwt, opts);
    if (!res.ok) {
        const text = await res.text();
        throw new Error(`[Strapi] PUT /api/users/${id} → ${res.status}: ${text}`);
    }
    return res.json();
}

/**
 * הרשמה עם שם משתמש, אימייל + סיסמה. זורק StrapiAuthError מובחן.
 * כש-email confirmation מופעל בבאקאנד — התשובה חוזרת בלי jwt (המשתמש יאשר במייל);
 * כשהוא כבוי — jwt חוזר מיד וניתן לחבר את המשתמש אוטומטית.
 */
export async function strapiRegister(username: string, email: string, password: string): Promise<Partial<StrapiAuthResponse>> {
    let res: Response;
    try {
        res = await fetch(STRAPI_URL + '/api/auth/local/register', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ username, email, password }),
            signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
    } catch (e) {
        throw new StrapiAuthError('REGISTER', 0, e instanceof Error ? e.message : String(e));
    }
    if (!res.ok) {
        throw new StrapiAuthError('REGISTER', res.status, await res.text());
    }
    return res.json() as Promise<Partial<StrapiAuthResponse>>;
}
