import { error } from '@sveltejs/kit';
import { getChatImageById } from '$lib/server/neighborhoodChats';
import type { RequestHandler } from './$types';

/**
 * תמונת הצ'אט לתצוגה מקדימה במסך הניהול. נתיב נפרד ולא בתוך נתוני הדף, כדי שנתוני הדף יישארו קלים
 * (תמונה מוטבעת בנתוני דף מנפחת אותם). התמונה ציבורית ממילא: היא מוצגת בחדר בטלוויזיה.
 */
export const GET: RequestHandler = async ({ params }) => {
	if (!/^[A-Za-z0-9]{8,40}$/.test(params.id)) throw error(404, 'Not found');
	const image = await getChatImageById(params.id);
	const m = image.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
	if (!m) throw error(404, 'Not found');
	return new Response(Buffer.from(m[2], 'base64'), {
		headers: {
			'Content-Type': m[1],
			// ?v=<updatedAt> במסך הניהול משנה את הכתובת בכל עריכה, ולכן אפשר לשמור זמן רב
			'Cache-Control': 'public, max-age=86400',
			'X-Content-Type-Options': 'nosniff'
		}
	});
};
