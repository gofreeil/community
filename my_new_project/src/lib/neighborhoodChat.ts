/**
 * צ'אט שכונתי חי.
 *
 * כל שכונה = ערוץ אחד באתר הטלוויזיה (tv.gofreeil.com) = חדר Chat2 אחד וקבוע, כמו קבוצת
 * וואטסאפ, בלי קשר לשידור. אין כאן רשימת חדרים: האתר שולח לטלוויזיה את העיר והשכונה
 * (room.php בפלאגין YotzimLeherut), והיא פותחת את החדר, ובכניסה הראשונה גם את הערוץ שלו,
 * אחרי שאישרה את השכונה מול /api/chat/room-info כאן.
 *
 * החדר מוצג ב-iframe שנטען רק בלחיצה (דף הצ'אט כבד: עשרות קבצי סקריפט ועיצוב).
 */

import { canonicalCity, effectiveNeighborhoods, normalizeNeighborhoodName } from '$lib/neighborhoodsData';

/** שכונה בצורתה הקבועה: לפיה נשמר החדר באתר הטלוויזיה, ו-title מוצג כשם החדר. */
export interface ChatNeighborhood {
	city: string;
	neighborhood: string;
	title: string;
}

/**
 * השכונות שהצ'אט שלהן פתוח, "עיר|שכונה". כרגע ניסוי בקרית משה בלבד (החלטת המשתמש, 30.11.2026):
 * לשאר אין כפתור באתר, והטלוויזיה לא פותחת להן חדר (/api/chat/room-info עונה שאין).
 * פתיחה לכל הארץ = מחיקת הרשימה והבדיקה מולה.
 */
const OPEN_CHATS = ['ירושלים|קרית משה'];

/**
 * השכונה כפי שהיא ברשימה (כולל שכונות שאושרו ע"י מנהל), או null כשאינה בה או שהצ'אט שלה
 * עוד לא פתוח. שמות שונים לאותה שכונה ("תל אביב" / "תל אביב יפו", עם או בלי "שכונת") מגיעים לאותו חדר.
 */
export function chatNeighborhood(
	city: string | null | undefined,
	neighborhood: string | null | undefined,
	approved?: ReadonlyArray<{ name: string; city: string }> | null
): ChatNeighborhood | null {
	const canonCity = canonicalCity(city);
	if (!canonCity) return null;
	const list = effectiveNeighborhoods(canonCity, approved);
	// ביישוב עם שכונה אחת בלבד, מי שלא ציין שכונה שייך אליה
	const wanted =
		normalizeNeighborhoodName(neighborhood) ||
		(list.length === 1 ? normalizeNeighborhoodName(list[0]) : '');
	const match = wanted ? list.find((n) => normalizeNeighborhoodName(n) === wanted) : undefined;
	if (!match || !OPEN_CHATS.includes(`${canonCity}|${match}`)) return null;
	const title = match === 'מרכז' && list.length === 1 ? canonCity : `${match}, ${canonCity}`;
	return { city: canonCity, neighborhood: match, title };
}

const TV_ORIGIN = 'https://tv.gofreeil.com';

/**
 * הכניסה לחדר של שכונה. מי שלא מחובר בטלוויזיה עובר "כניסה עם יוצאים לחירות" (/sso/external
 * אצלנו) ומגיע לצ'אט מחובר, וחשבון נפתח לו שם אם אין, בלי להקליד כלום. מי שכבר מחובר שם
 * (לכל חשבון) ממשיך בחשבון שלו, בלי החלפה ובלי חיבור לזהות שלו כאן.
 * לא לאורח: הוא היה מגיע למסך הכניסה שלנו בתוך המסגרת.
 * lang: שפת האתר, לפיה הטלוויזיה מעצבת את החדר (כיוון וכיתוב בשדה הכתיבה).
 */
export function chatEntryUrl(room: ChatNeighborhood, lang: 'he' | 'en' = 'he'): string {
	const query = new URLSearchParams({ city: room.city, neighborhood: room.neighborhood, lang });
	return `${TV_ORIGIN}/plugin/YotzimLeherut/room.php?${query}`;
}
