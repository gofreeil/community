import { json } from '@sveltejs/kit';
import { getSupportWhatsapp } from '$lib/server/supportContact';
import type { RequestHandler } from './$types';

/**
 * מספר הוואטסאפ של אדמין הרשת (כפתור "נתקלת בבעיה?" בדפי הכניסה של כל האתרים).
 * מקור אחד: סופר-אדמין ראשון עם נייד תקין, אחרת מספר בעל האתר. אתרי הרשת קוראים
 * את זה מהשרת שלהם (עם גיבוי קבוע), כך שאין צורך לפרוס מחדש כשהמספר מתחלף.
 */
export const GET: RequestHandler = async ({ setHeaders }) => {
    setHeaders({ 'cache-control': 'public, max-age=300, s-maxage=600' });
    return json({ wa: await getSupportWhatsapp() });
};
