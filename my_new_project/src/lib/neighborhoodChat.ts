/**
 * צ'אט שכונתי חי.
 *
 * כל שכונה = ערוץ אחד באתר הטלוויזיה (tv.gofreeil.com) = חדר Chat2 אחד וקבוע, כמו קבוצת
 * וואטסאפ, בלי קשר לשידור. מזהה החדר הוא מזהה המשתמש (הערוץ) של השכונה שם: room_users_id.
 *
 * שלב ניסוי: החדר מוצג ב-iframe שנטען רק בלחיצה (דף הצ'אט כבד: עשרות קבצי סקריפט ועיצוב),
 * ורק בשכונות שברשימה. שכונה שאינה ברשימה ממשיכה להציג את הדוגמה עם "בקרוב".
 *
 * בהרחבה לכל השכונות הרשימה עוברת ל-Strapi (שדה על השכונה, שנוצר אוטומטית) ולא נשארת בקוד,
 * והמסגרת מוחלפת בממשק של האתר שקורא וכותב דרך ה-API של Chat2.
 */

import { canonicalCity, effectiveNeighborhoods, normalizeNeighborhoodName } from '$lib/neighborhoodsData';

/** שכונה בצורתה הקבועה: לפיה נשמר החדר באתר הטלוויזיה, ו-title מוצג כשם החדר. */
export interface ChatNeighborhood {
	city: string;
	neighborhood: string;
	title: string;
}

/**
 * השכונה כפי שהיא ברשימה (כולל שכונות שאושרו ע"י מנהל), או null כשאינה בה.
 * שמות שונים לאותה שכונה ("תל אביב" / "תל אביב יפו", עם או בלי "שכונת") מגיעים לאותו חדר.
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
	if (!match) return null;
	const title = match === 'מרכז' && list.length === 1 ? canonCity : `${match}, ${canonCity}`;
	return { city: canonCity, neighborhood: match, title };
}

export interface NeighborhoodChatRoom {
	city: string;
	neighborhood: string;
	/** מזהה הערוץ של השכונה באתר הטלוויזיה */
	roomUsersId: number;
}

export const NEIGHBORHOOD_CHAT_ROOMS: NeighborhoodChatRoom[] = [
	// ניסוי ראשון: הערוץ "ועדי שכונות יוצאים לחירות" משמש כחדר של קרית משה.
	// חדר אחד לכל ערוץ, ולכן כל שכונה נוספת צריכה ערוץ משלה.
	{ city: 'ירושלים', neighborhood: 'קרית משה', roomUsersId: 24 }
];

const TV_ORIGIN = 'https://tv.gofreeil.com';

/** מזהה החדר של השכונה, או null כשעדיין אין לה צ'אט חי. */
export function chatRoomIdFor(city: string, neighborhood: string): number | null {
	const room = NEIGHBORHOOD_CHAT_ROOMS.find((r) => r.city === city && r.neighborhood === neighborhood);
	return room ? room.roomUsersId : null;
}

/**
 * דף החדר עצמו, בלי התפריטים של אתר הטלוויזיה.
 * live_transmitions_history_id=0: החדר הקבוע של הערוץ (לא של שידור), וחוסך הפניה אחת.
 * darkMode: הדף שקוף, והטקסט הבהיר מתאים לרקע הכהה שלנו. noFade: הודעות לא דוהות.
 */
export function chatRoomUrl(roomUsersId: number): string {
	const query = new URLSearchParams({
		room_users_id: String(roomUsersId),
		iframe: '1',
		live_transmitions_history_id: '0',
		darkMode: '1',
		noFade: '1'
	});
	return `${TV_ORIGIN}/plugin/Chat2/?${query}`;
}

/**
 * הכניסה לחדר למי שמחובר כאן: עוברת דרך "כניסה עם יוצאים לחירות" של אתר הטלוויזיה
 * (/sso/external אצלנו), כך שהשכן מגיע לצ'אט כבר מחובר, וחשבון נפתח לו שם אם אין, בלי להקליד כלום.
 * keepSession=1: מי שכבר מחובר באתר הטלוויזיה (לכל חשבון) מגיע ישר לצ'אט, בלי להחליף חשבון
 * ובלי לחבר את החשבון ההוא לזהות שלו כאן (בדפדפן משותף או כשעוברים בין חשבונות).
 * לא לאורח: הוא היה מגיע למסך הכניסה שלנו בתוך המסגרת.
 */
export function chatEntryUrl(roomUsersId: number): string {
	const query = new URLSearchParams({ keepSession: '1', redirectUri: chatRoomUrl(roomUsersId) });
	return `${TV_ORIGIN}/plugin/YotzimLeherut/login.php?${query}`;
}
