import { json } from '@sveltejs/kit';
import { getNeighborhoods } from '$lib/server/db';
import { chatNeighborhood } from '$lib/neighborhoodChat';
import type { RequestHandler } from './$types';

/**
 * אתר הטלוויזיה (הפלאגין YotzimLeherut, room.php) שואל כאן לפני שהוא פותח חדר צ'אט לשכונה:
 * האם השכונה קיימת (ברשימה, או שאושרה ע"י מנהל) ומה שמה הקבוע. תשובה ציבורית, בלי נתוני משתמשים.
 */
export const GET: RequestHandler = async ({ url }) => {
	const city = url.searchParams.get('city') ?? '';
	const neighborhood = url.searchParams.get('neighborhood') ?? '';
	if (!city.trim()) return json({ ok: false });
	// שכונה שמנהל אישר אינה ברשימה הקבועה, ולכן רק אז פונים לבסיס הנתונים. תקלה שם מחזירה שגיאה
	// (ולא "אין שכונה כזו"), כדי שהטלוויזיה תנסה שוב בכניסה הבאה.
	const room =
		chatNeighborhood(city, neighborhood) ??
		chatNeighborhood(city, neighborhood, await getNeighborhoods('approved'));
	return json(room ? { ok: true, ...room } : { ok: false });
};
