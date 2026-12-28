import { SvelteKitAuth } from '@auth/sveltekit';
import Google from '@auth/sveltekit/providers/google';
import Facebook from '@auth/sveltekit/providers/facebook';
import Credentials from '@auth/sveltekit/providers/credentials';
import type { Handle } from '@sveltejs/kit';
import { upsertUser, getUserByEmail, getUserById, claimUnconfirmedAccount } from '$lib/server/db';
import { strapiLogin, getStrapiMe } from '$lib/server/strapiClient';
import { getOrCreateStrapiJwt } from '$lib/server/strapiJwt';
import { realName } from '$lib/generatedName';
import { notifyAdminsNewUser } from '$lib/server/userNotifications';

/** קריאת ערך עוגייה מתוך כותרת Cookie גולמית (authorize מקבל Request, לא event.cookies) */
function readCookie(cookieHeader: string | null | undefined, name: string): string | null {
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        if (part.slice(0, idx).trim() === name) {
            return decodeURIComponent(part.slice(idx + 1).trim());
        }
    }
    return null;
}

const AUTH_SECRET         = process.env.AUTH_SECRET         ?? '';
const AUTH_GOOGLE_ID      = process.env.AUTH_GOOGLE_ID      ?? '';
const AUTH_GOOGLE_SECRET  = process.env.AUTH_GOOGLE_SECRET  ?? '';
const AUTH_FACEBOOK_ID    = process.env.AUTH_FACEBOOK_ID    ?? '';
const AUTH_FACEBOOK_SECRET= process.env.AUTH_FACEBOOK_SECRET?? '';

// ============================================================
// Defensive fallback - אם AUTH_SECRET חסר (preview deployment ללא env,
// fork מ-contributor, dev מקומי בלי .env), לא לאתחל SvelteKitAuth כלל
// כי assertConfig של @auth/core זורק 500 בכל בקשה ומפיל את ה-SSR.
// במקום זה - handle no-op שמגדיר event.locals.auth כפונקציה ריקה,
// וכך כל הדפים נטענים כמשתמש אנונימי.
// ============================================================
const noOpHandle: Handle = async ({ event, resolve }) => {
    event.locals.auth = async () => null;
    return resolve(event);
};
const noOpAction = async (): Promise<never> => {
    throw new Error('Auth disabled: AUTH_SECRET not configured');
};

// getOrCreateStrapiJwt עבר ל-$lib/server/strapiJwt.ts כדי שגם endpoint ה-SSO
// (/sso) יוכל לייצר טוקן במקום כשחסר — בלי תלות בתזמון של ה-jwt callback.

/** מפענח את שדה exp (שניות אפוק) מ-JWT בלי אימות חתימה; null אם נכשל */
function jwtExpSeconds(jwt: unknown): number | null {
    if (typeof jwt !== 'string') return null;
    try {
        const part = jwt.split('.')[1];
        if (!part) return null;
        const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        const payload = JSON.parse(json);
        return typeof payload?.exp === 'number' ? payload.exp : null;
    } catch {
        return null;
    }
}

export const { handle, signIn, signOut } = !AUTH_SECRET
    ? (() => {
        console.warn('[auth] AUTH_SECRET missing - auth disabled (no-op fallback)');
        return { handle: noOpHandle, signIn: noOpAction, signOut: noOpAction };
    })()
    : SvelteKitAuth({
    secret: AUTH_SECRET,

    session: {
        maxAge:    365 * 24 * 60 * 60, // שנה אחת
        updateAge:  24 * 60 * 60,       // מרענן ב-כל ביקור יומי - מאריך שנה נוספת
    },

    cookies: {
        sessionToken: {
            options: {
                httpOnly: true,
                sameSite: 'lax' as const,
                path: '/',
                secure: true,
                maxAge: 365 * 24 * 60 * 60, // שנה
            },
        },
    },

    providers: [
        Google({
            clientId:     AUTH_GOOGLE_ID,
            clientSecret: AUTH_GOOGLE_SECRET,
            // בכוונה בלי prompt=select_account: כשמחובר בדפדפן חשבון גוגל יחיד,
            // גוגל מחברת אותו אוטומטית בלי דף "עליך לבחור חשבון". כשיש כמה
            // חשבונות גוגל מציגה בורר מעצמה — אין צורך לכפות אותו על כולם.
        }),
        Facebook({
            clientId:     AUTH_FACEBOOK_ID,
            clientSecret: AUTH_FACEBOOK_SECRET,
        }),
        // ============================================================
        // יוצאים לחירות (SSO) - זיהוי מיידי לפי העוגייה המשותפת gofreeil-auth.
        // אתר אחר תחת gofreeil.com כבר שתל JWT של ה-Strapi המשותף; כאן מאמתים
        // אותו ומקימים סשן קהילה בלי הקלדת פרטים - בדיוק כמו "המשך עם גוגל",
        // רק שספק הזהות הוא רשימת המשתמשים המאוחדת של gofreeil.
        // ============================================================
        Credentials({
            id:   'gofreeil-sso',
            name: 'יוצאים לחירות',
            credentials: {},
            async authorize(_credentials, request) {
                const jwt = readCookie(request?.headers?.get('cookie'), 'gofreeil-auth');
                if (!jwt) return null;
                // מאמת את ה-JWT מול ה-Strapi המשותף
                const me = await getStrapiMe(jwt);
                if (!me?.email) return null;
                const emailLc = me.email.trim().toLowerCase();
                // מזהה את כרטיס הקהילה לפי האימייל (אם קיים); אחרת מזהה credentials דטרמיניסטי
                const communityUser = await getUserByEmail(emailLc, jwt).catch(() => null);
                const id = communityUser?.id ?? `credentials_${emailLc}`;
                return {
                    id,
                    name:      communityUser?.name  ?? realName(me.username, emailLc),
                    email:     communityUser?.email ?? emailLc,
                    strapiJwt: jwt,
                } as { id: string; name: string; email: string; strapiJwt: string };
            },
        }),
        Credentials({
            id:   'credentials',
            name: 'Email & Password',
            credentials: {
                email:    { label: 'Email',    type: 'email'    },
                password: { label: 'Password', type: 'password' },
            },
            async authorize(credentials, request) {
                // ============================================================
                // מסלול handoff בעוגייה: כשקוראים ל-signIn('credentials') *בלי*
                // אימייל/סיסמה, מזהים לפי עוגיית strapi_handoff ייעודית שהשרת שתל
                // זה עתה (login action / הרשמה בלי אישור מייל / אישור מייל / איפוס
                // סיסמה). כך הסיסמה נבדקת מול Strapi פעם אחת בלבד.
                //
                // חשוב: קוראים דווקא את strapi_handoff ולא את strapi_jwt. במחשב
                // משותף, אם משתמש א' מחובר ומשתמש ב' מבצע איפוס, ה-hook
                // setStrApiCookie היה משכתב את strapi_jwt בחזרה לטוקן של א' באמצע
                // ה-handoff (invalidateAll רץ לפני applyAction) — וב' היה מתחבר
                // בטעות לחשבון של א'. setStrApiCookie לא נוגע ב-strapi_handoff.
                // ============================================================
                if (!credentials?.email || !credentials?.password) {
                    const jwt = readCookie(request?.headers?.get('cookie'), 'strapi_handoff');
                    if (!jwt) return null;
                    const me = await getStrapiMe(jwt);
                    if (!me?.email) return null;
                    const emailLc = me.email.trim().toLowerCase();
                    const communityUser = await getUserByEmail(emailLc, jwt).catch(() => null);
                    return {
                        id:        communityUser?.id ?? `credentials_${emailLc}`,
                        name:      communityUser?.name  ?? realName(me.username, emailLc),
                        email:     communityUser?.email ?? emailLc,
                        strapiJwt: jwt,
                    } as { id: string; name: string; email: string; strapiJwt: string };
                }
                // נרמול אימייל לאותיות קטנות - מונע מזהי credentials_<EMAIL> ברישיות שונה
                // שגורמים לכפילות משתמשים ולכשל באיתור ("משתמש לא נמצא")
                const emailLc = (credentials.email as string).trim().toLowerCase();
                try {
                    const { jwt } = await strapiLogin(
                        emailLc,
                        credentials.password as string,
                    );
                    const communityUser = await getUserByEmail(emailLc, jwt);
                    const id = communityUser?.id ?? `credentials_${emailLc}`;
                    // מעביר את ה-JWT הלאה דרך ה-user object
                    return {
                        id,
                        name:       communityUser?.name  ?? '',
                        email:      communityUser?.email ?? emailLc,
                        strapiJwt:  jwt,
                    } as { id: string; name: string; email: string; strapiJwt: string };
                } catch {
                    return null;
                }
            },
        }),
    ],

    callbacks: {
        async signIn({ user, account, profile }) {
            console.log('[auth] signIn called - provider:', account?.provider, 'email:', user?.email);
            if (!account || !user) {
                console.warn('[auth] signIn rejected - missing account or user');
                return false;
            }

            // OAuth מתמזג לחשבון קיים *לפי אימייל*, ולכן האימייל חייב להיות מאומת
            // אצל הספק - אחרת מי שפותח חשבון גוגל עם כתובת של אחר (בלי לאמת אותה)
            // היה נכנס לחשבון של הבעלים האמיתי. גוגל מחזירה email_verified; נדחים רק
            // מקרים שהיא מצהירה בהם במפורש false. פייסבוק מחזירה אימייל מאומת בלבד.
            let verifiedEmail = false; // האימייל הוכח כשייך למשתמש (גוגל email_verified === true)
            if (account.provider !== 'credentials' && account.provider !== 'gofreeil-sso') {
                const emailVerified = (profile as { email_verified?: boolean } | undefined)?.email_verified;
                if (account.provider === 'google' && emailVerified === false) {
                    console.warn('[auth] signIn rejected - unverified Google email:', user.email);
                    return '/login?error=OAuthUnverified';
                }
                verifiedEmail = account.provider === 'google' && emailVerified === true;
                // נרמול: אותו אימייל ברישיות שונה לא ייצור משתמש כפול ב-Strapi
                if (user.email) user.email = user.email.trim().toLowerCase();
                // ספק בלי אימייל (פייסבוק שהמשתמש סירב לשתף): אי אפשר לקשר לחשבון
                // משותף ולכן נוצר "משתמש רפאים" בלי רשומה ב-Strapi. חוסמים עם הסבר -
                // אלא אם זה משתמש שכבר רשום (external_id קיים) כדי לא לנעול אותו.
                if (!user.email) {
                    const known = await getUserById(`${account.provider}_${account.providerAccountId}`).catch(() => undefined);
                    if (!known) {
                        console.warn('[auth] signIn rejected - no email from provider:', account.provider);
                        return '/login?error=OAuthNoEmail';
                    }
                }
            }

            // Credentials / SSO - ה-JWT מגיע מה-authorize callback דרך ה-user object
            // (gofreeil-sso = זיהוי לפי העוגייה המשותפת; שניהם כבר מחזיקים JWT תקף)
            if (account.provider === 'credentials' || account.provider === 'gofreeil-sso') {
                const strapiJwt = (user as { strapiJwt?: string }).strapiJwt;
                const stableId  = user.id ?? `credentials_${user.email}`;
                if (strapiJwt) {
                    try {
                        await upsertUser({
                            id: stableId, name: user.name, email: user.email,
                            avatar_url: user.image, provider: 'credentials',
                        }, strapiJwt);
                    } catch (e) { console.warn('[auth] upsert credentials user failed:', e); }
                }
                return true;
            }

            // OAuth providers (Google, Facebook)
            const tempId = `${account.provider}_${account.providerAccountId}`;
            let strapiJwt: string | null = null;
            let stableId = tempId;
            // diag.step2_register === 'ok' ⇔ האימייל לא היה קיים ב-Strapi ונרשם עכשיו
            // לראשונה. זה הסימן היחיד האמין ל"משתמש חדש" במסלול OAuth (isExisting
            // לא מתאים: getUserByEmail מוצא גם את מי שנרשם לפני רגע בשלב הזה).
            const jwtDiag: Record<string, unknown> = {};

            // 0. בעלות מוכחת על האימייל (גוגל): אם יש חשבון סיסמה שלא אושר - מנטרלים
            // את הסיסמה שלו לפני המיזוג (הגנה מהרשמה-מראש על אימייל של אחר)
            if (verifiedEmail && user.email) {
                try {
                    if (await claimUnconfirmedAccount(user.email)) {
                        console.log('[auth] claimed unconfirmed password account for verified owner:', user.email);
                    }
                } catch (e) { console.warn('[auth] claimUnconfirmedAccount failed:', e); }
            }

            try {
                // 1. קודם JWT
                strapiJwt = await getOrCreateStrapiJwt(user.email, tempId, jwtDiag);
                if (strapiJwt) (user as { strapiJwt?: string }).strapiJwt = strapiJwt;
            } catch (e) {
                console.warn('[auth] getOrCreateStrapiJwt failed:', e);
            }

            // 2. מיזוג חשבונות: קבע stableId ישירות לפי credentials_email (לא דורש STRAPI_TOKEN)
            // אם נרשמת קודם עם credentials - הID שלך הוא credentials_<email>
            if (user.email) {
                const credentialsId = `credentials_${user.email.trim().toLowerCase()}`;
                // נסה לאמת דרך Strapi אם אפשר, אחרת פשוט השתמש ב-credentialsId
                try {
                    const existingById = await getUserById(credentialsId, strapiJwt ?? undefined);
                    if (existingById) {
                        stableId = credentialsId;
                        // מסמן משתמש חוזר - כדי שמסך הפתיחה יברך "ברוכים השבים"
                        // ולא "ברוכים המצטרפים" גם כשהגיע דרך דף ההרשמה
                        (user as { isExisting?: boolean }).isExisting = true;
                        console.log('[auth] merged OAuth → credentials user:', credentialsId);
                    } else if (jwtDiag.step2_register !== 'ok') {
                        // רק כשהאימייל *לא* נרשם הרגע בשלב 2. אחרת החיפוש לפי אימייל
                        // מוצא את המשתמש שנוצר לפני רגע, וכל נרשם/ת חדש/ה דרך Google/
                        // Facebook סומן/ה בטעות כ"קיים/ת": קיבל/ה "ברוכים השבים" במקום
                        // ברכת מצטרף, דילג/ה על אשף ההרשמה, וה-external_id נקבע למספר
                        // הפנימי של Strapi במקום ל-google_<id>.
                        const existingByEmail = await getUserByEmail(user.email, strapiJwt ?? undefined).catch(() => null);
                        if (existingByEmail) {
                            stableId = existingByEmail.id;
                            (user as { isExisting?: boolean }).isExisting = true;
                            console.log('[auth] merged OAuth → user by email:', existingByEmail.id);
                        }
                    }
                } catch {
                    // Strapi לא נגיש (403/network) - הנח שמשתמש credentials קיים
                    stableId = credentialsId;
                    console.log('[auth] Strapi unreachable - assuming credentials user:', credentialsId);
                }
            }

            try {
                // 3. upsert עם JWT
                await upsertUser({
                    id:         stableId,
                    name:       user.name,
                    email:      user.email,
                    avatar_url: user.image,
                    provider:   account.provider,
                }, strapiJwt ?? undefined);
            } catch (error) {
                console.error('[auth] OAuth community-user sync failed:', error);
                // ממשיכים - ההתחברות לא תיכשל בגלל community-user
            }

            user.id = stableId;

            // 4. משתמש חדש לגמרי (נרשם עכשיו ב-Strapi) → התראה למנהלים. best-effort.
            if (jwtDiag.step2_register === 'ok') {
                void notifyAdminsNewUser({
                    id: stableId, name: user.name, email: user.email, provider: account.provider,
                });
            }
            return true;
        },

        async jwt({ token, user, account }) {
            // user + account מועברים רק ב-sign-in הראשון
            if (user && account) {
                // user.id כבר הוגדר ל-stableId בעת מיזוג חשבונות (ב-signIn callback)
                // לכן נשתמש בו תמיד - גם עבור OAuth - כדי שה-ID יתאים לרשומה ב-DB
                token.dbUserId = user.id;
                token.provider = account.provider;
                if (user.email) token.email = user.email;
                // משתמש חוזר (זוהה במיזוג ב-signIn) - נשמר לכל חיי הסשן
                if ((user as { isExisting?: boolean }).isExisting) token.isExisting = true;
            }
            // שמור Strapi JWT (רק ב-credentials login)
            if (user && (user as { strapiJwt?: string }).strapiJwt) {
                token.strapiJwt = (user as { strapiJwt?: string }).strapiJwt;
            }
            // ריפוי-עצמי + רענון פג-תוקף: מוודאים ש-strapiJwt קיים *ותקף*. בלעדיו
            // (או כשהוא פג) ה-SSO החוצה-אתרים והעוגייה המשותפת gofreeil-auth נכשלים —
            // כל 13 האתרים קוראים אותה. מפענחים את ה-exp מקומית (בלי קריאת רשת); אם
            // חסר / פג / עומד לפוג תוך 3 ימים — מושכים טוקן חדש (login-seed → register →
            // הנפקה מהבאקאנד). כך הטוקן שבסשן תמיד חי, וה-hook שמפזר את העוגייה המשותפת
            // שותל תמיד טוקן תקף. רץ פעם ביום ב-refresh (updateAge) ואז נעצר.
            {
                const REFRESH_BUFFER_MS = 3 * 24 * 60 * 60 * 1000; // 3 ימים לפני פג-תוקף
                const exp = jwtExpSeconds(token.strapiJwt);
                const needsFresh =
                    !token.strapiJwt || exp === null || exp * 1000 < Date.now() + REFRESH_BUFFER_MS;
                if (needsFresh && token.email && token.dbUserId) {
                    try {
                        const fresh = await getOrCreateStrapiJwt(
                            token.email as string,
                            token.dbUserId as string
                        );
                        if (fresh) token.strapiJwt = fresh;
                    } catch { /* ignore - נשאר עד הרענון הבא */ }
                }
            }
            // שלוף role, neighborhood, banned מהדאטאבייס (בכל refresh של token)
            if (token.dbUserId) {
                try {
                    const dbUser = await getUserById(token.dbUserId as string, token.strapiJwt as string);
                    if (dbUser) {
                        token.role = dbUser.role;
                        token.neighborhood = dbUser.neighborhood;
                        token.banned = dbUser.banned;
                    }
                } catch { /* ignore - fallback to 'user' */ }
            }
            return token;
        },

        session({ session, token }) {
            if (token.dbUserId) {
                session.user.id = token.dbUserId as string;
            }
            if (token.email) {
                session.user.email = token.email as string;
            }
            // סשן ישן שנשמר עם שם כניסה אוטומטי: מתנקה כבר בתצוגה (null, כדי שנפילות ה-?? יעבדו)
            session.user.name = realName(token.name, token.email) || null;
            if (token.provider) {
                (session.user as { provider?: string }).provider = token.provider as string;
            }
            if (token.strapiJwt) {
                (session.user as { strapiJwt?: string }).strapiJwt = token.strapiJwt as string;
            }
            if (token.isExisting) {
                (session.user as { isExisting?: boolean }).isExisting = true;
            }
            // העבר role, neighborhood, banned לסשן
            session.user.role = (token.role as typeof session.user.role) ?? 'user';
            session.user.neighborhood = (token.neighborhood as string) ?? '';
            session.user.banned = (token.banned as boolean) ?? false;
            return session;
        },
    },

    pages: {
        signIn: '/login',
        error:  '/login',
    },

    trustHost: true,
});
