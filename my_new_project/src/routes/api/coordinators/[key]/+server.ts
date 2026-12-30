import type { RequestHandler } from './$types';
import { getAllUsers } from '$lib/server/db';
import { publicUserKey } from '$lib/server/userAvatar';
import { decodeDataImage, immutableImageResponse, imageUnavailableResponse } from '$lib/server/inlineImage';

/**
 * תמונת הפרופיל של רכז/ת, לרשימה הציבורית של /api/coordinators (אתר ועדי השכונות).
 * המפתח הוא publicUserKey ולא מזהה המשתמש: המזהה מכיל לפעמים את כתובת האימייל.
 */
export const GET: RequestHandler = async ({ params }) => {
    let users;
    try {
        users = await getAllUsers();
    } catch (e) {
        return imageUnavailableResponse('coordinator-avatar', e);
    }
    const u = users.find((x) => (x.coordinator_of?.length ?? 0) > 0 && publicUserKey(x.id) === params.key);
    const img = decodeDataImage(u?.avatar_url);
    return img ? immutableImageResponse(img) : new Response(null, { status: 404 });
};
