import { withSinglesItemImageUrls } from '$lib/server/singlesImages';
import { toPendingSinglesRefs, type PendingSinglesRef } from '$lib/singlesReviewHandled';
import { stripInlineImages } from '$lib/server/inlineImage';
import { redirect, fail } from '@sveltejs/kit';
import { safeReturnPath } from '$lib/postAuthReturn';
import type { Actions, PageServerLoad } from './$types';
import { getUserById, getUserByEmail, getUserByAnyId, updateUserProfile, getItemsByUserId, upsertUser, getMessagesByUserId, createItem, updateItem, getDbItemById, getAllSuperAdmins, getAllUsers, getItemsByCategory, getItemsByCategoryAndStatus, createNeighborhoodRequest } from '$lib/server/db';
import { finalizeLocationDecision, undoLocationDecision, withdrawOpenLocationRequests } from '$lib/server/locationDecision';
import { reverseGeocodeParts } from '$lib/server/geocode';
import { getCachedUserById, invalidateCachedUser } from '$lib/server/userCache';
import { normalizeSmsPrefs } from '$lib/smsPrefs';
import { citiesData } from '$lib/neighborhoodsData';
import { cityCenters } from '$lib/neighborhoodCoords';
import { categoryConfig } from '$lib/categoryFields';
import { countPending, approveAd, rejectAd, getMyAds, pauseAd, resumeAd, unapproveAd } from '$lib/server/adsStore';
import { markAdMessagesHandled, reconcileAdMessages } from '$lib/server/adNotifications';
import { reconcileCoordinatorMessages, markCoordinatorMessagesHandled } from '$lib/server/coordinatorNotifications';
import { approveCoordinatorRequest, rejectCoordinatorRequest, findPendingCoordinatorRequest } from '$lib/server/db';
import { decideSinglesAccess } from '$lib/server/singlesAccess';
import { decideMatchmakerRequest, getMatchmakerStatus, MATCHMAKER_REQUEST_CATEGORY } from '$lib/server/matchmaker';
import { markSinglesRequestMessageHandled } from '$lib/server/singlesRequestNotifications';
import { decideSinglesCard, markSinglesReviewMessageHandled } from '$lib/server/singlesCardReview';
import { decideWish } from '$lib/server/wishDecision';

// קטגוריות פרסום אמיתיות (גמ"ח, למסירה, חוגים וכו') - לא קריאות שכונה
const PUBLICATION_CATEGORIES = new Set(Object.keys(categoryConfig));
// קטגוריות קריאות קהילתיות - יוצגו בהודעות
const COMMUNITY_CALL_CATEGORIES = new Set(['raise_hand', 'lost_and_found', 'admin_alert', 'location_request', 'user_feedback']);

export const load: PageServerLoad = async (event) => {
    let session = null;
    try {
        session = await event.locals.auth();
    } catch {
        // cookie פגום - מפנה להתחברות
    }

    // אורח - מאפשרים כניסה לדף אך ללא נתוני משתמש
    if (!session?.user?.id) {
        return {
            user:       null,
            items:      [],
            messages:   [],
            citiesData,
            oauth_image: null,
            pendingAdsCount: 0,
            isApprovedMatchmaker: false,
            registeredUsersCount: 0,
            strapiAvailable: true,
            userFromStaleCache: false,
            // כפתור "עם יוצאים לחירות" מזהה רק דרך העוגייה המשותפת gofreeil-auth
            // (SSO לפי דפדפן, לא חוצה-מכשירים). אם היא לא קיימת בדפדפן הזה הכפתור
            // לא יכול להצליח - לכן נציג אותו רק כשהעוגייה נוכחת, אחרת מבוי סתום שקט.
            hasSharedSso: !!event.cookies.get('gofreeil-auth'),
        };
    }

    // משתמש קיים שהגיע מדף ההרשמה עם welcome=1 (ברכת מצטרף חדש) - מפנים
    // לברכת "ברוכים השבים". הדגל isExisting נקבע ב-signIn callback רק כשהמיזוג
    // מצא חשבון קיים בפועל, ולכן מצטרף חדש אמיתי ימשיך לקבל welcome=1 כרגיל.
    if (
        event.url.searchParams.get('welcome') === '1' &&
        (session.user as { isExisting?: boolean }).isExisting
    ) {
        const params = new URLSearchParams(event.url.searchParams);
        params.set('welcome', 'back');
        // נרשמה דרך כפתור עם יעד (למשל בקשת שדכנות) אבל כבר הייתה רשומה - ישר ליעד
        const dest = safeReturnPath(params.get('redirect'));
        if (dest) {
            const u = new URL(dest, event.url.origin);
            u.searchParams.set('welcome', 'back');
            redirect(303, `${u.pathname}${u.search}${u.hash}`);
        }
        redirect(303, `/profile?${params.toString()}`);
    }

    // מצטרף חדש אמיתי (welcome=1 ואינו isExisting) → מסדרון ההשלמה בן 3 השלבים.
    // אחרי סיום/דילוג האשף מנווט ל-/profile ללא welcome, ולכן לא חוזרים לכאן.
    if (
        event.url.searchParams.get('welcome') === '1' &&
        !(session.user as { isExisting?: boolean }).isExisting
    ) {
        redirect(303, '/onboarding/1');
    }

    let user: Awaited<ReturnType<typeof getUserById>>;
    let items: Awaited<ReturnType<typeof getItemsByUserId>> = [];
    let messages: Awaited<ReturnType<typeof getMessagesByUserId>> = [];
    let strapiAvailable = true;
    let userFromStaleCache = false;

    // שלוש השליפות הראשוניות תלויות רק ב-session.user.id → רצות במקביל (allSettled).
    // בעבר הן רצו בטור, וכש-Strapi איטי/מהבהב הזמן המצטבר (× retries של 6ש') חרג
    // מה-timeout של השרת/שער וכל הדף החזיר 500 למשתמשים מחוברים (בעיקר אדמינים,
    // שמוסיפים עוד קריאות). הרצה במקבילה חותכת את הזמן לזמן הקריאה האיטית בלבד.
    const jwt = event.cookies.get('strapi_jwt');
    const [cachedRes, itemsRes, messagesRes] = await Promise.allSettled([
        getCachedUserById(session.user.id, jwt),
        getItemsByUserId(session.user.id),
        getMessagesByUserId(session.user.id),
    ]);
    if (cachedRes.status === 'fulfilled') {
        user = cachedRes.value.user ?? undefined;
        strapiAvailable = cachedRes.value.strapiAvailable;
        userFromStaleCache = cachedRes.value.stale;
    } else {
        console.warn('[profile] getCachedUserById failed:', cachedRes.reason);
        strapiAvailable = false;
    }
    if (itemsRes.status === 'fulfilled') items = itemsRes.value;
    else console.warn('[profile] getItemsByUserId failed:', itemsRes.reason);
    if (messagesRes.status === 'fulfilled') messages = messagesRes.value;
    else console.warn('[profile] getMessagesByUserId failed:', messagesRes.reason);

    // התראת "בקשת פרסום" מיושרת מול המצב האמיתי של הפרסומת: בקשה שכבר אושרה,
    // נדחתה או נמחקה לא תחזור להיראות כבקשה פתוחה בכל רענון. no-op כשאין כאלה.
    try { messages = await reconcileAdMessages(messages); }
    catch (e) { console.warn('[profile] reconcileAdMessages failed:', e); }

    // אותו יישור להתראת "בקשת רכז חדשה": מי שכבר אושר/נדחה (או מונה ידנית)
    // לא ממשיך להופיע כבקשה פתוחה שלא נקראה. no-op כשאין התראות כאלה.
    try { messages = await reconcileCoordinatorMessages(messages); }
    catch (e) { console.warn('[profile] reconcileCoordinatorMessages failed:', e); }

    // אם המשתמש לא נמצא לפי ID - נסה לפי אימייל (מיזוג OAuth+credentials)
    if (!user && session.user?.email) {
        try {
            const byEmail = await getUserByEmail(session.user.email);
            if (byEmail) {
                user = byEmail;
                console.log('[profile] merged account by email:', session.user.email, '→', byEmail.id);
            }
        } catch (e) {
            console.warn('[profile] getUserByEmail fallback failed:', e);
        }
    }

    // אם עדיין לא נמצא - צור משתמש חדש מה-session (רק אם אין קיים עם אותו אימייל)
    if (!user && session.user?.id) {
        try {
            const provider = (session.user as { provider?: string }).provider ?? 'google';
            await upsertUser({
                id:         session.user.id,
                name:       session.user.name  ?? null,
                email:      session.user.email ?? null,
                avatar_url: session.user.image ?? null,
                provider,
            });
            const retryJwt = event.cookies.get('strapi_jwt');
            user = await getUserById(session.user.id, retryJwt);
        } catch (e) {
            console.warn('[profile] auto-upsert failed:', e);
        }
    }

    // fallback לתמונת OAuth אם אין avatar_url ב-DB
    const resolvedUser = user
        ? {
            ...user,
            avatar_url: user.avatar_url || session.user?.image || null,
            email:      user.email      || session.user?.email || null,
            name:       user.name       || session.user?.name  || null,
          }
        : {
            id:           session.user.id ?? '',
            name:         session.user?.name  ?? null,
            email:        session.user?.email ?? null,
            avatar_url:   session.user?.image ?? null,
            phone: '', nickname: '', city: '', neighborhood: '',
            business: '', gender: '', family_status: '', birth_date: '',
            notifications: 1, provider: null, password_hash: null, created_at: '',
            // משמר את התפקיד מהסשן כשה-DB לא זמין - אחרת סופר־אדמין יוצג כ"צופה"
            role: ((session.user as { role?: string })?.role ?? 'user') as 'user' | 'neighborhood_admin' | 'super_admin',
            banned: false,
            email_confirmed: true,
            coordinator_of: ((session.user as { coordinator_of?: string[] })?.coordinator_of) ?? [],
            security_question: '', security_answer: '', security_question_2: '', security_answer_2: '', status: 'active',
          };

    // פרסומים אמיתיים - רק קטגוריות מ-categoryConfig
    const publicationItems = (items ?? []).filter(i => PUBLICATION_CATEGORIES.has(i.category));
    // קריאות קהילתיות - יוצגו בהודעות. התראה שהמשתמש כבר סימן כנקראה
    // (dismissCommunityAlert) יורדת מהרשימה בכל המכשירים, לא רק במכשיר שלחץ.
    const communityRequests = (items ?? []).filter(
        i => COMMUNITY_CALL_CATEGORIES.has(i.category) && !/"dismissed"\s*:\s*true/.test(i.extra_fields ?? ''),
    );

    // כל הפרסומות של המשתמש - לרשימה עם כפתור עריכה פר-פרסומת. כשל כאן
    // משאיר את הכרטיס במצב טיוטה. myAd (האחת ה"עיקרית", לפי מאושרת →
    // ממתינה → נדחתה) ממשיך להזין את כרטיס הטיוטה הקיים.
    // במקביל: האם המשתמש שדכן/ית מערכת מאושר/ת - לכרטיס "כלים לשדכן" באזור האישי.
    // סופר-אדמין לא צריך אותו (יש לו כפתור "שדכנים" בלוח הניהול).
    const [myAds, isApprovedMatchmaker] = await Promise.all([
        getMyAds({
            id: session.user?.id as string | undefined,
            email: resolvedUser?.email ?? session.user?.email ?? undefined,
        }).catch(() => [] as Awaited<ReturnType<typeof getMyAds>>),
        resolvedUser?.role === 'super_admin'
            ? Promise.resolve(false)
            : getMatchmakerStatus(session.user.id).then((s) => s === 'approved').catch(() => false),
    ]);
    const myAd = myAds.length > 0
        ? { status: myAds[0].status, title: myAds[0].title, id: myAds[0].id }
        : null;

    // ספירת פרסומות ממתינות לאישור - לבאדג' של סופר־אדמין בכותרת לוח הבקרה
    let pendingAdsCount = 0;
    let registeredUsersCount = 0;
    // כרטיסי פנויים שממתינים לאישור - אם 0, התראות "כרטיס פנויים ממתין" מסומנות כטופלו ועוברות להיסטוריה
    let pendingSinglesCount = 0;
    // הכרטיסים הממתינים עצמם (מזהה + זמן יצירה): כל התראת "פנוי חדש" נבדקת מול
    // הכרטיס שלה, כדי שכרטיס חדש אחד לא יחזיר את כל ההתראות הישנות לתיבה
    let pendingSinglesRefs: PendingSinglesRef[] = [];
    // בקשות גישה ללוח / בקשות שדכנות שממתינות - התראה ישנה (בלי request_id) שלא סומנה
    // כטופלה יורדת להיסטוריה ברגע שאין בקשה ממתינה מסוגה, במקום להישאר עם כפתורים מתים
    let pendingAccessCount = 0;
    let pendingMatchmakerCount = 0;
    if (resolvedUser?.role === 'super_admin') {
        // ספירות סופר-אדמין בלתי-תלויות → במקביל (allSettled), כדי לא להוסיף
        // round-trips סדרתיים לזמן הטעינה. כישלון בכל אחת → נשאר 0 (שקט).
        const countPendingReq = (items: { extra_fields?: string | null }[]) =>
            items.filter((r) => {
                try { return String(JSON.parse(r.extra_fields || '{}').status ?? 'pending') === 'pending'; }
                catch { return false; }
            }).length;
        const [adsRes, usersRes, singlesPendRes, accessRes, mmRes] = await Promise.allSettled([
            countPending(),
            getAllUsers(),
            getItemsByCategoryAndStatus('singles', 'pending'),
            getItemsByCategory('singles_access'),
            getItemsByCategory(MATCHMAKER_REQUEST_CATEGORY),
        ]);
        if (adsRes.status === 'fulfilled') pendingAdsCount = adsRes.value;
        if (usersRes.status === 'fulfilled') registeredUsersCount = usersRes.value.length;
        if (singlesPendRes.status === 'fulfilled') {
            pendingSinglesCount = singlesPendRes.value.length;
            pendingSinglesRefs = toPendingSinglesRefs(singlesPendRes.value);
        }
        if (accessRes.status === 'fulfilled') pendingAccessCount = countPendingReq(accessRes.value);
        if (mmRes.status === 'fulfilled') pendingMatchmakerCount = countPendingReq(mmRes.value);
    } else if (resolvedUser?.role === 'neighborhood_admin') {
        // אדמין שמונה מאשר פרסומות גם הוא - הבאדג' חייב להופיע גם אצלו
        pendingAdsCount = await countPending().catch(() => 0);
    }

    // ספירת פנויים/פנויות במגדר הנגדי + קבוצת הגיל של המשתמש
    type AgeGroup = 'under30' | '30plus' | 'golden';
    function ageGroupOf(birthDate: string): AgeGroup | null {
        if (!birthDate) return null;
        const d = new Date(birthDate);
        if (isNaN(d.getTime())) return null;
        const now = new Date();
        let age = now.getFullYear() - d.getFullYear();
        const m = now.getMonth() - d.getMonth();
        if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
        if (age < 0 || age > 130) return null;
        if (age >= 60) return 'golden';
        if (age >= 30) return '30plus';
        return 'under30';
    }
    function ageGroupLabel(g: AgeGroup): string {
        return g === 'golden' ? 'גיל הזהב' : g === '30plus' ? '30+' : 'עד 30';
    }
    let singlesMatchInfo: { count: number; ageGroupLabel: string; oppositeGenderLabel: string } | null = null;
    const myGender = (resolvedUser?.gender ?? '').toLowerCase();
    const myAgeGroup = ageGroupOf(resolvedUser?.birth_date ?? '');
    if ((myGender === 'male' || myGender === 'female') && myAgeGroup) {
        try {
            const allSingles = await getItemsByCategory('singles');
            const opposite = myGender === 'male' ? 'female' : 'male';
            let count = 0;
            for (const it of allSingles) {
                try {
                    const ef = JSON.parse(it.extra_fields || '{}');
                    // כרטיסים "רק לשדכנים שלנו" אינם ספירה פומבית של פנויים זמינים
                    if (String(ef.visibility ?? '').includes('שדכ')) continue;
                    if ((ef.gender ?? '').toLowerCase() !== opposite) continue;
                    const birth = ef.birth_date || '';
                    if (!birth && ef.age) {
                        const n = Number(ef.age);
                        const g: AgeGroup = n >= 60 ? 'golden' : n >= 30 ? '30plus' : 'under30';
                        if (g === myAgeGroup) count++;
                        continue;
                    }
                    if (ageGroupOf(birth) === myAgeGroup) count++;
                } catch { /* skip */ }
            }
            singlesMatchInfo = {
                count,
                ageGroupLabel: ageGroupLabel(myAgeGroup),
                oppositeGenderLabel: opposite === 'female' ? 'נשים' : 'גברים',
            };
        } catch { /* ignore */ }
    }

    return {
        user: resolvedUser,
        // כרטיס הפנויים של המשתמש: התמונות ככתובות ולא base64 (singlesImages.ts)
        items: publicationItems.map(withSinglesItemImageUrls).map(stripInlineImages),
        communityRequests,
        messages,
        citiesData,
        oauth_image: session.user?.image ?? null,
        pendingAdsCount,
        isApprovedMatchmaker,
        // מצב הפרסומת של המשתמש עצמו - כדי שהכרטיס באזור האישי לא יקרא
        // "טיוטה" למי שכבר מפרסם בפועל
        myAd,
        // כל הפרסומות שלו - רשימת "הפרסומות שלי" עם עריכה פר-פרסומת
        myAds,
        registeredUsersCount,
        pendingSinglesCount,
        pendingSinglesRefs,
        pendingAccessCount,
        pendingMatchmakerCount,
        strapiAvailable,
        userFromStaleCache,
        singlesMatchInfo,
    };
};

// ===== נוסח המענה האוטומטי לגולש שנפל עליו הדף (action errorAutoReply) =====
// שם עברי לעמוד שנפל, כדי שהגולש יבין על מה מדובר בלי לראות נתיב טכני.
const ERROR_PAGE_NAMES: Array<[RegExp, string]> = [
    [/^\/about\/advertise/, 'פרסום באתר'],
    [/^\/community-fund/, 'כותל המשאלות'],
    [/^\/singles/, 'לוח הפנויים'],
    [/^\/profile/, 'הפרופיל האישי'],
    [/^\/items\//, 'דף פריט'],
    [/^\/login/, 'הכניסה לאתר'],
    [/^\/$/, 'דף הבית'],
];

// החתימה קבועה - "יהב אנטר" (כמו בטיוטת "כתוב לגולש"), לא שם האדמין שלחץ
function errorAutoReplyText(a: { name: string; gender: string; path: string; type: string }): string {
    const f = a.gender === 'female';
    const greeting = a.name
        ? `${a.name} יקר${f ? 'ה' : ''},`
        : f ? 'גולשת יקרה,' : a.gender === 'male' ? 'גולש יקר,' : 'משתמש יקר,';
    const pageName = ERROR_PAGE_NAMES.find(([re]) => re.test(a.path))?.[1];
    const where = a.type === 'order_failed'
        ? 'לשלוח בקשת פרסום'
        : pageName
            ? `להיכנס לעמוד "${pageName}"`
            : a.path
                ? `להיכנס לעמוד ${a.path}`
                : 'להשתמש באתר';
    // "ניסית"/"נתקלת"/"הגעת" זהים בזכר ובנקבה
    return (
        `${greeting}\n\n` +
        `ראינו שניסית ${where}, אבל נתקלת בתקלה ולא הצלחת להמשיך.\n\n` +
        `התקלה טופלה כעת והכל חזר לפעול כרגיל.\n\n` +
        `האם הגעת למבוקשך? אם משהו עדיין לא עובד, אפשר פשוט להשיב להודעה הזו ונשמח לעזור.\n\n` +
        `תודה על הסבלנות,\nיהב אנטר\nקהילה בשכונה`
    );
}

export const actions: Actions = {
    updateProfile: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) throw redirect(302, '/login?redirect=/profile');

        const strapiJwt = event.cookies.get('strapi_jwt')
            ?? (session.user as { strapiJwt?: string }).strapiJwt
            ?? undefined;

        const formData      = await event.request.formData();
        const name          = formData.get('name')?.toString().trim()          ?? '';
        const email         = formData.get('email')?.toString().trim().toLowerCase() ?? '';
        const nickname      = formData.get('nickname')?.toString().trim()      ?? '';
        const phone         = formData.get('phone')?.toString().trim()         ?? '';
        const city          = formData.get('city')?.toString().trim()          ?? '';
        const neighborhood  = formData.get('neighborhood')?.toString().trim()  ?? '';
        const business      = formData.get('business')?.toString().trim()      ?? '';
        const family_status = formData.get('family_status')?.toString()        ?? '';
        const birth_day    = formData.get('birth_day')?.toString()   ?? '';
        const birth_month  = formData.get('birth_month')?.toString() ?? '';
        const birth_year   = formData.get('birth_year')?.toString()  ?? '';
        const birth_date   = (birth_day && birth_month && birth_year)
            ? `${birth_year}-${birth_month.padStart(2,'0')}-${birth_day.padStart(2,'0')}`
            : '';
        const gender        = formData.get('gender')?.toString()               ?? '';
        const notifications      = formData.get('notifications') === 'true' ? 1 : 0;
        const security_question    = formData.get('security_question')?.toString().trim()    ?? '';
        const security_answer      = formData.get('security_answer')?.toString().trim()      ?? '';
        const security_question_2  = formData.get('security_question_2')?.toString().trim()  ?? '';
        const security_answer_2    = formData.get('security_answer_2')?.toString().trim()    ?? '';
        const status             = formData.get('status')?.toString().trim()             ?? 'active';
        const avatarBase64     = formData.get('avatar_base64')?.toString()     ?? '';
        const avatarRemove     = formData.get('avatar_remove')?.toString()     === '1';
        const customLocation   = formData.get('custom_location')?.toString().trim() ?? '';
        const customLatRaw     = formData.get('custom_lat')?.toString().trim() ?? '';
        const customLngRaw     = formData.get('custom_lng')?.toString().trim() ?? '';
        const customLat        = Number(customLatRaw);
        const customLng        = Number(customLngRaw);
        const hasPin           = !!customLocation && Number.isFinite(customLat) && Number.isFinite(customLng) && customLatRaw !== '' && customLngRaw !== '';

        // שכונה חדשה שהמשתמש הוסיף (custom_location) נשמרת על הפרופיל *מיד* - עוד לפני
        // אישור המנהל - כדי שתופיע לו כברירת מחדל בטפסים אחרים (בעיקר "הצטרפות לצוות הרכזים").
        // בחירת שכונה קיימת מהרשימה גוברת; רק כשלא נבחרה שכונה מהרשימה משתמשים בשם החדש שהוקלד.
        const neighborhoodToSave = neighborhood || customLocation;

        if (!name || name.length < 2) {
            return fail(400, { error: 'שם חייב להכיל לפחות 2 תווים', field: 'name' });
        }
        // אימייל שהתרוקן לא מפיל את השמירה כולה - משאירים את הקיים (ראו email: email || undefined למטה).
        // כתובת שנראית לא תקינה: אומרים מה לתקן, במקום "שגיאה בעדכון הפרופיל" כללית.
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return fail(400, { error: 'כתובת האימייל לא נראית תקינה - בדקו שאין טעות הקלדה, לדוגמה name@example.com', field: 'email' });
        }

        // מצב השכונה הקודם - כדי לזהות אם המשתמש *עכשיו* קובע/משנה שכונה
        // (ואז בקשת מיקום פתוחה שלו נסגרת אוטומטית), להבדיל מעדכון שדה אחר
        // (טלפון/שם) שאסור לו לגעת בבקשה הפתוחה.
        let prevNeighborhood = '';
        let prevRead = false;
        try {
            let existing = await getUserById(session.user.id, strapiJwt);
            // חשבון ממוזג (OAuth+אימייל) לא נמצא לפי id - בדיוק כמו ב-load נופלים לאימייל.
            // בלי זה prevNeighborhood='' ומסלול ה"פתרון" היה יורה בטעות בכל עריכה של חשבון כזה.
            if (!existing && session.user.email) existing = await getUserByEmail(session.user.email);
            if (existing) { prevNeighborhood = (existing.neighborhood ?? '').trim(); prevRead = true; }
        } catch { /* קריאה נכשלה - prevRead נשאר false ומסלול הפתרון לא יורה */ }

        try {
            await updateUserProfile(session.user.id, {
                name,
                email: email || undefined,
                nickname,
                phone,
                city,
                neighborhood: neighborhoodToSave,
                business,
                family_status,
                birth_date,
                gender,
                notifications,
                ...(avatarBase64 ? { avatar_url: avatarBase64 } : avatarRemove ? { avatar_url: null } : {}),
                ...(security_question ? { security_question, security_answer } : {}),
                ...(security_question_2 ? { security_question_2, security_answer_2 } : {}),
                status,
            }, strapiJwt);

            // סנכרון שכונה: פריט שמפרסמים לפני שהוגדרה שכונה נשמר ב"מרכז הישוב"
            // (ברירת מחדל כשאין שכונה). ברגע שהמשתמש ממלא שכונה אמיתית - נצמיד
            // אליה את פריטיו שנשארו ב"מרכז"/ריק (בעיקר כרטיס הפנויים האישי),
            // אחרת הם לא נספרים ולא מוצגים תחת השכונה הנכונה (ולרכז מראים 0).
            if (neighborhoodToSave && neighborhoodToSave !== 'מרכז') {
                try {
                    const myItems = await getItemsByUserId(session.user.id);
                    await Promise.all((myItems ?? [])
                        .filter((it) => {
                            const n = (it.neighborhood ?? '').trim();
                            return (n === '' || n === 'מרכז')
                                && it.category !== 'message'
                                && it.category !== 'location_request';
                        })
                        .map((it) => updateItem(it.id, { neighborhood: neighborhoodToSave, city })));
                } catch (e) {
                    console.warn('[profile] sync items neighborhood failed:', e);
                }
            }

            // המשתמש בחר שכונה מהרשימה (ולא מבקש הוספת מיקום חדש) → זה *פותר*
            // בקשת מיקום פתוחה שלו: סוגרים אותה כדי שלא תמשיך לתקוע אותו
            // (dedupe "כבר בטיפול") ולא תעמיס על תור המנהל.
            //  • prevRead - רק כשקראנו בוודאות את הערך הקודם (אחרת לא יורים בטעות)
            //  • neighborhood !== prevNeighborhood - רק כששכונה באמת השתנתה בשמירה זו
            //    (עדכון טלפון/שם לבדו לא נוגע בבקשה)
            //  • כולל 'מרכז' - ביישוב חד-שכונתי הוא הבחירה האמיתית, גם הוא פותר בקשה
            if (prevRead && neighborhood && !customLocation && neighborhood !== prevNeighborhood) {
                let resolvedLabel: string | null = null;
                try {
                    resolvedLabel = await withdrawOpenLocationRequests(session.user.id, { city, reason: 'chose_existing' });
                } catch (e) {
                    console.warn('[profile] withdraw on neighborhood pick failed:', e);
                }
                invalidateCachedUser(session.user.id);
                return resolvedLabel
                    ? { success: true, locationResolved: resolvedLabel }
                    : { success: true };
            }

            // אם המשתמש ביקש להוסיף מיקום חדש - שלח בקשה לסופר אדמין
            if (customLocation) {
                const requesterEmail = email || session.user.email || '';
                const requesterName  = name  || session.user.id;

                // נרמול לזיהוי כפילויות - מסיר "שכונת"/"שכונה" מובילה ורווחים כפולים
                // כך ש"שכונת פארק הנחל" ו-"פארק הנחל" נחשבים לאותה בקשה
                const normalizeLoc = (s: string) =>
                    s.trim().replace(/\s+/g, ' ').replace(/^(שכונת|שכונה)\s+/, '').toLowerCase();
                const normalizedNew = normalizeLoc(customLocation);

                // האם למשתמש כבר יש בקשת מיקום פתוחה?
                // כדי לא להציף את האדמין - מותר בקשה פתוחה אחת בכל רגע. אבל היא
                // תמיד ניתנת להחלפה: אם המשתמש שולח *אותה* בקשה שוב → "כבר בטיפול".
                // אם הוא שולח בקשה *שונה* (תיקן את עצמו) → סוגרים את הישנה ומחליפים
                // בחדשה. כך אין הצפה, אבל גם אין חסימה: המשתמש לעולם לא נתקע.
                let openReqLabel = '';
                try {
                    const myItems = await getItemsByUserId(session.user.id);
                    const openReq = (myItems ?? []).find(it =>
                        it.category === 'location_request' &&
                        (it.status ?? 'pending') !== 'handled'
                    );
                    if (openReq) {
                        openReqLabel = (openReq.label ?? '').replace(/^בקשה להוספת מיקום:\s*/, '').trim();
                    }
                } catch (e) {
                    console.warn('[profile] location_request dedupe check failed:', e);
                }

                if (openReqLabel) {
                    if (normalizeLoc(openReqLabel) === normalizedNew) {
                        // אותה בקשה בדיוק כבר ממתינה - מונע כפילות, לא חוסם תיקון
                        invalidateCachedUser(session.user.id);
                        return { success: true, locationAlreadyPending: openReqLabel };
                    }
                    // בקשה *שונה* → המשתמש מתקן את בקשתו: סוגרים את הישנה ומחליפים
                    try {
                        await withdrawOpenLocationRequests(session.user.id, { city, reason: 'superseded' });
                    } catch (e) {
                        console.warn('[profile] supersede old location_request failed:', e);
                    }
                }

                // אם סומן פין מדויק על המפה - צור רשומת שכונה ממתינה (status=pending)
                // לאחר אישור באדמין היא תופיע בבוררים ובמפה לכל המשתמשים, במיקום שסומן.
                if (hasPin) {
                    try {
                        await createNeighborhoodRequest({
                            name: customLocation,
                            city: city || '',
                            lat:  customLat,
                            lng:  customLng,
                            user_id: session.user.id,
                        });
                    } catch (e) {
                        console.warn('[profile] createNeighborhoodRequest failed:', e);
                    }
                }
                try {
                    await createItem({
                        category:    'location_request',
                        label:       `בקשה להוספת מיקום: ${customLocation}`,
                        description: `המשתמש ${requesterName} (${requesterEmail}) ביקש להוסיף את המיקום הבא:\n\n"${customLocation}"`,
                        icon:        '📍',
                        color:       'yellow',
                        user_id:     session.user.id,
                        extra_fields: {
                            requested_by_name:  name  || '',
                            requested_by_email: requesterEmail,
                            requested_by_id:    session.user.id,
                            requested_at:       new Date().toISOString(),
                        },
                    });
                } catch (e) {
                    console.warn('[profile] location_request createItem failed:', e);
                }

                // שם השכונה לפי המפה (reverse geocoding של הפין) - מוצג לאדמין ליד מה שהוקלד,
                // כדי שפער כמו "אליהו קראוזה 45" (כתובת) מול "רסקו א'" (השכונה) ייראה מיד.
                // best-effort: כישלון/timeout → פשוט בלי השורה.
                let mapNeighborhood = '';
                if (hasPin) {
                    try {
                        mapNeighborhood = (await reverseGeocodeParts(customLat, customLng)).neighborhood.trim();
                    } catch { /* בלי שורת "לפי המפה" */ }
                }
                const mapNbLine = mapNeighborhood
                    ? (normalizeLoc(mapNeighborhood) === normalizedNew
                        ? `🗺️ לפי המפה: ${mapNeighborhood} (תואם למה שהוקלד)\n`
                        : `🗺️ לפי המפה: ${mapNeighborhood} - שונה ממה שהוקלד! ייתכן שהוקלדה כתובת ולא שם שכונה.\n`)
                    : '';

                // שלח הודעה אישית לכל סופר־אדמין כדי שהבקשה תופיע מיד בתיבת ההודעות שלו.
                // דדופ פר-אדמין: אם לאדמין כבר יש הודעת בקשת מיקום פתוחה (לא "טופל") לאותו
                // מיקום מאותו מבקש - לא שולחים כפילות. "אל תשלח לי משהו כפול".
                try {
                    const admins = await getAllSuperAdmins();
                    await Promise.all(admins.map(async (admin) => {
                        try {
                            const inbox = await getMessagesByUserId(admin.id);
                            const dup = (inbox ?? []).some((m) => {
                                let ef: Record<string, unknown> = {};
                                try { ef = JSON.parse(m.extra_fields || '{}') ?? {}; } catch { return false; }
                                return String(ef?.type ?? '') === 'location_request' &&
                                    !ef?.handled &&
                                    String(ef?.requested_by_id ?? '') === session.user.id &&
                                    normalizeLoc(String(ef?.requested_location ?? '')) === normalizedNew;
                            });
                            if (dup) return;
                        } catch { /* אם הבדיקה נכשלה - עדיף לשלוח מאשר להחסיר בקשה */ }
                        await createItem({
                            category:    'message',
                            label:       `📍 בקשת מיקום חדש: ${customLocation}`,
                            description:
                                `המשתמש ${requesterName} (${requesterEmail}) ביקש להוסיף מיקום שאינו מופיע ברשימה:\n\n` +
                                `"${customLocation}"${city ? ` (עיר: ${city})` : ''}\n\n` +
                                (hasPin
                                    ? `📍 המיקום סומן על המפה: ${customLat}, ${customLng}\nhttps://www.google.com/maps?q=${customLat},${customLng}\n${mapNbLine}\nאשר/דחה בעמוד הניהול תחת "שכונות ממתינות".`
                                    : `יש לבחון אם להוסיף לרשימת הערים/השכונות.`),
                            icon:        '📍',
                            color:       'yellow',
                            user_id:     admin.id,
                            extra_fields: {
                                type:               'location_request',
                                requested_location: customLocation,
                                requested_city:     city || '',
                                requested_lat:      hasPin ? customLat : null,
                                requested_lng:      hasPin ? customLng : null,
                                map_neighborhood:   mapNeighborhood || null,
                                requested_by_name:  name  || '',
                                requested_by_email: requesterEmail,
                                requested_by_id:    session.user.id,
                                requested_at:       new Date().toISOString(),
                            },
                        });
                    }));
                } catch (e) {
                    console.warn('[profile] notify super_admins failed:', e);
                }

                // אישור הקליטה למבקש מוצג כטוסט חולף בפרופיל (locationRequestSent) -
                // בלי הודעה בתיבת ההודעות, כדי לא להציף אותה. לתיבה מגיעה רק הודעת ההחלטה.

                invalidateCachedUser(session.user.id);
                return { success: true, locationRequestSent: customLocation };
            }

            invalidateCachedUser(session.user.id);
            return { success: true };
        } catch (e) {
            // לא בולעים: ביומן הסיבה, ופירוט מה נשלח (אורכי שדות) נרשם ב-strapiClient. בלי תוכן אישי.
            const msg = e instanceof Error ? e.message : String(e);
            console.error('[profile] updateProfile failed:', msg.slice(0, 300));
            if (/email already taken/i.test(msg)) {
                return fail(400, { error: 'כתובת האימייל הזו כבר רשומה אצל משתמש אחר - הזינו כתובת אחרת.', field: 'email' });
            }
            return fail(500, { error: 'שגיאה בעדכון הפרופיל - מה שמילאתם נשמר בטופס, נסו שוב בעוד רגע.' });
        }
    },

    updateStatus: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) return fail(401, { error: 'לא מחובר' });

        const formData = await event.request.formData();
        const status   = formData.get('status')?.toString().trim() ?? 'active';

        try {
            await updateUserProfile(session.user.id, { status });
            invalidateCachedUser(session.user.id);
            return { success: true };
        } catch (e) {
            console.error('[profile] updateStatus failed:', e instanceof Error ? e.message.slice(0, 300) : e);
            return fail(500, { error: 'שגיאה בעדכון סטטוס' });
        }
    },

    /** העדפות SMS לנייד (מנהלים/רכזים): כיבוי כללי + בחירת קבוצות. ראה $lib/smsPrefs */
    saveSmsPrefs: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) return fail(401, { error: 'לא מחובר' });

        const formData = await event.request.formData();
        const enabled  = formData.get('sms_enabled') === 'true';
        const groups   = formData.getAll('sms_groups').map(String);
        const prefs    = normalizeSmsPrefs({ enabled, groups });

        try {
            await updateUserProfile(session.user.id, { sms_prefs: prefs });
            invalidateCachedUser(session.user.id);
            return { smsPrefsSaved: true };
        } catch (e) {
            console.warn('[profile] saveSmsPrefs failed:', e instanceof Error ? e.message : e);
            return fail(500, { error: 'שגיאה בשמירת העדפות ההתראות' });
        }
    },

    sendFeedback: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) throw redirect(302, '/login?redirect=/profile');

        const formData = await event.request.formData();
        const text = formData.get('feedback_text')?.toString().trim() ?? '';

        if (!text || text.length < 5) {
            return fail(400, { feedbackError: 'אנא כתוב הודעה של לפחות 5 תווים' });
        }

        try {
            // שמור את הפנייה כפריט מסוג user_feedback
            await createItem({
                category:    'user_feedback',
                label:       `פנייה מ-${session.user.name ?? session.user.id}`,
                description: text,
                user_id:     session.user.id,
                extra_fields: {
                    from_name:  session.user.name  ?? '',
                    from_email: session.user.email ?? '',
                    sent_at:    new Date().toISOString(),
                },
            });
            // שלח הודעת אישור לתיבת ההודעות של המשתמש. הפנייה כבר נשמרה - כישלון באישור לא הופך
            // אותה ל"נכשלה" (המשתמש היה שולח שוב ויוצר כפילות אצל הצוות)
            try {
                await createItem({
                    category:    'message',
                    label:       'פנייתך התקבלה',
                    description: 'תודה על פנייתך! הצוות של יוצאים לחירות יחזור אליך בהקדם.',
                    user_id:     session.user.id,
                });
            } catch (e) {
                console.warn('[profile] sendFeedback confirmation message failed:', e instanceof Error ? e.message.slice(0, 300) : e);
            }
            return { feedbackSuccess: true };
        } catch (e) {
            console.error(`[profile] sendFeedback failed | textLen=${text.length}:`, e instanceof Error ? e.message.slice(0, 300) : e);
            return fail(500, { feedbackError: 'שגיאה בשליחת הפנייה, נסה שוב' });
        }
    },

    // תשובה מהירה מתוך כרטיס ההודעה: נשלחת לתיבת ההודעות של השולח כהודעה
    // אישית - בדיוק אותו מנגנון של הצ'אט הפנימי ב-/admin/users/[id] (chat:true
    // + sender_id), כך שהשרשור נשאר אחד בשני הכיוונים.
    replyToMessage: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) return fail(401, { replyError: 'צריך להתחבר כדי לשלוח תשובה' });

        const form  = await event.request.formData();
        const toId  = form.get('to')?.toString().trim()    ?? '';
        const text  = form.get('text')?.toString().trim()  ?? '';
        const about = form.get('about')?.toString().trim() ?? '';

        if (!toId) return fail(400, { replyError: 'אין נמען לתשובה הזו' });
        if (!text) return fail(400, { replyError: 'אי אפשר לשלוח תשובה ריקה' });
        if (text.length > 4000) return fail(400, { replyError: 'התשובה ארוכה מדי' });

        try {
            const target = await getUserByAnyId(toId);
            if (!target) return fail(404, { replyError: 'לא נמצא הנמען לתשובה' });

            // שם וטלפון המשיב - כדי שהנמען יוכל לחזור אליו מתיבת ההודעות שלו
            let me = null;
            try { me = await getUserById(session.user.id); } catch { /* ignore */ }
            const myName = me?.name || session.user.name || 'משתמש באתר';

            await createItem({
                category:    'message',
                label:       `💬 תשובה מ${myName}`,
                description: text,
                icon:        '💬',
                color:       'purple',
                user_id:     target.id,
                extra_fields: {
                    chat:         true,
                    sender_id:    session.user.id,
                    sender_name:  myName,
                    sender_phone: me?.phone || '',
                    // כותרת ההודעה המקורית - נותנת הקשר לנמען ולשרשור בעמוד הניהול
                    reply_to:     about,
                    sent_at:      new Date().toISOString(),
                    read:         false,
                },
            });
            return { replySuccess: true, replyToName: target.name ?? '' };
        } catch (e) {
            console.warn('[profile] replyToMessage failed:', e);
            return fail(500, { replyError: 'שגיאה בשליחת התשובה, נסה שוב' });
        }
    },

    // אישור בקשת מיקום מתוך כרטיס ההודעה (סופר-אדמין בלבד):
    // יוצר/מאשר רשומת שכונה, מודיע למבקש, ומוחק את ההתראה מה-DB
    approveLocationRequest: (event) => handleLocationRequest(event, 'approve'),

    // דחיית בקשת מיקום מתוך כרטיס ההודעה (סופר-אדמין בלבד)
    rejectLocationRequest: (event) => handleLocationRequest(event, 'reject'),

    // אישור/דחיית בקשת פרסום מתוך כרטיס ההתראה - בלי מעבר למסך אישור הפרסומות
    approveAdSubmission: (event) => handleAdSubmission(event, 'approve'),
    rejectAdSubmission:  (event) => handleAdSubmission(event, 'reject'),

    // קיצורי הניהול מ"הפרסומות שלי" - לאדמין שגם מפרסם בעצמו, כדי לא לעבור
    // למסך הניהול בשביל פרסומת אחת. אותן פונקציות בדיוק כמו ב-/admin/ads-review;
    // ההרשאה נבדקת בתוך כל פעולה (myAdAction). כל התוצאות באותה צורה:
    // { message } בהצלחה, fail עם { error } בכישלון - הלקוח מציג אותן מעל הרשימה.

    // אישור (או חידוש של פרסומת שפג תוקפה - אותה פעולה, תוקף חדש מהיום).
    // המסלול = מה שהמפרסם בחר בשליחה (duration_days); שינוי מסלול - במסך הניהול.
    approveMyAd: async (event) => {
        const a = await myAdAction(event);
        if ('error' in a) return fail(a.status, { error: a.error });
        try {
            const r = await approveAd(a.id, a.adminId);
            if (!r) return fail(404, { error: 'הפרסומת לא נמצאה' });
            // ההתראות על הבקשה (ועל הגרסה שירדה במקומה) יורדות מתיבת כל האדמינים -
            // כמו במסך הניהול, אחרת נשאר שם כרטיס "אשר ופרסם" על בקשה שכבר טופלה
            await markAdMessagesHandled([a.id], 'approve');
            if (r.replacedNowIds?.length) {
                await markAdMessagesHandled(r.replacedNowIds, 'superseded', { superseded_by: a.id });
            }
            return {
                message: r.replacedNowTitle
                    ? `אושרה ופורסמה: ${r.title} - נכנסה במקום "${r.replacedNowTitle}", שירדה מהאתר ✅`
                    : `אושרה ופורסמה: ${r.title} ✅`,
            };
        } catch (e) {
            console.warn('[profile] approveMyAd failed:', e instanceof Error ? e.message : e);
            return fail(502, { error: 'האישור נכשל - נסה שוב' });
        }
    },
    rejectMyAd: async (event) => {
        const a = await myAdAction(event);
        if ('error' in a) return fail(a.status, { error: a.error });
        try {
            const r = await rejectAd(a.id, a.adminId, a.form.get('reason')?.toString().trim() || undefined);
            if (!r) return fail(404, { error: 'הפרסומת לא נמצאה' });
            await markAdMessagesHandled([a.id], 'reject');
            return { message: `נדחתה: ${r.title}` };
        } catch (e) {
            console.warn('[profile] rejectMyAd failed:', e instanceof Error ? e.message : e);
            return fail(502, { error: 'הדחייה נכשלה - נסה שוב' });
        }
    },
    // השהיה - יורדת מהאתר והימים שנותרו נשמרים לה
    pauseMyAd: async (event) => {
        const a = await myAdAction(event);
        if ('error' in a) return fail(a.status, { error: a.error });
        try {
            const r = await pauseAd(a.id);
            if (!r) return fail(404, { error: 'הפרסומת לא נמצאה' });
            return { message: `${r.title} הושהתה - ${r.daysLeft} ימים שמורים לה` };
        } catch (e) {
            console.warn('[profile] pauseMyAd failed:', e instanceof Error ? e.message : e);
            return fail(502, { error: 'ההשהיה נכשלה - נסה שוב' });
        }
    },
    // המשך אחרי השהיה - הימים השמורים נספרים מהיום
    resumeMyAd: async (event) => {
        const a = await myAdAction(event);
        if ('error' in a) return fail(a.status, { error: a.error });
        try {
            const r = await resumeAd(a.id);
            if (!r) return fail(404, { error: 'הפרסומת לא נמצאה' });
            return { message: `${r.title} חזרה לאוויר - ${r.daysLeft} ימים` };
        } catch (e) {
            console.warn('[profile] resumeMyAd failed:', e instanceof Error ? e.message : e);
            return fail(502, { error: 'ההפעלה מחדש נכשלה - נסה שוב' });
        }
    },
    // הורדה מהאתר בלי מחיקה - חוזרת לממתינות
    unapproveMyAd: async (event) => {
        const a = await myAdAction(event);
        if ('error' in a) return fail(a.status, { error: a.error });
        try {
            const r = await unapproveAd(a.id);
            if (!r) return fail(404, { error: 'הפרסומת לא נמצאה' });
            return { message: `${r.title} הורדה מהאתר וחזרה לממתינות` };
        } catch (e) {
            console.warn('[profile] unapproveMyAd failed:', e instanceof Error ? e.message : e);
            return fail(502, { error: 'ההורדה נכשלה - נסה שוב' });
        }
    },

    // אישור/דחיית בקשת רכז מתוך כרטיס ההתראה - בלי מעבר לעמוד הניהול
    approveCoordRequest: (event) => handleCoordinatorRequest(event, 'approve'),
    rejectCoordRequest:  (event) => handleCoordinatorRequest(event, 'reject'),

    // אישור/דחיית בקשת גישה ללוח פנויים / בקשת שדכן מערכת מתוך כרטיס ההתראה -
    // אותה פעולה בדיוק כמו בדף /admin/singles-review, בלי לנווט אליו
    approveSinglesAccess:     (event) => handleSinglesRequest(event, 'singles_access', 'approved'),
    rejectSinglesAccess:      (event) => handleSinglesRequest(event, 'singles_access', 'rejected'),
    approveMatchmakerRequest: (event) => handleSinglesRequest(event, 'matchmaker_request', 'approved'),
    rejectMatchmakerRequest:  (event) => handleSinglesRequest(event, 'matchmaker_request', 'rejected'),
    // כרטיס פנויים (בדיקת צניעות) - אשר/דחה מכרטיס ההתראה, אותה לוגיקה של /admin/singles-review
    approveSinglesCard:       (event) => handleSinglesCard(event, 'approved'),
    rejectSinglesCard:        (event) => handleSinglesCard(event, 'rejected'),
    // משאלה לכותל - אשר/דחה מכרטיס ההתראה, אותה לוגיקה של "משאלות ממתינות" בעמוד הניהול
    approveWishRequest:       (event) => handleWishRequest(event, 'approve'),
    rejectWishRequest:        (event) => handleWishRequest(event, 'reject'),

    // סימון התראת מערכת ("קריאות שכונה שפרסמתי") כנקראה - הכרטיס נעלם מהרשימה
    dismissCommunityAlert: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) return fail(403, { alertError: 'נדרשת התחברות' });

        const form = await event.request.formData();
        const id = form.get('id')?.toString() ?? '';
        if (!id) return fail(400, { alertError: 'חסר מזהה ההתראה' });

        try {
            const item = await getDbItemById(id);
            // רק הבעלים של ההתראה מסתיר אותה מהרשימה שלו
            if (!item || item.user_id !== session.user.id) {
                return fail(403, { alertError: 'אין הרשאה' });
            }
            let ef: Record<string, unknown> = {};
            try { ef = item.extra_fields ? JSON.parse(item.extra_fields) : {}; } catch { /* ריק */ }
            // בלי status: 'handled'/'archived' אינם ב-enum של Strapi ומפילים את
            // כל ה-PUT ב-400. ההסתרה חיה ב-extra_fields וחלה בכל המכשירים.
            await updateItem(id, {
                extra_fields: { ...ef, dismissed: true, read: true, dismissed_at: new Date().toISOString() },
            });
            return { alertDismissed: id };
        } catch (e) {
            console.warn('[profile] dismissCommunityAlert failed:', e);
            return fail(500, { alertError: 'שגיאה בסימון ההתראה, נסה שוב' });
        }
    },

    // מענה אוטומטי לגולש שנפל עליו הדף - בלחיצה אחת מכרטיס התקלה ב"קריאות שכונה שפרסמתי".
    // בניגוד ל"כתוב לגולש" (טיוטה לעריכה), כאן ההודעה המוכנה נשלחת מיד לצ'אט הפנימי של
    // הגולש, בלשון המתאימה למגדרו ועם שם העמוד שנפל. הנוסח נבנה בשרת (לא מגיע מהלקוח),
    // והשליחה נרשמת ב-extra_fields של ההתראה - כדי שהכפתור יראה "נשלח" בכל מכשיר ולא
    // ישלח פעמיים.
    errorAutoReply: async (event) => {
        let session = null;
        try { session = await event.locals.auth(); } catch {}
        if (!session?.user?.id) return fail(403, { alertError: 'נדרשת התחברות' });

        const form = await event.request.formData();
        const id = form.get('id')?.toString() ?? '';
        if (!id) return fail(400, { alertError: 'חסר מזהה ההתראה' });

        try {
            const item = await getDbItemById(id);
            // רק מי שקיבל את ההתראה (סופר-אדמין) עונה ממנה
            if (!item || item.user_id !== session.user.id) {
                return fail(403, { alertError: 'אין הרשאה' });
            }
            let ef: Record<string, unknown> = {};
            try { ef = item.extra_fields ? JSON.parse(item.extra_fields) : {}; } catch { /* ריק */ }
            const type = String(ef.type ?? '');
            if (type !== 'server_error' && type !== 'client_error' && type !== 'order_failed') {
                return fail(400, { alertError: 'זו לא התראת תקלה' });
            }
            if (ef.auto_replied_at) {
                return fail(409, { alertError: 'כבר נשלח מענה אוטומטי לגולש הזה' });
            }
            const actorId = String(ef.actor_id ?? '');
            if (!actorId) return fail(400, { alertError: 'הגולש לא היה מחובר - אין למי לשלוח בצ\'אט' });
            const target = await getUserByAnyId(actorId);
            if (!target) return fail(404, { alertError: 'הגולש לא נמצא במערכת' });

            let adminProfile = null;
            try { adminProfile = await getUserById(session.user.id); } catch { /* ignore */ }
            const adminName = adminProfile?.name || session.user.name || 'הנהלת הקהילה';

            const text = errorAutoReplyText({
                name:   String(ef.actor_name ?? target.name ?? ''),
                gender: String(ef.actor_gender ?? target.gender ?? ''),
                path:   String(ef.url ?? ''),
                type,
            });

            await createItem({
                category: 'message',
                label: `💬 הודעה מ${adminName}`,
                description: text,
                icon: '💬',
                color: 'purple',
                user_id: target.id,
                extra_fields: {
                    chat: true,
                    sender_id: session.user.id,
                    sender_name: adminName,
                    sender_phone: adminProfile?.phone || '',
                    sent_at: new Date().toISOString(),
                    read: false,
                    auto_reply_for: String(ef.ref ?? ''),
                },
            });

            const auto_replied_at = new Date().toISOString();
            // הסימון על ההתראה הוא best-effort: ההודעה כבר אצל הגולש גם אם העדכון נכשל
            try {
                await updateItem(id, { extra_fields: { ...ef, auto_replied_at, read: true } });
            } catch (e) {
                console.warn('[profile] errorAutoReply mark failed:', e);
            }
            return { autoReplied: id, auto_replied_at, message: `✅ נשלח מענה אוטומטי ל${target.name || 'גולש'}` };
        } catch (e) {
            console.warn('[profile] errorAutoReply failed:', e);
            return fail(500, { alertError: 'שגיאה בשליחת המענה, נסה שוב' });
        }
    },

    // ביטול החלטה על בקשת מיקום ("לחצתי אישור בטעות") - סופר-אדמין בלבד.
    // מחזיר את הבקשה לממתינות, מוחק את הודעת ההחלטה מהמבקש, ומחזיר את
    // הודעת האדמין למצב פעיל עם כפתורי אשר/דחה
    undoLocationRequest: async (event) => {
        const adminId = await requireSuperAdminId(event);
        if (!adminId) return fail(403, { lrError: 'נדרשת הרשאת מנהל ראשי' });

        const form = await event.request.formData();
        const msgId       = form.get('msgId')?.toString() ?? '';
        const location    = form.get('location')?.toString().trim() ?? '';
        const city        = form.get('city')?.toString().trim() ?? '';
        const requesterId = form.get('requesterId')?.toString() ?? '';
        const decision    = form.get('decision')?.toString() === 'reject' ? 'reject' : 'approve';
        if (!location) return fail(400, { lrError: 'חסר שם המיקום בבקשה' });

        try {
            await undoLocationDecision({
                decision,
                location,
                city,
                requesterId: requesterId || undefined,
                adminMsgId:  msgId || undefined,
                undoneBy:    adminId,
            });
            return { lrUndoSuccess: true, lrLocation: location };
        } catch (e) {
            console.warn('[profile] undoLocationRequest failed:', e);
            return fail(500, { lrError: 'שגיאה בביטול ההחלטה, נסה שוב' });
        }
    },
};

/** מוודא שהמשתמש המחובר הוא סופר-אדמין (כולל fallback לפי אימייל למיזוג OAuth+credentials) */
/** אישור פרסומות פתוח לסופר-אדמין וגם לאדמין שמונה - אותה הרשאה של
 *  מסך "אישור פרסומות", כי שניהם מקבלים את ההתראה על בקשת פרסום. */
async function requireAdsAdminId(event: Parameters<NonNullable<Actions[string]>>[0]): Promise<string | null> {
    let session = null;
    try { session = await event.locals.auth(); } catch {}
    if (!session?.user?.id) return null;
    let role = session.user.role ?? '';
    if (role !== 'super_admin' && role !== 'neighborhood_admin') {
        try {
            let dbUser = await getUserById(session.user.id);
            if (!dbUser && session.user.email) dbUser = await getUserByEmail(session.user.email);
            role = dbUser?.role ?? role;
        } catch { /* ignore */ }
    }
    return role === 'super_admin' || role === 'neighborhood_admin' ? session.user.id : null;
}

/** הפתיח המשותף לקיצורי הניהול ב"הפרסומות שלי": הרשאת ניהול פרסומות
 *  (סופר-אדמין או אדמין שמונה, כמו במסך הניהול) + מזהה הפרסומת מהטופס. */
async function myAdAction(
    event: Parameters<NonNullable<Actions[string]>>[0],
): Promise<{ adminId: string; id: string; form: FormData } | { error: string; status: number }> {
    const adminId = await requireAdsAdminId(event);
    if (!adminId) return { error: 'נדרשת הרשאת ניהול', status: 403 };
    const form = await event.request.formData();
    const id = form.get('id')?.toString() ?? '';
    if (!id) return { error: 'חסר מזהה פרסומת', status: 400 };
    return { adminId, id, form };
}

/** אישור/דחייה של בקשת פרסום ישירות מכרטיס ההתראה באזור האישי.
 *  אותה פעולה בדיוק של מסך "אישור פרסומות" - רק בלי לנווט אליו. */
async function handleAdSubmission(event: Parameters<NonNullable<Actions[string]>>[0], decision: 'approve' | 'reject') {
    const adminId = await requireAdsAdminId(event);
    if (!adminId) return fail(403, { adError: 'נדרשת הרשאת ניהול' });

    const form  = await event.request.formData();
    const msgId = form.get('msgId')?.toString() ?? '';
    const adId  = form.get('adId')?.toString() ?? '';
    if (!adId) return fail(400, { adError: 'חסר מזהה הפרסומת' });

    try {
        const ad = decision === 'approve'
            ? await approveAd(adId, adminId)
            : await rejectAd(adId, adminId);
        // הפרסומת נמחקה בינתיים ממסך הניהול - ההתראה כבר לא רלוונטית,
        // ולכן מסמנים אותה כטופלה במקום להשאיר כפתורים שלא יעשו כלום.
        if (!ad && decision === 'approve') {
            await markAdMessageHandled(msgId, decision);
            return fail(404, { adError: 'הפרסומת לא נמצאה - ייתכן שכבר טופלה' });
        }
        await markAdMessageHandled(msgId, decision);
        // אותה בקשה נשלחה כהתראה נפרדת לכל אדמין - כולן יורדות מהתיבה,
        // אחרת אצל האחרים נשאר כרטיס "אשר ופרסם" על בקשה שכבר טופלה
        await markAdMessagesHandled([adId], decision);
        // גרסה מעודכנת של מפרסם קיים: הישנה ירדה מהאתר ברגע האישור -
        // המנהל צריך לראות את זה בהודעת ההצלחה ולא לנחש
        return { adSuccess: decision, adTitle: ad?.title ?? '', adReplacedTitle: ad?.replacedNowTitle ?? '' };
    } catch (e) {
        console.warn('[profile] handleAdSubmission failed:', e);
        return fail(500, { adError: 'שגיאה בטיפול בבקשה, נסה שוב' });
    }
}

/**
 * אישור/דחיית בקשת רכז ישירות מכרטיס ההתראה - אותה פעולה בדיוק של
 * "בקשות להיות רכז" בעמוד הניהול, רק בלי לנווט אליו.
 *
 * זיהוי הבקשה: request_id מהכרטיס כשקיים; כרטיסים שנוצרו לפני שהשדה הזה
 * נשמר נפתרים לפי מבקש + אזורים (אותה התאמה של הגשה חוזרת).
 */
async function handleCoordinatorRequest(
    event: Parameters<NonNullable<Actions[string]>>[0],
    decision: 'approve' | 'reject',
) {
    const adminId = await requireSuperAdminId(event);
    if (!adminId) return fail(403, { coordError: 'נדרשת הרשאת מנהל ראשי' });

    const form        = await event.request.formData();
    const msgId       = form.get('msgId')?.toString() ?? '';
    const requesterId = form.get('requesterId')?.toString() ?? '';
    const phone       = form.get('phone')?.toString() ?? '';
    const areas       = (form.get('areas')?.toString() ?? '')
        .split(',').map((a) => a.trim()).filter(Boolean);
    let requestId     = form.get('requestId')?.toString() ?? '';

    try {
        if (!requestId) {
            const pending = await findPendingCoordinatorRequest({ id: requesterId, phone }, areas);
            requestId = pending?.id ?? '';
        }
        // הבקשה כבר הוכרעה/נמחקה - ההתראה כבר לא רלוונטית, ולכן מורידים אותה
        // מהתיבה במקום להשאיר כפתורים שלא יעשו כלום
        if (!requestId) {
            await markCoordinatorMessageHandled(msgId, decision);
            return fail(404, { coordError: 'הבקשה לא נמצאה - ייתכן שכבר טופלה' });
        }

        const req = decision === 'approve'
            ? await approveCoordinatorRequest(requestId, adminId)
            : await rejectCoordinatorRequest(requestId, adminId, '');

        // אותה בקשה נשלחה כהתראה נפרדת לכל סופר-אדמין - כולן יורדות מהתיבה
        if (req) {
            try { await markCoordinatorMessagesHandled([req], decision); }
            catch (e) { console.warn('[profile] markCoordinatorMessagesHandled failed:', e); }
        }
        await markCoordinatorMessageHandled(msgId, decision);

        return {
            coordSuccess: decision,
            coordName:  req?.name ?? '',
            coordAreas: (req?.neighborhoods ?? areas).join(', '),
        };
    } catch (e) {
        console.warn('[profile] handleCoordinatorRequest failed:', e);
        return fail(500, { coordError: 'שגיאה בטיפול בבקשת הרכז, נסה שוב' });
    }
}

/** אישור/דחיית בקשת גישה ללוח פנויים או בקשת שדכן מערכת מכרטיס ההתראה בפרופיל.
 *  ההתראות החדשות נושאות request_id; בהתראה ישנה בלי מזהה מאתרים בקשה ממתינה
 *  שהכינוי שלה מופיע בגוף ההתראה. אין בקשה ממתינה = כבר טופלה במקום אחר -
 *  ההתראה מסומנת כטופלה ויורדת מהתיבה במקום להשאיר כפתורים שלא עושים כלום. */
async function handleSinglesRequest(
    event: Parameters<NonNullable<Actions[string]>>[0],
    kind: 'singles_access' | 'matchmaker_request',
    decision: 'approved' | 'rejected',
) {
    const adminId = await requireSuperAdminId(event);
    if (!adminId) return fail(403, { singlesReqError: 'נדרשת הרשאת מנהל ראשי' });

    const form   = await event.request.formData();
    const msgId  = form.get('msgId')?.toString() ?? '';
    let requestId = form.get('requestId')?.toString() ?? '';

    try {
        const msg = msgId ? await getDbItemById(msgId) : undefined;
        if (!requestId) {
            const category = kind === 'singles_access' ? 'singles_access' : MATCHMAKER_REQUEST_CATEGORY;
            const pending = (await getItemsByCategory(category)).filter((r) => {
                try { return String(JSON.parse(r.extra_fields || '{}').status ?? 'pending') === 'pending'; }
                catch { return false; }
            });
            const text = String(msg?.description ?? '');
            const match = pending.find((r) => {
                let nick = '';
                try { nick = String(JSON.parse(r.extra_fields || '{}').requester_snapshot?.nickname ?? ''); } catch { /* ריק */ }
                nick = nick || String(r.contact ?? '');
                return !!nick && text.includes(nick);
            });
            requestId = match?.id ?? '';
        }
        if (!requestId) {
            if (msg) { try { await markSinglesRequestMessageHandled(msg, decision); } catch { /* ריק */ } }
            return fail(404, { singlesReqError: 'הבקשה לא נמצאה - ייתכן שכבר טופלה' });
        }

        const res = kind === 'singles_access'
            ? await decideSinglesAccess(requestId, decision)
            : await decideMatchmakerRequest(requestId, decision);
        if (!res.ok) {
            if (msg) { try { await markSinglesRequestMessageHandled(msg, decision); } catch { /* ריק */ } }
            return fail(404, { singlesReqError: 'הבקשה לא נמצאה - ייתכן שכבר טופלה' });
        }
        // ההתראה שנלחצה מסומנת גם ישירות - גיבוי למקרה שההתאמה הכללית (לפי request_id/כינוי) פספסה
        if (msg) { try { await markSinglesRequestMessageHandled(msg, decision); } catch { /* ריק */ } }

        return { singlesReqSuccess: decision, singlesReqName: res.nickname };
    } catch (e) {
        console.warn('[profile] handleSinglesRequest failed:', e);
        return fail(500, { singlesReqError: 'שגיאה בטיפול בבקשה, נסה שוב' });
    }
}

/** אישור/דחיית כרטיס פנויים מכרטיס ההתראה "פנוי חדש" בפרופיל. ההתראה נושאת
 *  item_id של הכרטיס; כרטיס שכבר הוכרע (בדף האישור) - ההתראה מסומנת כטופלה ויורדת. */
async function handleSinglesCard(
    event: Parameters<NonNullable<Actions[string]>>[0],
    decision: 'approved' | 'rejected',
) {
    const adminId = await requireSuperAdminId(event);
    if (!adminId) return fail(403, { singlesCardError: 'נדרשת הרשאת מנהל ראשי' });
    const form   = await event.request.formData();
    const msgId  = form.get('msgId')?.toString() ?? '';
    const cardId = form.get('cardId')?.toString() ?? '';
    if (!cardId) return fail(400, { singlesCardError: 'ההתראה הזו ישנה ולא נושאת מזהה כרטיס - אשרו מדף הבדיקה' });
    try {
        const msg = msgId ? await getDbItemById(msgId) : undefined;
        const res = await decideSinglesCard(cardId, decision);
        if (!res.ok) {
            if (res.alreadyDecided && msg) { try { await markSinglesReviewMessageHandled(msg, decision); } catch { /* ריק */ } }
            return fail(404, { singlesCardError: res.alreadyDecided ? 'הכרטיס כבר טופל במקום אחר' : 'הכרטיס לא נמצא' });
        }
        if (msg) { try { await markSinglesReviewMessageHandled(msg, decision); } catch { /* ריק */ } }
        return { singlesCardSuccess: decision, singlesCardLabel: res.label };
    } catch (e) {
        console.warn('[profile] handleSinglesCard failed:', e);
        return fail(500, { singlesCardError: 'שגיאה בטיפול בכרטיס, נסה שוב' });
    }
}

/** אישור/דחיית משאלה לכותל מכרטיס ההתראה "משאלה חדשה". decideWish מסמן בעצמו
 *  את התראות כל המנהלים כטופלו. */
async function handleWishRequest(
    event: Parameters<NonNullable<Actions[string]>>[0],
    decision: 'approve' | 'reject',
) {
    const adminId = await requireSuperAdminId(event);
    if (!adminId) return fail(403, { wishError: 'נדרשת הרשאת מנהל ראשי' });
    const form   = await event.request.formData();
    const msgId  = form.get('msgId')?.toString() ?? '';
    const wishId = form.get('wishId')?.toString() ?? '';
    if (!wishId) return fail(400, { wishError: 'ההתראה הזו ישנה ולא נושאת מזהה משאלה - אשרו מעמוד הניהול' });
    try {
        const res = await decideWish(wishId, decision);
        if (!res.ok) {
            // כבר הוכרעה במקום אחר - ההתראה שנלחצה מסומנת כטופלה כדי שלא תישאר פתוחה
            if (res.alreadyDecided && msgId) {
                try {
                    const msg = await getDbItemById(msgId);
                    let ef: Record<string, unknown> = {};
                    try { ef = JSON.parse(msg?.extra_fields || '{}') ?? {}; } catch { /* ריק */ }
                    if (msg && !ef.handled) await updateItem(msg.id, { extra_fields: { ...ef, handled: true, read: true, handled_at: new Date().toISOString() } });
                } catch { /* ריק */ }
            }
            return fail(404, { wishError: res.alreadyDecided ? 'המשאלה כבר טופלה במקום אחר' : 'המשאלה לא נמצאה' });
        }
        return { wishSuccess: decision };
    } catch (e) {
        console.warn('[profile] handleWishRequest failed:', e);
        return fail(500, { wishError: 'שגיאה בטיפול במשאלה, נסה שוב' });
    }
}

/** גיבוי לכרטיס שההתאמה הכללית לא תפסה (למשל בלי אזורים ב-extra_fields):
 *  מסמן את ההתראה הזו עצמה כטופלה, כדי שלא תישאר פתוחה על בקשה שהוכרעה. */
async function markCoordinatorMessageHandled(msgId: string, decision: 'approve' | 'reject'): Promise<void> {
    if (!msgId) return;
    try {
        const item = await getDbItemById(msgId);
        if (!item) return;
        let ef: Record<string, unknown> = {};
        try { ef = item.extra_fields ? JSON.parse(item.extra_fields) : {}; } catch { /* ריק */ }
        if (ef.handled) return;
        await updateItem(msgId, {
            extra_fields: { ...ef, handled: true, read: true, decision, handled_at: new Date().toISOString() },
        });
    } catch (e) {
        console.warn('[profile] markCoordinatorMessageHandled failed:', e);
    }
}

/** מסמן את התראת "בקשת פרסום חדשה" כטופלה - כך היא יורדת מההתראות
 *  הפעילות ועוברת להיסטוריה, בכל המכשירים (המצב נשמר ב-extra_fields). */
async function markAdMessageHandled(msgId: string, decision: 'approve' | 'reject'): Promise<void> {
    if (!msgId) return;
    try {
        const item = await getDbItemById(msgId);
        if (!item) return;
        let ef: Record<string, unknown> = {};
        try { ef = item.extra_fields ? JSON.parse(item.extra_fields) : {}; } catch { /* ריק */ }
        // בלי status: הסכמה של Strapi לא מכירה 'handled' וכתיבתו מפילה את
        // כל העדכון ב-400. ההיסטוריה נשענת על extra_fields.handled בלבד.
        await updateItem(msgId, {
            extra_fields: { ...ef, handled: true, decision, handled_at: new Date().toISOString() },
        });
    } catch (e) {
        console.warn('[profile] markAdMessageHandled failed:', e);
    }
}

async function requireSuperAdminId(event: Parameters<NonNullable<Actions[string]>>[0]): Promise<string | null> {
    let session = null;
    try { session = await event.locals.auth(); } catch {}
    if (!session?.user?.id) return null;
    let isSuper = session.user.role === 'super_admin';
    if (!isSuper) {
        try {
            let dbUser = await getUserById(session.user.id);
            if (!dbUser && session.user.email) dbUser = await getUserByEmail(session.user.email);
            isSuper = dbUser?.role === 'super_admin';
        } catch { /* ignore */ }
    }
    return isSuper ? session.user.id : null;
}

/** טיפול בבקשת מיקום (אישור/דחייה) מכרטיס ההודעה בפרופיל הסופר-אדמין */
async function handleLocationRequest(event: Parameters<NonNullable<Actions[string]>>[0], decision: 'approve' | 'reject') {
    const adminId = await requireSuperAdminId(event);
    if (!adminId) return fail(403, { lrError: 'נדרשת הרשאת מנהל ראשי' });

    const form = await event.request.formData();
    const msgId       = form.get('msgId')?.toString() ?? '';
    const location    = form.get('location')?.toString().trim() ?? '';
    const city        = form.get('city')?.toString().trim() ?? '';
    const requesterId = form.get('requesterId')?.toString() ?? '';
    const latRaw      = parseFloat(form.get('lat')?.toString() ?? '');
    const lngRaw      = parseFloat(form.get('lng')?.toString() ?? '');
    // דחייה מהכרטיס: האדמין ערך את ההודעה למבקש, או בחר "דחה בלי הודעה"
    const noMessage   = form.get('noMessage')?.toString() === '1';
    const customMsg   = form.get('message')?.toString().trim() ?? '';
    const requesterMessage: string | null | undefined = noMessage ? null : (customMsg || undefined);
    if (!location) return fail(400, { lrError: 'חסר שם המיקום בבקשה' });

    try {
        if (decision === 'approve') {
            // ודא שקיימת רשומת שכונה (createNeighborhoodRequest מחזיר קיימת אם יש, או יוצר).
            // האישור בפועל נעשה בתוך finalizeLocationDecision כדי שיהיה מסלול אישור יחיד.
            // קואורדינטות: פין אם סומן, אחרת מרכז העיר, אחרת ברירת מחדל ירושלים
            const hasPin = Number.isFinite(latRaw) && Number.isFinite(lngRaw);
            const fallback = cityCenters[city] ?? cityCenters[location] ?? cityCenters['ירושלים'];
            await createNeighborhoodRequest({
                name:    location,
                city:    city || location,
                lat:     hasPin ? latRaw : fallback[0],
                lng:     hasPin ? lngRaw : fallback[1],
                user_id: requesterId || undefined,
            });
        }

        // תוצאה אחידה מכל מסלול אישור/דחייה: הודעת החלטה למבקש, סגירת פריטי הבקשה,
        // סנכרון רשומת השכונה הממתינה (אישור/דחייה), וסימון "טופל" על הודעת האדמין
        await finalizeLocationDecision({
            decision,
            location,
            city,
            requesterId: requesterId || undefined,
            adminMsgId:  msgId || undefined,
            requesterMessage,
        });

        return { lrSuccess: decision, lrLocation: location, lrSilent: noMessage };
    } catch (e) {
        console.warn('[profile] handleLocationRequest failed:', e);
        return fail(500, { lrError: 'שגיאה בטיפול בבקשה, נסה שוב' });
    }
}
