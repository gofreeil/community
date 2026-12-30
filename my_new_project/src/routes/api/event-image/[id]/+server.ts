import type { RequestHandler } from './$types';
import { getEventById } from '$lib/server/db';
import { decodeDataImage, immutableImageResponse, imageUnavailableResponse } from '$lib/server/inlineImage';

/**
 * תמונת אירוע מאושר, במקום base64 מוטבע בנתוני דף הבית ולוח האירועים.
 * הכתובת נושאת ?v=<חותם תוכן> (publicEvent), ולכן הקאש immutable. ראה inlineImage.ts.
 */
export const GET: RequestHandler = async ({ params }) => {
    let event;
    try {
        event = await getEventById(params.id);
    } catch (e) {
        return imageUnavailableResponse('event-image', e);
    }
    const img = event?.status === 'approved' ? decodeDataImage(event.image) : null;
    return img ? immutableImageResponse(img) : new Response(null, { status: 404 });
};
