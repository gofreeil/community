/**
 * צ'אט שכונתי חי.
 *
 * כל שכונה = ערוץ אחד באתר הטלוויזיה (tv.gofreeil.com) = חדר Chat2 אחד וקבוע, כמו קבוצת
 * וואטסאפ, בלי קשר לשידור. אין כאן רשימת חדרים קבועה: מנהל פותח צ'אט לשכונה במסך הניהול
 * (/admin/chats), ומגדיר לו כותרת ותמונה. האתר שולח לטלוויזיה את העיר והשכונה
 * (room.php בפלאגין YotzimLeherut), והיא פותחת את החדר, ובכניסה הראשונה גם את הערוץ שלו,
 * אחרי שאישרה מול /api/chat/room-info שמנהל פתח את הצ'אט של השכונה הזו.
 * תושב שנכנס לא יוצר חדר: שכונה שאף מנהל לא פתח לה צ'אט אין לה כפתור, והטלוויזיה לא פותחת לה חדר.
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

/** צ'אט פתוח, עם המפתח שלו ("עיר|שכונה" בשמות הקבועים). זה מה שנשלח לדפדפן, בלי תמונה. */
export interface OpenChat extends ChatNeighborhood {
	key: string;
}

/**
 * צ'אטים שנפתחו לפני שהיה מסך ניהול (החלטת המשתמש, 30.11.2026: ניסוי בקרית משה). נחשבים פתוחים
 * כל עוד אין להם רשומה במסך הניהול; מרגע שיש (פתוחה או סגורה) הרשומה קובעת.
 */
export const LEGACY_OPEN_CHATS = ['ירושלים|קרית משה'];

export function chatKey(city: string, neighborhood: string): string {
	return `${city}|${neighborhood}`;
}

/**
 * השכונה כפי שהיא ברשימה (כולל שכונות שאושרו ע"י מנהל), בשמה הקבוע, עם הכותרת שמתקבלת ממנה
 * כברירת מחדל; או null כשאינה ברשימה. שמות שונים לאותה שכונה ("תל אביב" / "תל אביב יפו",
 * עם או בלי "שכונת") מגיעים לאותו מפתח.
 */
export function resolveChatNeighborhood(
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
	if (!match) return null;
	const title = match === 'מרכז' && list.length === 1 ? canonCity : `${match}, ${canonCity}`;
	return { city: canonCity, neighborhood: match, title };
}

/**
 * הצ'אט הפתוח של השכונה, או null כשאינה ברשימה או שאף מנהל לא פתח לה צ'אט (או שסגר אותו).
 * הכותרת היא זו שהמנהל הגדיר.
 */
export function chatNeighborhood(
	city: string | null | undefined,
	neighborhood: string | null | undefined,
	approved?: ReadonlyArray<{ name: string; city: string }> | null,
	open?: ReadonlyArray<OpenChat> | null
): ChatNeighborhood | null {
	const resolved = resolveChatNeighborhood(city, neighborhood, approved);
	if (!resolved) return null;
	const chat = open?.find((c) => c.key === chatKey(resolved.city, resolved.neighborhood));
	if (!chat) return null;
	return { city: resolved.city, neighborhood: resolved.neighborhood, title: chat.title || resolved.title };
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
