import { redirect, fail } from '@sveltejs/kit';
import { registerWithCredentials, getUserByEmail } from '$lib/server/db';
import { strapiRegister, resendConfirmation, StrapiAuthError } from '$lib/server/strapiClient';
import { notifyAdminsNewUser } from '$lib/server/userNotifications';
import { setHandoffCookies } from '$lib/server/authHandoff';
import { fitText } from '$lib/fieldLimits';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
    const session = await event.locals.auth();
    if (session?.user) throw redirect(302, '/profile');
    return {};
};

// ---- מגבלות users-permissions בבאקאנד (סכמת user + ולידציית ההרשמה של Strapi) ----
const USERNAME_MIN = 3;          // username: minLength 3
const PASSWORD_MIN = 6;          // password: minLength 6
const PASSWORD_MAX_BYTES = 72;   // Strapi: "Password must be less than 73 bytes" (bcrypt) - בעברית 2 בתים לתו

/** אימייל מתוך טקסט שהודבק ("שם <a@b.com>", "mailto:a@b.com", רווחים בקצוות) */
function cleanEmail(raw: string): string {
    const m = raw.match(/[^\s<>"',;:()[\]]+@[^\s<>"',;:()[\]]+\.[^\s<>"',;:()[\]]+/);
    return (m?.[0] ?? raw).trim().toLowerCase();
}

/**
 * כשל הרשמה חוזר לטופס עם: הודעה ברורה, השדה שצריך לתקן, ומה שהוקלד (ללא סיסמה).
 * נרשם ביומן עם סיבה ואורכי שדות בלבד - בלי תוכן אישי.
 */
function registerFail(
    status: number,
    reason: string,
    error: string,
    keep: { username: string; email: string },
    extra: Record<string, unknown> = {},
) {
    console.warn(`[register] ${reason} | usernameLen=${keep.username.length} emailLen=${keep.email.length}`);
    return fail(status, { error, ...keep, ...extra });
}

export const actions: Actions = {
    // חייב שם (לא default): SvelteKit אוסר default לצד action בשם (resendConfirmation)
    register: async ({ request, cookies }) => {
        const formData        = await request.formData();
        const rawUsername     = (formData.get('username')       as string) ?? '';
        const rawEmail        = (formData.get('email')          as string) ?? '';
        const password        = (formData.get('password')       as string) ?? '';
        const confirmPassword = (formData.get('confirmPassword') as string) ?? '';

        // התאמה במקום חסימה: רווחים כפולים מצטמצמים, וערך ארוך מעמודת המאגר נחתך
        const username = fitText(rawUsername.replace(/\s+/g, ' '));
        const email    = fitText(cleanEmail(rawEmail));
        const keep     = { username, email };

        // כל שדה חסר/לא תקין מקבל הודעה משלו ושדה לפוקוס - לא "יש למלא את כל השדות"
        if (!username) return registerFail(400, 'missing_username', 'חסר שם משתמש - איך נקרא לך?', keep, { field: 'username' });
        if (username.length < USERNAME_MIN) {
            return registerFail(400, 'short_username', `שם המשתמש קצר מדי - נדרשים לפחות ${USERNAME_MIN} תווים.`, keep, { field: 'username' });
        }
        if (!email) return registerFail(400, 'missing_email', 'חסרה כתובת אימייל.', keep, { field: 'email' });
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
            return registerFail(400, 'bad_email', 'כתובת האימייל לא נראית תקינה - כך נראית כתובת תקינה: name@example.com', keep, { field: 'email' });
        }
        if (!password) return registerFail(400, 'missing_password', 'חסרה סיסמה.', keep, { field: 'password' });
        if (password.length < PASSWORD_MIN) {
            return registerFail(400, 'short_password', 'הסיסמה חייבת להכיל לפחות 6 תווים', keep, { field: 'password' });
        }
        if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) {
            return registerFail(400, 'long_password', 'הסיסמה ארוכה מדי - קצרו אותה (עד 72 תווים באנגלית, בערך 36 בעברית).', keep, { field: 'password' });
        }
        if (password !== confirmPassword) {
            return registerFail(400, 'password_mismatch', 'הסיסמאות אינן תואמות', keep, { field: 'confirmPassword' });
        }

        // 1. יצירת משתמש ב-Strapi users-permissions
        // כשה-email confirmation מופעל - Strapi שולח מייל אישור ולא מחזיר JWT;
        // כשהוא כבוי - JWT חוזר מיד ומחברים את המשתמש אוטומטית (בלי לוגין ידני).
        let jwt: string | undefined;
        try {
            const res = await strapiRegister(username, email, password);
            jwt = res.jwt;
        } catch (e) {
            if (e instanceof StrapiAuthError) {
                if (e.isTaken) {
                    // Strapi משתמש באותה הודעה לאימייל תפוס ולשם משתמש תפוס. אומרים למשתמש מה באמת:
                    // אימייל רשום -> מפנים להתחברות; אחרת השם תפוס -> מבקשים שם אחר.
                    // בדיקה שנכשלה לא משקרת: ההודעה מציגה את שתי האפשרויות.
                    let taken: 'email' | 'username' | 'unknown' = 'unknown';
                    try { taken = (await getUserByEmail(email)) ? 'email' : 'username'; }
                    catch (lookupErr) { console.warn('[register] taken-lookup failed:', lookupErr); }
                    if (taken === 'username') {
                        return registerFail(409, 'username_taken',
                            `שם המשתמש "${username}" כבר תפוס - בחרו שם אחר (למשל "${username}2").`,
                            keep, { field: 'username', taken });
                    }
                    return registerFail(409, `${taken}_taken`,
                        taken === 'email'
                            ? 'אימייל זה כבר רשום. נסה להתחבר, או לשחזר סיסמה ב"שכחתי סיסמה".'
                            : 'האימייל או שם המשתמש כבר רשומים - התחברו, או בחרו שם משתמש אחר.',
                        keep, { field: taken === 'email' ? 'email' : 'username', taken });
                }
                if (e.isRateLimited) {
                    return registerFail(429, 'rate_limited', 'יותר מדי ניסיונות - המתינו כמה דקות ונסו שוב.', keep);
                }
                if (e.isServerIssue) {
                    console.error('[register] strapi unavailable:', e.message);
                    return registerFail(503, 'server_issue', 'תקלה זמנית בשרת - נסו שוב בעוד רגע. הפרטים שמילאתם נשמרו כאן.', keep);
                }
                // החשבון נוצר אבל Strapi נכשל בשליחת מייל האישור (הוא מחזיר על כך 400, לא 5xx).
                // לא אומרים "ההרשמה נכשלה": החשבון קיים, והמשתמש צריך לבקש מייל מחדש.
                if (/error sending confirmation email/i.test(e.strapiMessage)) {
                    console.error('[register] confirmation email failed - account created without mail:', e.message);
                    void notifyAdminsNewUser({ id: `credentials_${email}`, name: username, email, provider: 'local' });
                    return { success: true, needsConfirm: true, mailFailed: true, email };
                }
                // שגיאת ולידציה אחרת מ-Strapi: ממפים להודעה על השדה, ולא "בדוק שהכול תקין"
                console.warn('[register] strapi validation:', e.strapiMessage);
                if (/password/i.test(e.strapiMessage)) {
                    return registerFail(400, 'strapi_password', 'הסיסמה לא התקבלה - נסו סיסמה אחרת (6 תווים לפחות, עד 72).', keep, { field: 'password' });
                }
                if (/email/i.test(e.strapiMessage)) {
                    return registerFail(400, 'strapi_email', 'כתובת האימייל לא התקבלה - בדקו שהיא תקינה, לדוגמה name@example.com', keep, { field: 'email' });
                }
                if (/username/i.test(e.strapiMessage)) {
                    return registerFail(400, 'strapi_username', 'שם המשתמש לא התקבל - נסו שם אחר (3 תווים לפחות).', keep, { field: 'username' });
                }
                return registerFail(400, `strapi_other: ${e.strapiMessage.slice(0, 80)}`,
                    'ההרשמה לא הושלמה. בדקו את הפרטים ונסו שוב - אם זה חוזר, כתבו לנו בוואטסאפ מכפתור העזרה בעמוד הכניסה.', keep);
            }
            console.error('[register] unexpected error:', e);
            return registerFail(500, 'unexpected', 'שגיאה בהרשמה. נסו שוב - הפרטים שמילאתם נשמרו.', keep);
        }

        // 2. קישור external_id (ייתכן שיכשל אם Strapi לא מחזיר JWT לפני אישור מייל - זה בסדר)
        try {
            await registerWithCredentials(username, email, password);
        } catch (e) {
            // לא קריטי - external_id יוגדר בכניסה הראשונה. נרשם כדי שאפשר יהיה לבדוק.
            console.warn('[register] external_id link failed (will be set on first login):', e instanceof Error ? e.message : e);
        }

        // 2ב. התראה למנהלים על ההרשמה החדשה (best-effort, לא חוסם את ההרשמה)
        void notifyAdminsNewUser({ id: `credentials_${email}`, name: username, email, provider: 'local' });

        // 3א. יש JWT (אישור מייל כבוי) → שותלים בעוגייה ומחברים אוטומטית:
        // הקליינט יקרא signIn('credentials') שמרים סשן מהעוגייה (handoff)
        if (jwt) {
            setHandoffCookies(cookies, jwt);
            return { success: true, autoLogin: true, email };
        }

        // 3ב. אין JWT (נדרש אישור מייל) → מסך הנחיה עם אפשרות שליחה חוזרת
        return { success: true, needsConfirm: true, email };
    },

    /** שליחה חוזרת של מייל האישור - למי שהמייל לא הגיע אליו */
    resendConfirmation: async ({ request }) => {
        const formData = await request.formData();
        const email = cleanEmail((formData.get('email') as string) ?? '');
        if (!email || !email.includes('@')) {
            return fail(400, { error: 'כתובת אימייל לא תקינה' });
        }
        try {
            await resendConfirmation(email);
            return { needsConfirm: true, resent: true, email };
        } catch (e) {
            console.warn('[register] resendConfirmation failed:', e);
            return fail(503, { needsConfirm: true, resendFailed: true, email });
        }
    },
};
