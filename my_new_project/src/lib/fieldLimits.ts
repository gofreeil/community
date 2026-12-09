// ============================================================
// fieldLimits - התאמת ערך לאורך שהמאגר מקבל, במקום לחסום את המשתמש
// ------------------------------------------------------------
// עמודת `string` ב-Strapi היא varchar(255); `text` ו-`json` ללא הגבלה. ערך
// ארוך יותר לא נדחה בצורה מסודרת: מסד הנתונים נכשל, Strapi מחזיר 500 גנרי,
// והרשומה כולה לא נשמרת בגלל שדה אחד (כך נפל טופס "הוסף עסק" באינדקס
// ב-9.12.2026: קישור וואטסאפ עם טקסט מודבק של 480 תווים).
//
// עיקרון "טפסים סלחניים": רשומה שלמה חשובה משדה אחד, ולכן לא חוסמים.
// מתאימים את הערך ושומרים:
//   • קישור: מחלצים את כתובת ה-URL מתוך הטקסט המודבק; אם עדיין ארוכה - בלי
//     פרמטרי השאילתה; אם גם זה ארוך מדי - הקישור לא נשמר ושאר הרשומה כן.
//   • טלפון: אם הודבק טקסט - מחלצים את המספר.
//   • טקסט רגיל: נחתך לאורך המותר.
// הקובץ משותף ללקוח ולשרת (ללא תלות בסביבה).
// ============================================================

/** אורך עמודת string ב-Strapi */
export const STRING_MAX = 255;

/** טקסט רגיל: חיתוך לאורך המותר (אחרי הסרת רווחים בקצוות) */
export function fitText(value: unknown, max: number = STRING_MAX): string {
    const s = String(value ?? '').trim();
    return s.length <= max ? s : s.slice(0, max).trimEnd();
}

/**
 * קישור: מי שהדביק הודעה שלמה במקום כתובת מקבל את הכתובת עצמה.
 * מחזיר '' כשאין דרך להכניס אותו לעמודה - הקורא ממשיך לשמור את השאר.
 */
export function fitLink(value: unknown, max: number = STRING_MAX): string {
    const s = String(value ?? '').trim();
    if (s.length <= max) return s;
    let url = s.match(/https?:\/\/\S+/i)?.[0] ?? '';
    if (url.length > max) url = url.split(/[?#]/)[0];
    return url.length > 0 && url.length <= max ? url : '';
}

/** טלפון: מספר שהודבק בתוך טקסט נשלף ממנו; אחרת חיתוך רגיל */
export function fitPhone(value: unknown, max: number = STRING_MAX): string {
    const s = String(value ?? '').trim();
    if (s.length <= max) return s;
    const num = s.match(/\+?\d[\d\s\-().]{5,}\d/)?.[0] ?? '';
    return num && num.length <= max ? num.trim() : fitText(s, max);
}

/** מפתחות שמחזיקים בדרך כלל קישור / טלפון - לבחירת אסטרטגיית ההתאמה */
const LINK_KEY = /(^|_)(url|link|website|site|whatsapp|facebook|instagram|youtube|tiktok|linkedin|video)(_|$)/i;
const PHONE_KEY = /(^|_)(phone|tel|mobile|cell)(_|$)/i;

/** מתאים ערך אחד לפי סוג השדה (נגזר משם המפתח) */
export function fitByKey(key: string, value: string, max: number = STRING_MAX): string {
    if (LINK_KEY.test(key)) return fitLink(value, max);
    if (PHONE_KEY.test(key)) return fitPhone(value, max);
    return fitText(value, max);
}

/**
 * סיכום מה נשלח, בלי תוכן אישי: מפתח → אורך (מחרוזות), או סוג (שאר הערכים).
 * לשימוש ביומני שרת כשכתיבה נכשלת.
 */
export function summarizeFields(obj: unknown): Record<string, number | string> {
    const out: Record<string, number | string> = {};
    if (!obj || typeof obj !== 'object') return out;
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (typeof v === 'string') out[k] = v.length;
        else if (v === null || v === undefined) out[k] = 'null';
        else if (Array.isArray(v)) out[k] = `array[${v.length}]`;
        else if (typeof v === 'object') out[k] = `object{${Object.keys(v as object).length}}`;
        else out[k] = typeof v;
    }
    return out;
}
