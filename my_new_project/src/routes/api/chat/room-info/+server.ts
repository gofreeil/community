import { json } from '@sveltejs/kit';
import { getNeighborhoods } from '$lib/server/db';
import { chatKey, chatNeighborhood } from '$lib/neighborhoodChat';
import { getChatImageByKey, getOpenChats } from '$lib/server/neighborhoodChats';
import type { RequestHandler } from './$types';

/**
 * אתר הטלוויזיה (הפלאגין YotzimLeherut, room.php) שואל כאן לפני שהוא פותח או מרענן חדר צ'אט
 * לשכונה: האם מנהל פתח כאן צ'אט לשכונה הזו (והיא קיימת ברשימה, או שאושרה ע"י מנהל), מה שמה
 * הקבוע, הכותרת שהמנהל הגדיר ותמונת החדר (data URI קטן, כשיש). תשובה ציבורית, בלי נתוני משתמשים.
 * שכונה שאין לה צ'אט פתוח: { ok: false }, והטלוויזיה לא פותחת לה חדר.
 */
export const GET: RequestHandler = async ({ url }) => {
	const city = url.searchParams.get('city') ?? '';
	const neighborhood = url.searchParams.get('neighborhood') ?? '';
	if (!city.trim()) return json({ ok: false });
	// תקלה בשליפה מחזירה שגיאה (ולא "אין צ'אט"), כדי שהטלוויזיה תנסה שוב בכניסה הבאה
	const open = await getOpenChats();
	// שכונה שמנהל אישר אינה ברשימה הקבועה, ולכן רק אז פונים לבסיס הנתונים
	const room =
		chatNeighborhood(city, neighborhood, null, open) ??
		chatNeighborhood(city, neighborhood, await getNeighborhoods('approved'), open);
	if (!room) return json({ ok: false });
	// בלי תמונה הצ'אט עובד: תקלה בשליפה שלה לא סוגרת את החדר
	const image = await getChatImageByKey(chatKey(room.city, room.neighborhood)).catch(() => '');
	return json({ ok: true, ...room, ...(image ? { image } : {}) });
};
