// ============================================================
// strapiLimits - חיתוך ערכים ארוכים לפני כתיבה ל-Strapi (ולא 500 גנרי)
// ------------------------------------------------------------
// כל כתיבה לבאקאנד עוברת דרך strapiPost / strapiPut / updateStrapiUpUser
// (strapiClient.ts), ושם נקראת fitForStrapi. כך שדה אחד ארוך מדי (כתובת,
// איש קשר, טלפון עם טקסט מודבק...) כבר לא מפיל את שמירת הפריט, ההרשמה או
// עדכון הפרופיל: הערך מותאם, השאר נשמר, וההתאמה נרשמת ביומן.
//
// הטבלה strapiLimits.table.ts נוצרת מסכמות הבאקאנד:
//   node scripts/gen-strapi-limits.mjs
// אוסף שאינו בטבלה (או עמודה חדשה שטרם נוצרה) פשוט לא מוגן - לא נשבר.
// ============================================================
import { STRAPI_STRING_COLUMNS } from './strapiLimits.table';
import { fitByKey, summarizeFields } from '../fieldLimits';

/** "/api/items/abc123?x=1" → "items" */
function collectionOf(path: string): string | null {
    return path.match(/^\/api\/([a-z0-9-]+)/i)?.[1]?.toLowerCase() ?? null;
}

/**
 * מחזיר עותק של גוף הבקשה עם ערכי string ארוכים מותאמים לעמודה, ואת רשימת
 * המפתחות שהותאמו. הגוף המקורי לא משתנה.
 * content-types נשלחים כ-{ data: {...} }; users-permissions כאובייקט שטוח.
 */
export function fitForStrapi(path: string, body: unknown): { body: unknown; changed: string[] } {
    const cols = STRAPI_STRING_COLUMNS[collectionOf(path) ?? ''];
    if (!cols || !body || typeof body !== 'object') return { body, changed: [] };

    const root = body as Record<string, unknown>;
    const wrapped = root.data && typeof root.data === 'object' && !Array.isArray(root.data);
    const fields = (wrapped ? root.data : root) as Record<string, unknown>;

    const changed: string[] = [];
    let copy: Record<string, unknown> | null = null;
    for (const [key, max] of Object.entries(cols)) {
        const v = fields[key];
        if (typeof v !== 'string' || v.length <= max) continue;
        copy ??= { ...fields };
        const fitted = fitByKey(key, v, max);
        copy[key] = fitted;
        changed.push(`${key} (${v.length}→${fitted.length})`);
    }
    if (!copy) return { body, changed };
    return { body: wrapped ? { ...root, data: copy } : copy, changed };
}

/** סיכום בטוח ליומן של מה נשלח (אורכי שדות בלבד, בלי תוכן אישי) */
export function summarizeBody(body: unknown): string {
    if (!body || typeof body !== 'object') return '-';
    const root = body as Record<string, unknown>;
    const fields = root.data && typeof root.data === 'object' ? root.data : root;
    try {
        return JSON.stringify(summarizeFields(fields));
    } catch {
        return '-';
    }
}
