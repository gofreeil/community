// ============================================================
// inlineImage.ts - תמונות ששמורות כ-data:...;base64 בתוך רשומת Strapi
//
// הטבעת התמונות האלה בתוך הנתונים של כל דף היא מה ששרף את מכסת ה-Fast
// Origin Transfer של Vercel: אותם בייטים יצאו מהשרת מחדש בכל צפייה, בלי
// שום אפשרות לקאש (נמדד: 4.07MB מתוך 4.44MB בדף הבית, כל תמונה פעמיים -
// ב-HTML ובנתוני ההידרציה). במקום זה מגישים אותן מנתיב ייעודי עם קאש ארוך.
//
// שים לב: נתיב שמגיש תמונה כזו חייב לעקוף את שרשרת ה-auth ב-hooks.server -
// @auth/sveltekit מוסיף Set-Cookie לכל תשובה, ו-Vercel לעולם לא שומר בקאש
// תשובה שנושאת עוגייה (ראה PUBLIC_IMAGE_PATH שם).
// ============================================================

/**
 * חותם תוכן קצר, לשימוש כ-?v= בכתובת התמונה: כך הכתובת ייחודית לתמונה
 * הזו, ומתחלפת ברגע שהתמונה מוחלפת - מה שמאפשר קאש immutable בלי חשש
 * להצגת תמונה ישנה.
 *
 * זול בכוונה - אורך + ראש ה-base64 (שמקודד את כותרת הקובץ ואת הפיקסלים
 * הראשונים), בלי לגבב מגה-בייטים בכל מילוי cache. תמונה מוחלפת משנה
 * כמעט תמיד גם את האורך וגם את הכותרת.
 */
export function imageStamp(...images: string[]): string {
    let h = 0;
    for (const img of images) {
        const probe = `${img.length}:${img.slice(28, 60)}`;
        for (let i = 0; i < probe.length; i++) {
            h = (Math.imul(h, 31) + probe.charCodeAt(i)) | 0;
        }
    }
    return (h >>> 0).toString(36);
}

/**
 * תמונה מכתובת חיצונית כ-data URI (png/jpeg/webp בלבד). ריק כשהשליפה
 * נכשלה או כשה-base64 עובר את maxBytes - הקורא מחליט מה עושים בלעדיה.
 * לשלוף רק ממקור ידוע (החנות): כתובת שרירותית מקלט דפדפן = SSRF.
 */
export async function fetchAsDataUri(url: string, maxBytes: number): Promise<string> {
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return '';
        const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
        if (!/^image\/(png|jpe?g|webp)$/.test(type)) return '';
        const buf = Buffer.from(await res.arrayBuffer());
        const b64 = buf.toString('base64');
        if (b64.length > maxBytes) return '';
        return `data:${type === 'image/jpg' ? 'image/jpeg' : type};base64,${b64}`;
    } catch {
        return '';
    }
}

/**
 * מפרק data:image/...;base64 לבייטים. null לכל ערך שאינו data URI של תמונה.
 *
 * הסינון ל-image/ בלבד אינו קוסמטי: הטיפוס נלקח מהנתונים ונשלח ככותרת
 * content-type, והתמונה מוגשת מכתובת שאפשר *לנווט* אליה (בשונה מ-data URI
 * שיושב בתוך <img> ואינו ניתן לניווט). בלי הסינון, פרסומת שהוזרק לשדה
 * התמונה שלה data:text/html הייתה הופכת למסמך HTML שרץ בדומיין של האתר.
 */
export function decodeDataImage(raw: string | undefined | null): { mime: string; bytes: ArrayBuffer } | null {
    const m = /^data:(image\/[\w+.-]+);base64,(.*)$/s.exec(raw ?? '');
    if (!m) return null;
    try {
        const buf = Buffer.from(m[2], 'base64');
        // slice ולא buf.buffer עצמו: Buffer יושב על מאגר משותף של Node, והחזרתו
        // כמות שהיא הייתה חושפת בייטים של הקצאות אחרות שסביבו
        return {
            mime: m[1],
            bytes: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
        };
    } catch {
        return null;
    }
}

/** תשובת תמונה שאפשר לשמור בקאש לנצח - הכתובת עצמה נושאת חותם תוכן */
export function immutableImageResponse(img: { mime: string; bytes: ArrayBuffer }): Response {
    return new Response(img.bytes, {
        headers: {
            'content-type': img.mime,
            'content-length': String(img.bytes.byteLength),
            'cache-control': 'public, max-age=31536000, s-maxage=31536000, immutable',
            // nosniff: הדפדפן לא ינחש טיפוס אחר מהתוכן.
            // CSP+sandbox: מנטרל הרצת סקריפט גם ב-SVG, שהוא תמונה לכל דבר
            // אבל יודע להריץ קוד כשמנווטים אליו ישירות.
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; sandbox",
        },
    });
}

/**
 * המקור (Strapi) לא ענה בזמן. 503 ולא זריקה: זריקה הופכת ל-500 + התראת
 * "תקלת שרת" לכל תמונה בדף. no-store - שה-CDN לא ישמור את הכישלון, והטעינה
 * הבאה תנסה שוב.
 */
export function imageUnavailableResponse(where: string, e: unknown): Response {
    console.warn(`[${where}] image source unavailable:`, e instanceof Error ? e.message : e);
    return new Response(null, {
        status: 503,
        headers: { 'cache-control': 'no-store', 'retry-after': '30' },
    });
}

/** מודעה בפינת האבדות: extra_fields.image ככתובת (נתיב הקדימון של הפריט) ולא כ-base64 */
export function withImageUrl<T extends { id: string; extra_fields: string | null }>(item: T): T {
    if (!item.extra_fields?.includes('data:image')) return item;
    try {
        const ef = JSON.parse(item.extra_fields) as Record<string, unknown>;
        if (typeof ef.image !== 'string' || !ef.image.startsWith('data:')) return item;
        ef.image = `/api/items/${item.id}/og.jpg?v=${imageStamp(ef.image)}`;
        return { ...item, extra_fields: JSON.stringify(ef) };
    } catch {
        return item;
    }
}

/**
 * אירוע מאושר כפי שהוא יוצא לכל גולש: התמונה ככתובת ולא כ-base64, ובלי מזהי
 * היוצרים (credentials_<אימייל>), שאף מסך ציבורי לא משתמש בהם.
 */
export function publicEvent<T extends { id: string; image: string; creator_id: string; submitted_by_id: string }>(e: T): T {
    const image = e.image.startsWith('data:') ? `/api/event-image/${e.id}?v=${imageStamp(e.image)}` : e.image;
    return { ...e, image, creator_id: '', submitted_by_id: '' };
}

/**
 * מרוקן תמונות מוטבעות (ערכי data: ברמה העליונה של extra_fields) מרשומת פריט -
 * לדפים שמציגים את הפריט ברשימה בלי התמונות (למשל "הפרסומים שלי" בפרופיל,
 * שקורא מ-extra_fields רק את deleted_at). נמדד: 460KB של map_image/logo
 * בכל טעינת פרופיל בלי שום שימוש.
 */
export function stripInlineImages<T extends { extra_fields: string | null }>(item: T): T {
    if (!item.extra_fields || !item.extra_fields.includes('data:')) return item;
    try {
        const ef = JSON.parse(item.extra_fields) as Record<string, unknown>;
        let changed = false;
        for (const k of Object.keys(ef)) {
            if (typeof ef[k] === 'string' && (ef[k] as string).startsWith('data:')) { ef[k] = ''; changed = true; }
        }
        return changed ? { ...item, extra_fields: JSON.stringify(ef) } : item;
    } catch {
        return item;
    }
}
