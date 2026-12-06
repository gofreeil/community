// ============================================================
// supportContact.ts - מספר הוואטסאפ של אדמין האתר (כפתור "נתקלת בבעיה?")
// ============================================================

import { cached } from './cache.js';
import { getAllSuperAdmins } from './db.js';

/** גיבוי כשאין סופר-אדמין עם טלפון תקין - המספר של בעל האתר (כמו בדפי הפרסום) */
const FALLBACK_WA = '972508750632';
const TTL = 10 * 60_000;

/** טלפון ישראלי נייד → ספרות בפורמט בינלאומי ל-wa.me (972XXXXXXXXX); '' אם לא תקין */
function toWaNumber(raw: string | null | undefined): string {
    let d = (raw ?? '').replace(/\D/g, '');
    if (d.startsWith('972')) d = d.slice(3);
    else if (d.startsWith('0')) d = d.slice(1);
    return /^5\d{8}$/.test(d) ? '972' + d : '';
}

/** מספר וואטסאפ לפנייה לאדמין: סופר-אדמין ראשון עם נייד תקין, אחרת מספר הגיבוי */
export async function getSupportWhatsapp(): Promise<string> {
    try {
        return await cached('support:wa', TTL, async () => {
            const admins = await getAllSuperAdmins();
            for (const a of admins) {
                const n = toWaNumber(a.phone);
                if (n) return n;
            }
            return FALLBACK_WA;
        });
    } catch {
        return FALLBACK_WA;
    }
}
