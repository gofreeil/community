import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getNeighborhoods } from '$lib/server/db';
import { chatKey, resolveChatNeighborhood } from '$lib/neighborhoodChat';
import {
	ChatExistsError,
	canManageChat,
	cleanImage,
	cleanTitle,
	createChat,
	ensureChatsAdmin,
	getChatRecord,
	legacyChats,
	listChatRecords,
	setChatStatus,
	updateChat,
	type ChatActor,
	type ChatRecord
} from '$lib/server/neighborhoodChats';

/** שורה במסך: רשומה, או צ'אט שנפתח לפני מסך הניהול ועוד אין לו רשומה (legacy). */
type Row = ChatRecord & { legacy: boolean };

async function approvedList() {
	return getNeighborhoods('approved').catch(() => []);
}

export const load: PageServerLoad = async (event) => {
	const actor = await ensureChatsAdmin(event);
	const [{ available, records }, approved] = await Promise.all([listChatRecords(), approvedList()]);

	// אדמין שכונתי רואה ומנהל רק את השכונה שלו; סופר-אדמין את כולן
	const rows: Row[] = records
		.filter((r) => canManageChat(actor, r.key, approved))
		.map((r) => ({ ...r, legacy: false }));
	for (const c of legacyChats(new Set(records.map((r) => r.key)))) {
		if (!canManageChat(actor, c.key, approved)) continue;
		rows.push({
			id: '',
			key: c.key,
			city: c.city,
			neighborhood: c.neighborhood,
			title: c.title,
			status: 'open',
			hasImage: false,
			openedBy: '',
			openedAt: '',
			updatedAt: '',
			log: [],
			legacy: true
		});
	}
	rows.sort((a, b) => Number(a.status === 'closed') - Number(b.status === 'closed') || a.title.localeCompare(b.title, 'he'));

	const mine = actor.role === 'neighborhood_admin' ? resolveChatNeighborhood(actor.city, actor.neighborhood, approved) : null;
	return { role: actor.role, available, mine, rows };
};

/** הרשומה שהפעולה מדברת עליה, אחרי בדיקת הרשאה. מחזיר שגיאה מוכנה כשלא מותר. */
async function targetOf(form: FormData, actor: ChatActor) {
	const id = String(form.get('id') ?? '');
	const current = id ? await getChatRecord(id) : null;
	if (!current) return { error: fail(404, { error: 'הצ\'אט לא נמצא' }) } as const;
	if (!canManageChat(actor, current.key, await approvedList())) {
		return { error: fail(403, { error: 'אין הרשאה לנהל את הצ\'אט של השכונה הזו' }) } as const;
	}
	return { current } as const;
}

export const actions: Actions = {
	/** פתיחת צ'אט חדש לשכונה (או שמירה של צ'אט שנפתח לפני מסך הניהול) */
	open: async (event) => {
		const actor = await ensureChatsAdmin(event);
		const form = await event.request.formData();
		const approved = await approvedList();
		const resolved = resolveChatNeighborhood(
			String(form.get('city') ?? ''),
			String(form.get('neighborhood') ?? ''),
			approved
		);
		if (!resolved) return fail(400, { error: 'השכונה לא נמצאה ברשימת השכונות' });
		if (!canManageChat(actor, chatKey(resolved.city, resolved.neighborhood), approved)) {
			return fail(403, { error: 'אפשר לפתוח צ\'אט רק לשכונה שלך' });
		}
		const image = cleanImage(form.get('image'));
		if (image === null) return fail(400, { error: 'התמונה לא תקינה או גדולה מדי' });
		const title = cleanTitle(form.get('title'), resolved.title);
		try {
			await createChat({ city: resolved.city, neighborhood: resolved.neighborhood, title, image }, actor);
		} catch (e) {
			if (e instanceof ChatExistsError) {
				return fail(409, {
					error: e.status === 'closed' ? 'לשכונה הזו יש צ\'אט סגור: אפשר לפתוח אותו מחדש ברשימה' : 'הצ\'אט של השכונה הזו כבר פתוח'
				});
			}
			console.error('[admin/chats] open failed:', e instanceof Error ? e.message : e);
			return fail(500, { error: 'הפתיחה נכשלה, נסו שוב' });
		}
		return { ok: true, message: `הצ'אט של ${title} נפתח` };
	},

	/** עריכת כותרת ותמונה */
	save: async (event) => {
		const actor = await ensureChatsAdmin(event);
		const form = await event.request.formData();
		const t = await targetOf(form, actor);
		if ('error' in t) return t.error;
		const title = cleanTitle(form.get('title'), t.current.title);
		let image: string | undefined;
		if (form.get('removeImage') === '1') {
			image = '';
		} else if (String(form.get('image') ?? '')) {
			const clean = cleanImage(form.get('image'));
			if (clean === null) return fail(400, { error: 'התמונה לא תקינה או גדולה מדי' });
			image = clean;
		}
		try {
			await updateChat(t.current, { title, image }, actor);
		} catch (e) {
			console.error('[admin/chats] save failed:', e instanceof Error ? e.message : e);
			return fail(500, { error: 'השמירה נכשלה, נסו שוב' });
		}
		return { ok: true, message: 'נשמר. החדר בטלוויזיה מתעדכן תוך כדקה, בכניסה הבאה אליו' };
	},

	/** סגירה: הכפתור נעלם מהאתר והטלוויזיה לא מכניסה לחדר */
	close: async (event) => {
		const actor = await ensureChatsAdmin(event);
		const t = await targetOf(await event.request.formData(), actor);
		if ('error' in t) return t.error;
		try {
			await setChatStatus(t.current, 'closed', actor);
		} catch (e) {
			console.error('[admin/chats] close failed:', e instanceof Error ? e.message : e);
			return fail(500, { error: 'הסגירה נכשלה, נסו שוב' });
		}
		return { ok: true, message: `הצ'אט של ${t.current.title} נסגר` };
	},

	reopen: async (event) => {
		const actor = await ensureChatsAdmin(event);
		const t = await targetOf(await event.request.formData(), actor);
		if ('error' in t) return t.error;
		try {
			await setChatStatus(t.current, 'open', actor);
		} catch (e) {
			console.error('[admin/chats] reopen failed:', e instanceof Error ? e.message : e);
			return fail(500, { error: 'הפתיחה מחדש נכשלה, נסו שוב' });
		}
		return { ok: true, message: `הצ'אט של ${t.current.title} נפתח מחדש` };
	}
};
