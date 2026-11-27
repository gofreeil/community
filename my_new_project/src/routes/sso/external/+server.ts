import { redirect, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getOrCreateStrapiJwt } from '$lib/server/strapiJwt';
import { getStrapiMe, requestExternalSsoCode } from '$lib/server/strapiClient';

/**
 * "כניסה עם יוצאים לחירות" לאתר חיצוני (חירות TV), שלא תלוי בדומיין ובעוגייה המשותפת.
 *   GET /sso/external?client=tv&redirect_uri=<כתובת החזרה>&state=<אקראי של האתר הקורא>
 *
 * מחובר → הבאקאנד מנפיק קוד חד-פעמי (רק לכתובת חזרה מורשית) ומחזירים אליה עם code ו-state.
 * לא מחובר → מסך הכניסה/הרשמה, וחזרה לכאן.
 *
 * (גשר העוגייה לאתרים תחת gofreeil.com נשאר ב-/sso.)
 */
export const GET: RequestHandler = async ({ locals, url }) => {
	const client = url.searchParams.get('client') ?? '';
	const redirectUri = url.searchParams.get('redirect_uri') ?? '';
	const state = url.searchParams.get('state') ?? '';

	let target: URL | null = null;
	try {
		target = new URL(redirectUri);
	} catch {
		target = null;
	}
	if (
		!/^[a-z0-9]{1,20}$/.test(client) ||
		target?.protocol !== 'https:' ||
		redirectUri.length > 200 ||
		!/^[A-Za-z0-9_-]{16,64}$/.test(state)
	) {
		throw error(400, 'בקשת כניסה לא תקינה');
	}

	let session: Awaited<ReturnType<typeof locals.auth>> = null;
	try {
		session = await locals.auth();
	} catch {
		session = null;
	}

	if (!session?.user) {
		const back = `/sso/external?${new URLSearchParams({ client, redirect_uri: redirectUri, state })}`;
		throw redirect(302, `/login?redirect=${encodeURIComponent(back)}&via=${encodeURIComponent(target.hostname)}`);
	}

	const user = session.user as { strapiJwt?: string; email?: string | null; id?: string | null };

	// כמו ב-/sso: הטוקן שבסשן רק אם הוא עדיין תקף; אחרת מנפיקים חדש לפי הזהות שבסשן
	let jwt = user.strapiJwt;
	if (jwt && !(await getStrapiMe(jwt))) jwt = undefined;
	if (!jwt && user.email) {
		const stableId = user.id || `credentials_${user.email.trim().toLowerCase()}`;
		jwt = (await getOrCreateStrapiJwt(user.email, stableId).catch(() => null)) ?? undefined;
	}
	if (!jwt) throw error(503, 'לא הצלחנו לאמת אתכם כרגע. נסו שוב בעוד רגע.');

	const result = await requestExternalSsoCode(jwt, client, redirectUri);
	if (!result.ok) {
		if (result.status === 400) throw error(400, 'כתובת החזרה אינה מורשית');
		if (result.status === 403) throw error(403, 'אין אפשרות להתחבר עם החשבון הזה');
		throw error(503, 'לא הצלחנו להשלים את הכניסה. נסו שוב בעוד רגע.');
	}

	const back = new URL(result.redirectUri); // הכתובת שהבאקאנד אישר
	back.searchParams.set('code', result.code);
	back.searchParams.set('state', state);
	throw redirect(302, back.toString());
};
