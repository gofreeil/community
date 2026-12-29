// שם כניסה (username) שנוצר אוטומטית אינו שם של אדם: הוא נראה כמו תקלה וחושף את תחילת כתובת המייל.
// אותה לוגיקה באתר פנויים פנויות: singles/src/lib/server/strapiAuth.ts

const localPart = (email: string | null | undefined): string => (email ?? '').split('@')[0].trim().toLowerCase();
const base = (local: string): string => local.replace(/[^a-z0-9_]/g, '_').slice(0, 24);

/** מזהה ספק (google_1164…), או תחילת האימייל עם סיומת אקראית: 4 ספרות / 6 תווי hex (dana1000_9606, dana1000_a1b2c3) */
export function isGeneratedUsername(name: string | null | undefined, email: string | null | undefined): boolean {
    const n = (name ?? '').trim().toLowerCase();
    if (/^[a-z][a-z0-9]*[_-]\d{5,}$/.test(n)) return true;
    const b = base(localPart(email));
    return !!b && n.startsWith(b + '_') && /^(\d{4}|(?=.*\d)[0-9a-f]{6})$/.test(n.slice(b.length + 1));
}

/** השם כפי שהוא, או '' כשהוא נוצר אוטומטית */
export function realName(name: string | null | undefined, email: string | null | undefined): string {
    return isGeneratedUsername(name, email) ? '' : (name ?? '').trim();
}

/** שם שאפשר להציג לכולם על כרטיס: יש בו אותיות, והוא לא נראה כמו שם משתמש (dana88, dana_k), מייל או טלפון. זהה ל-singles/src/lib/singlesFields.ts */
export function isDisplayName(name: string): boolean {
    if (!/\p{L}/u.test(name) || name.includes('@')) return false;
    return /[א-ת]/.test(name) || !/[\d_]/.test(name);
}

/** שם שמותר למלא מראש בטופס פומבי: בלי שם אוטומטי, כתובת מייל או תחילת המייל. עדיף שדה ריק */
export function publicName(name: string | null | undefined, email: string | null | undefined): string {
    const n = realName(name, email);
    return !isDisplayName(n) || base(n.toLowerCase()) === base(localPart(email)) ? '' : n;
}
