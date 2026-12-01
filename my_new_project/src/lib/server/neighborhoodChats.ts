/**
 * צ'אטים שכונתיים שמנהל פתח (Strapi: neighborhood-chat).
 *
 * הרשומה היא מקור האמת של "איזה צ'אט קיים, איך קוראים לו ואיזו תמונה יש לו". הטלוויזיה שואלת
 * את /api/chat/room-info (שקורא מכאן) לפני שהיא פותחת או מרעננת חדר, והכפתור בדף הבית נבנה
 * מהרשימה (getOpenChats). תושב שנכנס לא יוצר שום דבר: רק מנהל, במסך /admin/chats.
 *
 * התמונה נשמרת כתמונה קטנה מוטבעת (data URI, עד MAX_IMAGE_CHARS) ולא יוצאת עם הרשימה:
 * הרשימה נשלפת בלעדיה, והתמונה נשלפת רק לחדר אחד (room-info) או לתצוגה מקדימה (/api/chat/image).
 */
import { error, type RequestEvent } from '@sveltejs/kit';
import { cached, invalidate } from './cache';
import { strapiGet, strapiGetAll, strapiPost, strapiPut, StrapiContentTypeError } from './strapiClient';
import { getUserById, getUserByEmail } from './db';
import { resolveRole } from './adsAdmin';
import {
	LEGACY_OPEN_CHATS,
	chatKey,
	resolveChatNeighborhood,
	type OpenChat
} from '$lib/neighborhoodChat';

const PATH = '/api/neighborhood-chats';
const TTL = 60_000;
const TTL_UNAVAILABLE = 15_000;
const LOG_KEEP = 100;

export const TITLE_MAX = 45; // users.name ב-AVideo הוא VARCHAR(45)
export const MAX_IMAGE_CHARS = 280_000;

export type ChatStatus = 'open' | 'closed';
export type ChatAction = 'open' | 'edit' | 'close' | 'reopen';

export interface ChatLogEntry {
	at: string;
	by: string;
	byId: string;
	action: ChatAction;
	note: string;
}

export interface ChatRecord {
	id: string; // documentId
	key: string;
	city: string;
	neighborhood: string;
	title: string;
	status: ChatStatus;
	hasImage: boolean;
	openedBy: string;
	openedAt: string;
	updatedAt: string;
	log: ChatLogEntry[];
}

interface StrapiChat {
	id: number;
	documentId: string;
	room_key: string;
	city: string;
	neighborhood: string;
	title: string;
	image?: string | null;
	has_image?: boolean | null;
	status: ChatStatus;
	opened_by?: string | null;
	opened_at?: string | null;
	log?: unknown;
	updatedAt?: string;
}

/** כל השדות חוץ מהתמונה: הרשימה לא סוחבת תמונות. */
const LIGHT_FIELDS: Record<string, string> = {
	'fields[0]': 'room_key',
	'fields[1]': 'city',
	'fields[2]': 'neighborhood',
	'fields[3]': 'title',
	'fields[4]': 'has_image',
	'fields[5]': 'status',
	'fields[6]': 'opened_by',
	'fields[7]': 'opened_at',
	'fields[8]': 'log',
	'fields[9]': 'updatedAt'
};

function parseLog(raw: unknown): ChatLogEntry[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
		.map((e) => ({
			at: String(e.at ?? ''),
			by: String(e.by ?? ''),
			byId: String(e.byId ?? ''),
			action: (['open', 'edit', 'close', 'reopen'].includes(String(e.action)) ? e.action : 'edit') as ChatAction,
			note: String(e.note ?? '')
		}));
}

function mapChat(c: StrapiChat): ChatRecord {
	return {
		id: c.documentId,
		key: c.room_key ?? '',
		city: c.city ?? '',
		neighborhood: c.neighborhood ?? '',
		title: c.title ?? '',
		status: c.status === 'closed' ? 'closed' : 'open',
		hasImage: !!c.has_image,
		openedBy: c.opened_by ?? '',
		openedAt: c.opened_at ?? '',
		updatedAt: c.updatedAt ?? '',
		log: parseLog(c.log)
	};
}

/**
 * כל הרשומות (בלי תמונות). available=false כשהסוג עוד לא קיים בבאקאנד: אז רק הצ'אטים
 * שנפתחו לפני מסך הניהול (LEGACY_OPEN_CHATS) פתוחים, והתשובה לא נשמרת ב-cache זמן רב.
 */
export async function listChatRecords(): Promise<{ available: boolean; records: ChatRecord[] }> {
	return cached(
		'neighborhoodChats:all',
		TTL,
		async () => {
			try {
				const rows = await strapiGetAll<StrapiChat>(PATH, { ...LIGHT_FIELDS, sort: 'createdAt:asc' });
				return { available: true, records: rows.map(mapChat) };
			} catch (e) {
				if (e instanceof StrapiContentTypeError) return { available: false, records: [] as ChatRecord[] };
				throw e;
			}
		},
		(v) => (v.available ? TTL : TTL_UNAVAILABLE)
	);
}

/** צ'אטים שנפתחו לפני מסך הניהול ועדיין אין להם רשומה (known = מפתחות שיש להן רשומה, פתוחה או סגורה). */
export function legacyChats(known: ReadonlySet<string> = new Set()): OpenChat[] {
	const out: OpenChat[] = [];
	for (const key of LEGACY_OPEN_CHATS) {
		if (known.has(key)) continue;
		const [city, neighborhood] = key.split('|');
		const resolved = resolveChatNeighborhood(city, neighborhood);
		if (resolved) out.push({ key, ...resolved });
	}
	return out;
}

/** הצ'אטים הפתוחים: הרשומות הפתוחות, ועוד אלה שנפתחו לפני מסך הניהול ואין להם עדיין רשומה. */
export async function getOpenChats(): Promise<OpenChat[]> {
	const { records } = await listChatRecords();
	const out: OpenChat[] = records
		.filter((r) => r.status === 'open')
		.map((r) => ({ key: r.key, city: r.city, neighborhood: r.neighborhood, title: r.title }));
	return [...out, ...legacyChats(new Set(records.map((r) => r.key)))];
}

/** התמונה של הצ'אט (data URI), או '' כשאין. לשימוש room-info: החדר מקבל אותה מהטלוויזיה. */
export async function getChatImageByKey(key: string): Promise<string> {
	return cached(`neighborhoodChats:image:${key}`, TTL, async () => {
		try {
			const res = await strapiGet<{ data: StrapiChat[] }>(PATH, {
				'filters[room_key][$eq]': key,
				'filters[status][$eq]': 'open',
				'fields[0]': 'image'
			});
			return res.data?.[0]?.image ?? '';
		} catch (e) {
			if (e instanceof StrapiContentTypeError) return '';
			throw e;
		}
	});
}

/** התמונה לפי מזהה הרשומה, לתצוגה מקדימה במסך הניהול. */
export async function getChatImageById(id: string): Promise<string> {
	return cached(`neighborhoodChats:imageById:${id}`, 300_000, async () => {
		try {
			const res = await strapiGet<{ data: StrapiChat }>(`${PATH}/${encodeURIComponent(id)}`, { 'fields[0]': 'image' });
			return res.data?.image ?? '';
		} catch {
			return '';
		}
	});
}

/** רשומה אחת, טרייה (לא מה-cache): לבדיקת הרשאה ולפני כתיבה. */
async function getChatFresh(id: string): Promise<ChatRecord | null> {
	try {
		const res = await strapiGet<{ data: StrapiChat }>(`${PATH}/${encodeURIComponent(id)}`, LIGHT_FIELDS);
		return res.data ? mapChat(res.data) : null;
	} catch {
		return null;
	}
}

export async function getChatRecord(id: string): Promise<ChatRecord | null> {
	return getChatFresh(id);
}

// ---------- הרשאות ----------

export interface ChatActor {
	role: string;
	/** שם לתצוגה ביומן (בלי אימייל) */
	name: string;
	id: string;
	city: string;
	neighborhood: string;
}

/** סופר-אדמין מנהל כל שכונה. אדמין שכונתי רק את השכונה שבפרופיל שלו. */
export function canManageChat(
	actor: ChatActor,
	key: string,
	approved?: ReadonlyArray<{ name: string; city: string }> | null
): boolean {
	if (actor.role === 'super_admin') return true;
	if (actor.role !== 'neighborhood_admin') return false;
	const mine = resolveChatNeighborhood(actor.city, actor.neighborhood, approved);
	return !!mine && chatKey(mine.city, mine.neighborhood) === key;
}

export async function ensureChatsAdmin(event: RequestEvent): Promise<ChatActor> {
	const session = await event.locals.auth();
	const role = await resolveRole(event);
	if (role !== 'super_admin' && role !== 'neighborhood_admin') {
		throw error(403, 'נדרשת הרשאת ניהול');
	}
	const actor: ChatActor = {
		role,
		name: session?.user?.name ?? '',
		id: session?.user?.id ?? '',
		city: '',
		neighborhood: ''
	};
	if (session?.user?.id) {
		try {
			let user = await getUserById(session.user.id);
			if (!user && session.user.email) user = await getUserByEmail(session.user.email);
			if (user) {
				actor.city = user.city ?? '';
				actor.neighborhood = user.neighborhood ?? '';
				actor.name = user.nickname || actor.name;
			}
		} catch {
			/* בלי פרופיל: אדמין שכונתי לא יוכל לנהל, סופר-אדמין כן */
		}
	}
	if (!actor.name) actor.name = role === 'super_admin' ? 'מנהל ראשי' : 'אדמין שכונתי';
	return actor;
}

// ---------- בדיקות קלט ----------

export function cleanTitle(value: unknown, fallback: string): string {
	const t = String(value ?? '')
		.replace(/[\u0000-\u001F\u007F<>]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, TITLE_MAX)
		.trim();
	return t || fallback;
}

/** תמונה מוטבעת בלבד, וקטנה. מחרוזת ריקה = אין תמונה. null = לא תקין. */
export function cleanImage(value: unknown): string | null {
	const s = String(value ?? '').trim();
	if (!s) return '';
	if (s.length > MAX_IMAGE_CHARS) return null;
	return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(s) ? s : null;
}

// ---------- כתיבה ----------

function entry(actor: ChatActor, action: ChatAction, note = ''): ChatLogEntry {
	return { at: new Date().toISOString(), by: actor.name, byId: actor.id, action, note };
}

function appended(log: ChatLogEntry[], e: ChatLogEntry): ChatLogEntry[] {
	return [...log, e].slice(-LOG_KEEP);
}

export class ChatExistsError extends Error {
	status: ChatStatus;
	constructor(status: ChatStatus) {
		super('chat exists');
		this.name = 'ChatExistsError';
		this.status = status;
	}
}

/** פותח צ'אט חדש לשכונה. אם כבר יש רשומה (גם סגורה) - ChatExistsError, ולא כפילות. */
export async function createChat(
	input: { city: string; neighborhood: string; title: string; image: string },
	actor: ChatActor
): Promise<void> {
	const key = chatKey(input.city, input.neighborhood);
	const existing = await strapiGet<{ data: StrapiChat[] }>(PATH, {
		'filters[room_key][$eq]': key,
		'fields[0]': 'status'
	});
	if (existing.data?.length) throw new ChatExistsError(existing.data[0].status === 'closed' ? 'closed' : 'open');
	const e = entry(actor, 'open', input.image ? 'עם תמונה' : '');
	await strapiPost(PATH, {
		data: {
			room_key: key,
			city: input.city,
			neighborhood: input.neighborhood,
			title: input.title,
			image: input.image || null,
			has_image: !!input.image,
			status: 'open',
			opened_by: actor.name,
			opened_at: e.at,
			log: [e]
		}
	});
	invalidate('neighborhoodChats:');
}

/** עריכת כותרת ו/או תמונה. image: undefined = בלי שינוי, '' = להסיר, מחרוזת = תמונה חדשה. */
export async function updateChat(
	current: ChatRecord,
	patch: { title?: string; image?: string },
	actor: ChatActor
): Promise<void> {
	const data: Record<string, unknown> = {};
	const notes: string[] = [];
	if (patch.title !== undefined && patch.title !== current.title) {
		data.title = patch.title;
		notes.push(`כותרת: ${current.title} ← ${patch.title}`);
	}
	if (patch.image !== undefined) {
		if (patch.image === '' && current.hasImage) {
			data.image = null;
			data.has_image = false;
			notes.push('התמונה הוסרה');
		} else if (patch.image !== '') {
			data.image = patch.image;
			data.has_image = true;
			notes.push(current.hasImage ? 'התמונה הוחלפה' : 'נוספה תמונה');
		}
	}
	if (!notes.length) return;
	data.log = appended(current.log, entry(actor, 'edit', notes.join('; ')));
	await strapiPut(`${PATH}/${encodeURIComponent(current.id)}`, { data });
	invalidate('neighborhoodChats:');
}

export async function setChatStatus(current: ChatRecord, status: ChatStatus, actor: ChatActor): Promise<void> {
	if (current.status === status) return;
	await strapiPut(`${PATH}/${encodeURIComponent(current.id)}`, {
		data: { status, log: appended(current.log, entry(actor, status === 'closed' ? 'close' : 'reopen')) }
	});
	invalidate('neighborhoodChats:');
}
