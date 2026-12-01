import { json } from '@sveltejs/kit';
import { getOpenChats } from '$lib/server/neighborhoodChats';
import type { RequestHandler } from './$types';

/**
 * רשימת הצ'אטים הפתוחים (עיר, שכונה, כותרת): פאנל הפיקוח באתר הטלוויזיה (הפלאגין YotzimLeherut, rooms.php)
 * משווה אותה לחדרים שקיימים שם. תשובה ציבורית, בלי תמונות ובלי נתוני משתמשים או מנהלים.
 */
export const GET: RequestHandler = async () => {
	const open = await getOpenChats();
	return json(
		{ ok: true, chats: open.map((c) => ({ city: c.city, neighborhood: c.neighborhood, title: c.title })) },
		{ headers: { 'Cache-Control': 'public, max-age=30' } }
	);
};
