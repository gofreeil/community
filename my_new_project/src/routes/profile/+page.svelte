<script lang="ts">
	import { enhance, deserialize } from "$app/forms";
	import { isSinglesReviewHandled, type PendingSinglesRef } from "$lib/singlesReviewHandled";
	import { locationDecisionMessage } from "$lib/locationDecisionText";
	import { isSystemNotification, safeMsgLink } from "$lib/notificationKind";
	import CameraCapture from "$lib/components/CameraCapture.svelte";
	import { beforeNavigate, goto, invalidateAll } from "$app/navigation";
	import { signOut, signIn } from "@auth/sveltekit/client";
	import {
		subscribeToPush,
		unsubscribeFromPush,
		saveSubscription,
		deleteSubscription,
	} from "$lib/push.js";
	import { page } from "$app/state";
	import { onMount, tick, untrack } from "svelte";
	import type { CityEntry } from "$lib/neighborhoodsData";
	import { t, locale } from "svelte-i18n";
	import { get } from "svelte/store";
	import { neighborhoodState } from "$lib/neighborhoodState.svelte";
	import { imageDrop } from "$lib/imageDrop";
	import { registerDynamicNeighborhoods, hasPreciseCoords, MY_PIN_LS_KEY } from "$lib/neighborhoodCoords";
	import { AD_DRAFT_KEY, isAdSubmitted, clearAdSubmitted, setAdIntent } from "$lib/adDraft";
	import { findWhatsAppGroups } from "$lib/data/whatsapp-groups";
	import { getLikedItems, removeLike, type LikedItem } from "$lib/likedItems";
	import { restoreDaysLeft } from "$lib/placeStatus";
	import { statusLabel, type UserStatus } from "$lib/singlesMock";
	import { dbItemToProfile } from "$lib/singlesMap";
	import { singlesUpgradeNeeded } from "$lib/singlesUpgrade";
	import { SMS_GROUPS, normalizeSmsPrefs, type SmsGroup } from "$lib/smsPrefs";
	import NeighborhoodPicker from "$lib/components/NeighborhoodPicker.svelte";
	import { heRank, normalizeHe, loosenHe } from "$lib/search";
	import { forgiving } from "$lib/forgivingEnhance";
	import { checkForm, revealFeedback } from "$lib/formCheck";

	let { data, form } = $props();

	// snapshot ראשוני של נתוני המשתמש לאתחול שדות הטופס (intentional - form manages its own state)
	const _ud = untrack(() => data.user);

	// tFn: פונקציית תרגום reactive - לא משתמשים ב-$t ישירות כי Prettier מוחק אותו
	let _loc = $state(get(locale));
	$effect(() => locale.subscribe((l) => (_loc = l)));
	const tFn = (k: string, values?: Record<string, string | number | boolean | Date | null | undefined>) => {
		void _loc;
		return values ? get(t)(k, { values }) : get(t)(k);
	};

	const DRAFT_KEY = "profile_draft";

	let isEditing = $state(false);
	let showLevels = $state(false);
	let showMessages = $state(false);
	let showMyInfo = $state(false);
	let showFeedback = $state(false);
	let showLikes = $state(false);
	let likedItems = $state<LikedItem[]>([]);
	let userStatus = $state<UserStatus>('available');
	// איזה מופע של בורר הסטטוס פתוח כרגע (הסניפט מוצג בשני מקומות בו-זמנית בדסקטופ)
	let openStatusMenu = $state<string | null>(null);
	// אפשרויות בורר "הסטטוס שלי בלוח פנויים" - כפתור קומפקטי עם תפריט נפתח
	const SINGLES_STATUS_OPTIONS: { id: UserStatus; emoji: string; labelKey: string; active: string }[] = [
		{ id: 'available',       emoji: '✅', labelKey: 'profile.ss_available',       active: 'bg-green-500/20 border-green-500/50' },
		{ id: 'not_available',   emoji: '🔴', labelKey: 'profile.ss_not_available',   active: 'bg-red-500/20 border-red-500/50' },
		{ id: 'in_relationship', emoji: '💑', labelKey: 'profile.ss_in_relationship', active: 'bg-pink-500/20 border-pink-500/50' },
		{ id: 'taking_break',    emoji: '⏸️', labelKey: 'profile.ss_break',           active: 'bg-blue-500/20 border-blue-500/50' },
	];
	// בורר "הסטטוס שלי בלוח פנויים" מוצג רק למי שכבר פרסם כרטיס פנוי/פנויה.
	// למי שלא פתח כרטיס - הבאנר מוסתר לגמרי ולא נקבע לו סטטוס בלוח.
	const hasSinglesCard = $derived(
		(data.items ?? []).some((i) => i.category === 'singles' && i.status !== 'deleted')
	);
	let showLoginOptions = $state(false);
	let ssoLoading = $state(false);
	let ssoError = $state<string | null>(null);

	// התחברות "עם יוצאים לחירות": זיהוי דרך העוגייה המשותפת gofreeil-auth בלבד
	// (SSO פר-דפדפן, לא חוצה-מכשירים). אם אין עוגייה בדפדפן הזה - הזיהוי לא יכול
	// להצליח, אז מציגים מיד עצה במקום סיבוב-שרת מיותר.
	// POST ישיר ל-callback של הספק: ה-signIn של @auth/sveltekit/client שולח ספק
	// credentials עם id מותאם לנקודת הקצה של OAuth (/auth/signin/<id>) — הזיהוי
	// לא רץ והמשתמש היה נזרק ל-/login. עושים כאן את מה שהוא היה אמור לעשות;
	// כישלון אימות חוזר כ-url עם error= ואנחנו מציגים את העצה.
	async function loginWithGofreeil() {
		ssoError = null;
		const advice = tFn('profile.sso_advice');
		if (!data.hasSharedSso) {
			// אין עוגייה בדפדפן הזה (למשל נמחקה בהתנתקות) — אולי המשתמש עדיין מחובר
			// באתר הראשי: קופצים דרך גשר ה-SSO של gofreeil.com. מוצלח → חוזר ל-
			// /sso-adopt עם עוגייה טרייה שמקים סשן; כושל → חוזר עם error= והפרופיל
			// מציג את העצה (sso_error). בפיתוח (localhost) אין גשר — עצה כמו קודם.
			if (window.location.hostname.endsWith('gofreeil.com')) {
				ssoLoading = true;
				const cb = `${window.location.origin}/sso-adopt?redirect=${encodeURIComponent('/profile')}`;
				window.location.href = `https://gofreeil.com/sso?callback=${encodeURIComponent(cb)}`;
				return;
			}
			ssoError = advice; return;
		}
		ssoLoading = true;
		try {
			const res = await fetch('/auth/callback/gofreeil-sso', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					'X-Auth-Return-Redirect': '1'
				},
				body: new URLSearchParams({ callbackUrl: '/profile' })
			});
			const json: { url?: string } = await res.json();
			if (json?.url && !json.url.includes('error=')) { window.location.href = json.url; }
			else { ssoError = advice; }
		} catch {
			ssoError = tFn('profile.sso_error');
		} finally {
			ssoLoading = false;
		}
	}

	function refreshLikes() {
		likedItems = getLikedItems();
	}

	// --- ניהול מודעות מוקפאות מהפרופיל: מחיקה לצמיתות / פרסום שנית ---
	let deletingItemId = $state<string | null>(null);
	let deletedItemIds = $state<string[]>([]);
	let republishingItemId = $state<string | null>(null);
	let republishedItemIds = $state<string[]>([]);

	// מחיקה לצמיתות עוברת דרך שער דו-שלבי (מודל עם שאלת אבטחה) - לא מיידית
	function deleteOwnItem(itemId: string, label: string) {
		openPermDelete(itemId, label);
	}

	// --- שחזור נכס שנמחק (מחיקה רכה) - אפשרי עד 30 יום ---
	let restoringItemId = $state<string | null>(null);
	let restoredItemIds = $state<string[]>([]);
	async function restoreOwnItem(itemId: string) {
		restoringItemId = itemId;
		try {
			const res = await fetch(`/api/items/${itemId}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'restore' }),
			});
			const data = await res.json();
			if (data.success) {
				restoredItemIds = [...restoredItemIds, itemId];
			} else {
				alert(data.message ?? tFn('profile.network_error'));
			}
		} catch {
			alert(tFn('profile.network_error'));
		}
		restoringItemId = null;
	}

	// --- מחיקה לצמיתות: שער דו-שלבי עם שאלת האבטחה שהוגדרה בפרופיל ---
	let permDeleteTarget = $state<{ id: string; label: string } | null>(null);
	let permDeleteAnswer = $state("");
	let permDeleteError = $state("");
	let permDeleteBusy = $state(false);
	function openPermDelete(id: string, label: string) {
		permDeleteTarget = { id, label };
		permDeleteAnswer = "";
		permDeleteError = "";
	}
	function closePermDelete() {
		if (permDeleteBusy) return;
		permDeleteTarget = null;
	}
	async function confirmPermDelete() {
		if (!permDeleteTarget) return;
		// אם הוגדרה שאלת אבטחה - חובה לענות עליה (מאומת גם בשרת)
		if (security_question && !permDeleteAnswer.trim()) {
			permDeleteError = tFn("profile.pd_answer_required");
			return;
		}
		permDeleteBusy = true;
		permDeleteError = "";
		deletingItemId = permDeleteTarget.id;
		try {
			const res = await fetch(`/api/items/${permDeleteTarget.id}`, {
				method: "DELETE",
				headers: { "X-From-Profile": "1", "Content-Type": "application/json" },
				body: JSON.stringify({ securityAnswer: permDeleteAnswer }),
			});
			const data = await res.json();
			if (data.success) {
				deletedItemIds = [...deletedItemIds, permDeleteTarget.id];
				permDeleteTarget = null;
			} else {
				permDeleteError = data.message ?? tFn("profile.delete_error");
			}
		} catch {
			permDeleteError = tFn("profile.network_error");
		}
		permDeleteBusy = false;
		deletingItemId = null;
	}

	// ימים שנותרו לשחזור נכס מחוק (מפענח deleted_at מ-extra_fields)
	function itemRestoreDaysLeft(item: { extra_fields?: string }): number {
		try {
			const ef = JSON.parse(item.extra_fields ?? "{}");
			return restoreDaysLeft(ef.deleted_at);
		} catch {
			return 0;
		}
	}

	async function republishOwnItem(itemId: string) {
		republishingItemId = itemId;
		try {
			const res = await fetch(`/api/items/${itemId}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'unfreeze' }),
			});
			const data = await res.json();
			if (data.success) {
				republishedItemIds = [...republishedItemIds, itemId];
			} else {
				alert(data.message ?? tFn('profile.republish_error'));
			}
		} catch {
			alert(tFn('profile.network_error'));
		}
		republishingItemId = null;
	}

	// --- העברת נכס/פרסומת במתנה למשתמש אחר (לפי אימייל/טלפון של משתמש רשום) ---
	// אותו מודל לשניהם; kind קובע לאיזה נתיב פונים ואיזה ניסוח מוצג.
	let transferTarget = $state<{ id: string; label: string; kind: "item" | "ad" } | null>(null);
	let transferRecipient = $state("");
	let transferError = $state("");
	let transferBusy = $state(false);
	let transferSuccessName = $state("");
	let transferredItemIds = $state<string[]>([]);
	// כרטיס/י הפנויים שלי - מוצגים בראש "הנכסים שלי", ו"האהבתי" לצידם
	const mySinglesCards = $derived(
		data.items.filter((i) => i.category === 'singles' && !deletedItemIds.includes(i.id) && !transferredItemIds.includes(i.id))
	);
	const isAdTransfer = $derived(transferTarget?.kind === "ad");
	function openTransfer(id: string, label: string, kind: "item" | "ad" = "item") {
		transferTarget = { id, label, kind };
		transferRecipient = "";
		transferError = "";
		transferSuccessName = "";
	}
	function closeTransfer() {
		if (transferBusy) return;
		transferTarget = null;
	}
	async function confirmTransfer() {
		if (!transferTarget || transferBusy) return;
		if (!transferRecipient.trim()) {
			transferError = tFn("profile.transfer_recipient_required");
			return;
		}
		transferBusy = true;
		transferError = "";
		const isAd = transferTarget.kind === "ad";
		try {
			const res = isAd
				? await fetch("/api/ads/transfer", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ id: transferTarget.id, recipient: transferRecipient.trim() }),
				})
				: await fetch(`/api/items/${transferTarget.id}`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						action: "transfer_owner",
						recipient: transferRecipient.trim(),
					}),
				});
			const data = await res.json();
			if (data.success) {
				if (isAd) {
					// הפרסומת כבר לא שלי - הרשימה והכרטיס "הפרסומת שלך" נטענים מחדש
					await invalidateAll();
				} else {
					transferredItemIds = [...transferredItemIds, transferTarget.id];
				}
				transferSuccessName = data.recipientName || tFn("profile.transfer_done_fallback_name");
			} else {
				transferError = data.message ?? tFn("profile.network_error");
			}
		} catch {
			transferError = tFn("profile.network_error");
		}
		transferBusy = false;
	}

	function unlike(item: LikedItem) {
		removeLike(item.type, item.id);
		refreshLikes();
	}

	$effect(() => {
		if (typeof window === "undefined") return;
		refreshLikes();
	});

	let likedGiveaways = $derived(
		likedItems.filter((x) => x.type === "giveaway"),
	);
	let likedSingles = $derived(
		likedItems.filter((x) => x.type === "single"),
	);
	let likedBabysitters = $derived(
		likedItems.filter((x) => x.type === "babysitter"),
	);
	let mobileTab = $state<
		"main" | "profile" | "messages" | "items" | "levels" | "feedback"
	>("main");

	// בחירת לשונית בנייד - פותחת אוטומטית את המקטעים השייכים אליה
	// כדי שהמשתמש לא יצטרך ללחוץ לחיצה נוספת כדי לפתוח
	function selectTab(
		id: "main" | "profile" | "messages" | "items" | "levels" | "feedback",
	) {
		mobileTab = id;
		if (id === "messages") {
			showMessages = true;
		} else if (id === "items") {
			showMyInfo = true;
		} else if (id === "levels") {
			showLevels = true;
		} else if (id === "profile") {
			isEditing = true;
		} else if (id === "feedback") {
			showFeedback = true;
		}
	}

	// ניהול המלצות - מחיקה / דחייה לאוחר
	function loadRecSet(key: string): Set<string> {
		if (typeof localStorage === "undefined") return new Set();
		try {
			return new Set(JSON.parse(localStorage.getItem(key) ?? "[]"));
		} catch {
			return new Set();
		}
	}
	function saveRecSet(key: string, s: Set<string>) {
		if (typeof localStorage !== "undefined")
			localStorage.setItem(key, JSON.stringify([...s]));
	}
	let dismissedRecs = $state<Set<string>>(loadRecSet("rec_dismissed"));
	// "הזכר לי בהמשך": id → תאריך הדחייה. ההמלצה חוזרת בכניסה הבאה
	// שאחרי REC_INTERVAL_DAYS (פורמט ישן - מערך בלי תאריכים - נחשב כבר בשל)
	function loadSnoozed(): Record<string, string> {
		if (typeof localStorage === "undefined") return {};
		try {
			const p = JSON.parse(localStorage.getItem("rec_snoozed") ?? "{}");
			if (Array.isArray(p)) return Object.fromEntries(p.map((id: string) => [id, ""]));
			return p && typeof p === "object" ? p : {};
		} catch {
			return {};
		}
	}
	function saveSnoozed(s: Record<string, string>) {
		try { localStorage.setItem("rec_snoozed", JSON.stringify(s)); } catch {}
	}
	let snoozedRecs = $state<Record<string, string>>(loadSnoozed());
	function dismissRec(id: string) {
		dismissedRecs = new Set([...dismissedRecs, id]);
		saveRecSet("rec_dismissed", dismissedRecs);
	}
	function snoozeRec(id: string) {
		snoozedRecs = { ...snoozedRecs, [id]: new Date().toISOString().slice(0, 10) };
		saveSnoozed(snoozedRecs);
	}
	function isRecVisible(id: string) {
		return !dismissedRecs.has(id) && !(id in snoozedRecs);
	}

	// ===== business_type (localStorage) =====
	// ערך-דגל לשדה business עבור מי שאין לו עסק/שירות — נשמר ב-DB כדי שהפרופיל יגיע ל-100%
	const NO_BUSINESS = "ללא עסק או שירות עצמאי";
	const BIZ_TYPE_KEY = "business_type_v1";
	let businessType = $state(
		(typeof localStorage !== "undefined" ? localStorage.getItem(BIZ_TYPE_KEY) : null)
			?? (_ud?.business === NO_BUSINESS ? "none" : ""),
	);
	$effect(() => {
		try { localStorage.setItem(BIZ_TYPE_KEY, businessType); } catch {}
	});

	type RecColor = "amber" | "pink" | "green" | "blue" | "purple" | "red" | "orange" | "cyan";
	interface DailyRec {
		id: string;
		emoji: string;
		title: string;
		sub: string;
		href: string;
		external: boolean;
		color: RecColor;
		eligible: () => boolean;
	}
	function recColorClasses(c: RecColor): string {
		return ({
			amber:  "bg-amber-500/10 border-amber-500/30",
			pink:   "bg-pink-500/10 border-pink-500/30",
			green:  "bg-green-500/10 border-green-500/30",
			blue:   "bg-blue-500/10 border-blue-500/30",
			purple: "bg-purple-500/10 border-purple-500/30",
			red:    "bg-red-500/10 border-red-500/30",
			orange: "bg-orange-500/10 border-orange-500/30",
			cyan:   "bg-cyan-500/10 border-cyan-500/30",
		})[c];
	}
	function recButtonClasses(c: RecColor): string {
		return ({
			amber:  "bg-amber-500/25 hover:bg-amber-500/40",
			pink:   "bg-pink-500/25 hover:bg-pink-500/40",
			green:  "bg-green-500/25 hover:bg-green-500/40",
			blue:   "bg-blue-500/25 hover:bg-blue-500/40",
			purple: "bg-purple-500/25 hover:bg-purple-500/40",
			red:    "bg-red-500/25 hover:bg-red-500/40",
			orange: "bg-orange-500/25 hover:bg-orange-500/40",
			cyan:   "bg-cyan-500/25 hover:bg-cyan-500/40",
		})[c];
	}
	function recSubColorClass(c: RecColor): string {
		return ({
			amber:  "text-amber-300/80",
			pink:   "text-pink-300/80",
			green:  "text-green-300/80",
			blue:   "text-blue-300/80",
			purple: "text-purple-300/80",
			red:    "text-red-300/80",
			orange: "text-orange-300/80",
			cyan:   "text-cyan-300/80",
		})[c];
	}
	// === Ad-builder draft (resume from /about/advertise/builder) ===
	type AdDraft = { title?: string; subtitle?: string; mainImage?: string; logo?: string; phone?: string; products?: unknown[]; address?: string };
	let adDraft = $state<AdDraft | null>(null);
	// הטיוטה כבר נשלחה לאישור ולא נערכה מאז - אין מה לבקש מהמפרסם "לסיים"
	let adDraftSubmitted = $state(false);
	// מצב הפרסומת בפועל בשרת. "טיוטה" זו רק המצב שלפני השליחה הראשונה -
	// מי שכבר מפרסם צריך לראות שהוא מפרסם, ושמכאן זו עריכה של פרסומת חיה.
	let myAd = $derived((data as any).myAd as { status: string; title: string; id: string } | null);
	let adIsLive     = $derived(myAd?.status === 'approved');
	let adIsPending  = $derived(myAd?.status === 'pending' || (!myAd && adDraftSubmitted));
	let adDraftProgress = $derived.by(() => {
		if (!adDraft) return 0;
		const fields = [adDraft.mainImage, adDraft.title, adDraft.subtitle, adDraft.logo, adDraft.phone, adDraft.address];
		const filled = fields.filter(Boolean).length;
		return Math.round((filled / fields.length) * 100);
	});

	function dismissAdDraft() {
		if (!confirm(tFn('profile.ad_draft_delete_confirm'))) return;
		try { localStorage.removeItem(AD_DRAFT_KEY); } catch {}
		clearAdSubmitted();
		adDraft = null;
		adDraftSubmitted = false;
	}

	// goto לא פותח אתר אחר - התראה מאתר ברשת נפתחת בניווט רגיל
	function openMsgLink(link: string) {
		if (link.startsWith("/")) goto(link);
		else window.location.href = link;
	}

	// מיפוי סוג הודעת ניהול → מקום הטיפול בעמוד הניהול (כל הכרטיס נעשה קישור)
	const MSG_TYPE_LINKS: Record<string, string> = {
		coordinator_request: "/admin#coord-requests",
		location_request: "/admin#pending-neighborhoods",
		neighborhood_request: "/admin#pending-neighborhoods",
		singles_review: "/admin/singles-review",
		// בלי זה הודעת "בקשת פרסום חדשה" הציגה את הנתיב כטקסט בלבד בתוך גוף
		// ההודעה, והכרטיס לא היה לחיץ - אי אפשר היה להגיע לאשר/לדחות
		ad_submission: "/admin/ads-review",
		// הודעת "משאלה חדשה ממתינה לאישור" - בלי זה הכרטיס לא היה לחיץ ואי אפשר
		// היה להגיע מההתראה לאישור/דחייה בכותל המשאלות
		wish_request: "/admin#pending-wishes",
	};

	// הודעת התאמה לדף פנויים/פנויות - לפי קבוצת הגיל והמגדר של המשתמש.
	// untrack: ההודעה נבנית פעם אחת ומוזרקת לרשימת ההודעות המקומית שמתחת.
	const singlesMatchMessage = untrack(() => (data as { singlesMatchInfo?: { count: number; ageGroupLabel: string; oppositeGenderLabel: string } | null }).singlesMatchInfo
		? {
				id: "singles-match",
				from: tFn("profile.singles_match_from"),
				text: tFn("profile.singles_match_text", { count: (data as { singlesMatchInfo?: { count: number } }).singlesMatchInfo!.count, gender: (data as { singlesMatchInfo?: { oppositeGenderLabel: string } }).singlesMatchInfo!.oppositeGenderLabel, ageGroup: (data as { singlesMatchInfo?: { ageGroupLabel: string } }).singlesMatchInfo!.ageGroupLabel }),
				time: tFn("profile.now"),
				read: false,
			}
		: null);

	// untrack: רשימת ההודעות מנוהלת מקומית (נקרא/ארכיון/הוסתר) - רענון data
	// לא אמור לדרוס את מצב הקריאה שהמשתמש כרגע משנה
	let messages = $state(
		untrack(() => [
			...(singlesMatchMessage ? [singlesMatchMessage] : []),
			...((data.messages ?? []).length > 0
				? (data.messages ?? []).map(
						(m: import("$lib/server/db").DbItem) => {
							let efType = "";
							let efLink: string | undefined;
							let efRequesterId = "";
							let efHasPin = false;
							let efAdId = "";
							let ef: Record<string, unknown> = {};
							try {
								ef = JSON.parse(m.extra_fields || "{}") ?? {};
								efType = String(ef?.type ?? "");
								efLink = safeMsgLink(ef?.link) || undefined;
								efRequesterId = ef?.requested_by_id ? String(ef.requested_by_id) : "";
								efHasPin = ef?.requested_lat != null;
								// מזהה הפרסומת - מאפשר אשר/דחה ישירות מהכרטיס
								efAdId = efType === "ad_submission" && ef?.ad_id ? String(ef.ad_id) : "";
							} catch {}
							// נתוני בקשת מיקום לכפתורי אשר/דחה על הכרטיס.
							// הודעות ישנות לא שמרו city ב-extra_fields - נחלץ מטקסט ההודעה.
							const isLocReq = efType === "location_request" || efType === "neighborhood_request";
							const lrData = isLocReq
								? {
										location:
											String(ef?.requested_location ?? "") ||
											(m.label ?? "")
												.replace(/^[✅❌📍]+\s*(טופל\s*\([^)]*\)\s*·\s*)?/, "")
												.replace(/^בקשת מיקום חדש:\s*/, "")
												.trim(),
										city:
											String(ef?.requested_city ?? "") ||
											((m.description ?? "").match(/\(עיר:\s*([^)]+)\)/)?.[1] ?? "").trim(),
										lat: efHasPin ? Number(ef?.requested_lat) : null,
										lng: efHasPin ? Number(ef?.requested_lng) : null,
										requesterId: efRequesterId,
									}
								: undefined;
							// בקשה שכבר טופלה (handled) נשארת בהיסטוריה - בלי כפתורי אשר/דחה
							const lr = lrData && !ef?.handled ? lrData : undefined;
							// בקשת רכז: אשר/דחה ישירות מהכרטיס, בלי לנווט לעמוד הניהול.
							// request_id קיים בכרטיסים חדשים; בישנים השרת מאתר את
							// הבקשה לפי המבקש והאזורים.
							const coordReq =
								efType === "coordinator_request" && !ef?.handled
									? {
											requestId: String(ef?.request_id ?? ""),
											requesterId: efRequesterId,
											phone: String(ef?.requested_by_phone ?? ""),
											name: String(ef?.requested_by_name ?? ""),
											areas: String(ef?.neighborhoods ?? ""),
										}
									: undefined;
							// בקשת גישה ללוח פנויים / בקשת שדכן מערכת: אשר/דחה ישירות מהכרטיס,
							// כמו בדף /admin/singles-review. request_id קיים בהתראות חדשות; בישנות
							// השרת מאתר את הבקשה הממתינה לפי כינוי המבקש/ת בגוף ההתראה.
							const singlesReq =
								(efType === "singles_access" || efType === "matchmaker_request") && !ef?.handled
									? {
											kind: efType as "singles_access" | "matchmaker_request",
											requestId: String(ef?.request_id ?? ""),
											name: String(ef?.requested_by_name ?? ""),
										}
									: undefined;
							// החלטת מנהל שאפשר לבטל ("לחצתי אישור בטעות") - רק אישור/דחייה,
							// לא בקשה שהמבקש משך בעצמו (withdrawn)
							const efDecision = String(ef?.decision ?? "");
							const lrUndo =
								lrData && ef?.handled && (efDecision === "approve" || efDecision === "reject")
									? { ...lrData, decision: efDecision as "approve" | "reject" }
									: undefined;
							// בקשת מיקום בלי פין: לא נוצרה רשומת שכונה לאישור, ולכן העוגן
							// #pending-neighborhoods לא קיים בעמוד הניהול והלחיצה נחתה על ראש
							// הדף (בקשות רכזים). במקום זה - ישר לעמוד המשתמש המבקש: פרופיל,
							// צ'אט, והפריטים שלו עם הקטגוריות.
							// בקשה שכבר טופלה: גם היא כבר לא ב"שכונות ממתינות" - הלחיצה
							// מובילה לעמוד המבקש, שם רואים מי שלח את הבקשה ומה ביקש.
							const typeLink =
								isLocReq && efRequesterId && (ef?.handled || (efType === "location_request" && !efHasPin))
									? `/admin/users/${efRequesterId}`
									: MSG_TYPE_LINKS[efType];
							return {
								id: `db-${m.id}`,
								dbId: m.id,
								lr,
								lrUndo,
								from: m.label ?? tFn("profile.from_system"),
								text: m.description ?? "",
								time: new Date(m.created_at).toLocaleString(
									"he-IL",
									{
										day: "numeric",
										month: "numeric",
										year: "numeric",
										hour: "2-digit",
										minute: "2-digit",
									},
								),
								read: false,
								// סוג ההודעה (singles_review וכו') - משמש לזיהוי התראות שניתן לסמן כטופלו
								kind: efType,
								// התראת פנוי חדש: מזהה הכרטיס שעליו היא מדווחת + זמן ההתראה (להודעות ישנות בלי מזהה)
								singlesItemId: efType === "singles_review" ? String(ef?.item_id ?? "") : undefined,
								// התראת משאלה חדשה: מזהה המשאלה - אשר/דחה על הכרטיס עצמו
								wishId: efType === "wish_request" && ef?.wish_item_id ? String(ef.wish_item_id) : undefined,
								wishText: efType === "wish_request" ? String(ef?.wish_text ?? "") : undefined,
								createdMs: new Date(m.created_at).getTime() || 0,
								// בקשת מיקום/שכונה שכבר אושרה/נדחתה בעמוד הניהול - כבר טופלה,
								// לכן יורדת מספירת "שלא נקראו" ועוברת להיסטוריה
								handled: !!ef?.handled,
								// מצב שנשמר בשרת (חוצה-מכשירים): נקרא/הוסתר, ארכיון, נודניק.
								// ממוזג עם ה-localStorage המקומי כדי שפעולה בנייח תשתקף בנייד ולהפך.
								srvRead: !!ef?.read || !!ef?.dismissed,
								srvArchived: m.status === "archived",
								srvSnooze: Number(ef?.snooze_until) || 0,
								// "פעיל במפורש בשרת": השדה read/dismissed קיים אבל false — כלומר מישהו
								// החזיר את ההודעה ללא-נקראה במכשיר אחר. שונה מהודעה שמעולם לא נשמר לה
								// מצב שרת (אין מפתח read) — שם משאירים הסתרה מקומית ישנה כמות שהיא.
								// משמש לגיזום ה-localStorage המיושן כדי שה-"החזרה" תסתנכרן חוצה-מכשירים.
								srvActive:
									("read" in ef || "dismissed" in ef) && !ef?.read && !ef?.dismissed,
								// בקשת פרסום: אשר/דחה על הכרטיס עצמו, בלי מעבר למסך הניהול
								adSubId: efAdId || undefined,
								adTitle: efAdId ? String(ef?.ad_title ?? "") : undefined,
								// בקשת רכז: אשר/דחה על הכרטיס עצמו
								coordReq,
								// בקשת גישה ללוח פנויים / שדכן: אשר/דחה על הכרטיס עצמו
								singlesReq,
								// נמען לתשובה מהירה מתוך הכרטיס: השולח בצ'אט הפנימי,
								// או מי שיזם את הבקשה בהתראת ניהול. הודעת מערכת בלי
								// שולח אנושי (ברוך הבא, אישור פנייה) לא מקבלת כפתור.
								replyTo: String(ef?.sender_id ?? "") || efRequesterId || "",
								replyName:
									String(ef?.sender_name ?? "") ||
									String(ef?.requested_by_name ?? ""),
								replyPhone:
									String(ef?.sender_phone ?? "") ||
									String(ef?.requested_by_phone ?? ""),
								// לחיצה על כל הכרטיס פותחת את עמוד הניהול במקום הרלוונטי לטיפול בבקשה
								link:
									efLink ??
									typeLink ??
									undefined,
							};
						},
					)
				// אין הודעות אמיתיות → רשימה ריקה (מצב ריק מוצג למטה). בעבר הוצגו כאן
				// שתי הודעות דמה קבועות ("ברוך הבא" / "הצטרפות אושרה", "לפני 2/5 ימים")
				// שהטעו נרשמים חדשים: אף מנהל לא אישר אותם והתאריכים היו מומצאים.
				: []),
		]),
	);

	// === ניהול מצב הודעות (מחיקה / ארכיון / תזכורת) - נשמר ב-localStorage ===
	const MSG_DELETED_KEY = "msgs_deleted_v1";
	const MSG_ARCHIVED_KEY = "msgs_archived_v1";
	const MSG_SNOOZED_KEY = "msgs_snoozed_v1";
	const SNOOZE_MS = 2 * 24 * 60 * 60 * 1000; // יומיים

	function loadIdSet(key: string): Set<string> {
		if (typeof localStorage === "undefined") return new Set();
		try {
			return new Set(JSON.parse(localStorage.getItem(key) ?? "[]"));
		} catch {
			return new Set();
		}
	}
	function loadIdMap(key: string): Record<string, number> {
		if (typeof localStorage === "undefined") return {};
		try {
			return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
		} catch {
			return {};
		}
	}
	// מפתחות מצב-ההודעות המשותפים עם ה-Header; כתיבה אליהם משדרת אירוע כדי שהעיגול
	// בהדר יתעדכן מיד (אחרת קוראים הודעה והמספר נשאר עד הפול הבא של ההדר, ~30 שנ').
	const MSG_STATE_KEYS = new Set([MSG_DELETED_KEY, MSG_ARCHIVED_KEY, MSG_SNOOZED_KEY]);
	function saveJSON(key: string, value: unknown) {
		if (typeof localStorage === "undefined") return;
		localStorage.setItem(key, JSON.stringify(value));
		if (MSG_STATE_KEYS.has(key) && typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent("msgs:changed"));
		}
	}

	let deletedMsgs = $state<Set<string>>(loadIdSet(MSG_DELETED_KEY));
	let archivedMsgs = $state<Set<string>>(loadIdSet(MSG_ARCHIVED_KEY));
	let snoozedMsgs = $state<Record<string, number>>(loadIdMap(MSG_SNOOZED_KEY));
	let nowTs = $state(Date.now());
	let showArchive = $state(false);
	let showHandled = $state(false);

	$effect(() => {
		if (typeof window === "undefined") return;
		const i = setInterval(() => (nowTs = Date.now()), 60_000);
		return () => clearInterval(i);
	});

	// גיזום מצב מקומי מיושן מול השרת (סנכרון כיוון ה"החזרה ללא-נקרא"): ה-localStorage
	// מצטבר ולעולם לא נגזם, ולכן "החזרה ללא-נקרא" ממכשיר אחר לא הצליחה לחשוף מחדש הודעה
	// שהמכשיר הזה הסתיר מקומית. כאן, בטעינה, אם השרת אומר במפורש שההודעה שוב פעילה
	// (srvActive) — מסירים את הרישום המקומי כדי שתחזור להופיע גם כאן. מסתמכים על נוכחות
	// השדה (ולא רק על ערך שקרי) כדי לא לגזום הסתרות ישנות שמעולם לא נשמרו בשרת.
	let _reconciledLocal = false;
	$effect(() => {
		if (_reconciledLocal || typeof window === "undefined") return;
		_reconciledLocal = true;
		let del = deletedMsgs;
		let changed = false;
		for (const m of messages) {
			const mm = m as { id?: string; srvActive?: boolean };
			if (!mm.id?.startsWith("db-")) continue;
			if (mm.srvActive && del.has(mm.id)) {
				if (!changed) { del = new Set(del); changed = true; }
				del.delete(mm.id);
			}
		}
		if (changed) { deletedMsgs = del; saveJSON(MSG_DELETED_KEY, [...del]); }
	});

	// שמירת מצב ההודעה גם בשרת (חוצה-מכשירים). ה-localStorage כבר עודכן אופטימית,
	// אז זה fire-and-forget: כישלון רשת לא חוסם את ה-UI, והמצב יסתנכרן בפעולה הבאה.
	// הודעות שאינן רשומת שרת (draft/singles-match/mock) מדולגות - אין להן id של DB.
	function persistMsgState(localId: string, patch: Record<string, unknown>) {
		if (!localId.startsWith("db-")) return;
		const dbId = localId.slice(3);
		fetch("/api/messages/state", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ id: dbId, ...patch }),
		}).catch(() => {});
	}
	function deleteMsg(id: string) {
		deletedMsgs = new Set([...deletedMsgs, id]);
		saveJSON(MSG_DELETED_KEY, [...deletedMsgs]);
	}
	// "מחק" בפרופיל אינו מחיקה קשיחה (ההודעה נשארת בהיסטוריה ב-/messages), אבל
	// מסתיר אותה בכל המכשירים דרך extra_fields.dismissed
	function dismissMsg(id: string) {
		deleteMsg(id);
		persistMsgState(id, { read: true, dismissed: true });
	}
	function archiveMsg(id: string) {
		archivedMsgs = new Set([...archivedMsgs, id]);
		saveJSON(MSG_ARCHIVED_KEY, [...archivedMsgs]);
		persistMsgState(id, { archived: true });
	}
	function unarchiveMsg(id: string) {
		const next = new Set(archivedMsgs);
		next.delete(id);
		archivedMsgs = next;
		saveJSON(MSG_ARCHIVED_KEY, [...archivedMsgs]);
		persistMsgState(id, { archived: false });
	}
	function snoozeMsg(id: string) {
		const until = Date.now() + SNOOZE_MS;
		snoozedMsgs = { ...snoozedMsgs, [id]: until };
		saveJSON(MSG_SNOOZED_KEY, snoozedMsgs);
		persistMsgState(id, { snooze_until: until });
	}
	function markRead(id: string) {
		// "אם הוא קרא - מחוק את ההתראות מהפרופיל שלו"
		deleteMsg(id);
		persistMsgState(id, { read: true });
	}

	// === תשובה מהירה מתוך כרטיס ההודעה ===
	// התשובה נשלחת לתיבת ההודעות של השולח (אותו שרשור של הצ'אט הפנימי), כדי
	// שאפשר לענות בלי לצאת מהאזור האישי. רק כרטיס אחד פתוח בכל רגע.
	type ReplyMsg = {
		id: string;
		from?: string;
		replyTo?: string;
		replyName?: string;
		replyPhone?: string;
	};
	let replyOpenId = $state("");
	let replyText = $state("");
	let replyBusy = $state(false);
	function toggleReply(msg: ReplyMsg) {
		if (replyOpenId === msg.id) {
			replyOpenId = "";
			replyText = "";
			return;
		}
		replyOpenId = msg.id;
		replyText = "";
	}
	// קישור וואטסאפ לשולח - אותו דפוס המרה כמו ב-RequesterChatButtons
	function replyWaHref(phone: string): string {
		const digits = phone.replace(/\D/g, "").replace(/^0/, "972");
		return `https://wa.me/${digits}`;
	}
	async function sendReply(msg: ReplyMsg) {
		const text = replyText.trim();
		if (!text || !msg.replyTo || replyBusy) return;
		replyBusy = true;
		try {
			const fd = new FormData();
			fd.set("to", msg.replyTo);
			fd.set("text", text);
			fd.set("about", msg.from ?? "");
			const res = await fetch("?/replyToMessage", {
				method: "POST",
				body: fd,
				headers: { "x-sveltekit-action": "true" },
			});
			const result = deserialize(await res.text());
			if (result.type === "success") {
				replyOpenId = "";
				replyText = "";
				showLrNotice(
					"success",
					tFn("profile.reply_sent", {
						name: msg.replyName || tFn("profile.reply_recipient_fallback"),
					}),
				);
			} else {
				const errMsg =
					result.type === "failure"
						? String((result.data as { replyError?: string })?.replyError ?? tFn("profile.reply_error"))
						: tFn("profile.reply_error");
				showLrNotice("error", errMsg);
			}
		} catch {
			showLrNotice("error", tFn("profile.lr_network"));
		} finally {
			replyBusy = false;
		}
	}

	// === אישור/דחיית בקשת מיקום ישירות מכרטיס ההודעה (סופר-אדמין) ===
	type LrData = { location: string; city: string; lat: number | null; lng: number | null; requesterId: string };
	type LrMsg = {
		id: string;
		dbId?: string;
		from?: string;
		handled?: boolean;
		lr?: LrData;
		lrUndo?: LrData & { decision: "approve" | "reject" };
	};
	let lrBusyId = $state("");
	// אישור דחייה בתוך הכרטיס (לא confirm של הדפדפן שמציג "האתר אומר")
	let lrConfirmId = $state("");
	// הודעת משוב בתוך הדף במקום alert של הדפדפן
	let lrNotice = $state<{ kind: "success" | "error"; text: string } | null>(null);
	let lrNoticeTimer: ReturnType<typeof setTimeout> | undefined;
	function showLrNotice(kind: "success" | "error", text: string) {
		lrNotice = { kind, text };
		clearTimeout(lrNoticeTimer);
		lrNoticeTimer = setTimeout(() => (lrNotice = null), 8000);
	}
	// דחייה מהכרטיס: לחיצה על "דחה" פותחת מיד תיבת הודעה עם הטיוטה שתישלח למבקש.
	// משם האדמין עורך ושולח, או דוחה בלי הודעה בכלל. הטיוטה = הנוסח האוטומטי של השרת.
	let lrRejectId = $state("");
	let lrRejectText = $state("");
	function openLrReject(msg: LrMsg) {
		if (!msg.lr) return;
		lrConfirmId = "";
		lrRejectId = msg.id;
		lrRejectText = locationDecisionMessage("reject", msg.lr.location, msg.lr.city).description;
	}
	function closeLrReject() {
		lrRejectId = "";
		lrRejectText = "";
	}
	async function decideLocationRequest(
		msg: LrMsg,
		decision: "approve" | "reject",
		opts: { message?: string; noMessage?: boolean } = {},
	) {
		if (!msg.lr || lrBusyId) return;
		const { location, city, lat, lng, requesterId } = msg.lr;
		lrConfirmId = "";
		lrBusyId = msg.id;
		try {
			const fd = new FormData();
			fd.set("msgId", msg.dbId ?? "");
			fd.set("location", location);
			fd.set("city", city);
			if (decision === "reject") {
				if (opts.noMessage) fd.set("noMessage", "1");
				else if (opts.message?.trim()) fd.set("message", opts.message.trim());
			}
			if (lat != null && lng != null) {
				fd.set("lat", String(lat));
				fd.set("lng", String(lng));
			}
			fd.set("requesterId", requesterId);
			const res = await fetch(
				`?/${decision === "approve" ? "approveLocationRequest" : "rejectLocationRequest"}`,
				{ method: "POST", body: fd, headers: { "x-sveltekit-action": "true" } },
			);
			const result = deserialize(await res.text());
			if (result.type === "success") {
				// ההתראה סומנה "טופל" ב-DB (נשארת בהיסטוריה) - מסירים מהתצוגה הנוכחית
				messages = messages.filter((m) => m.id !== msg.id);
				if (lrRejectId === msg.id) closeLrReject();
				showLrNotice(
					"success",
					decision === "approve"
						? tFn("profile.lr_approved", { location })
						: opts.noMessage
							? tFn("profile.lr_rejected_silent", { location })
							: tFn("profile.lr_rejected", { location }),
				);
			} else {
				const errMsg =
					result.type === "failure"
						? String((result.data as { lrError?: string })?.lrError ?? tFn("profile.lr_error"))
						: tFn("profile.lr_error");
				showLrNotice("error", errMsg);
			}
		} catch {
			showLrNotice("error", tFn("profile.lr_network"));
		} finally {
			lrBusyId = "";
		}
	}
	// אישור/דחיית בקשת פרסום מתוך כרטיס ההתראה. מצב הטעינה, אישור-הדחייה
	// וההודעה חוזרים לאותם משתנים של בקשת מיקום: הודעה היא או בקשת מיקום
	// או בקשת פרסום, אף פעם לא שתיהן, ולכן אין התנגשות ואין UI כפול.
	type AdMsg = { id: string; dbId?: string; adSubId?: string; adTitle?: string };
	async function decideAdSubmission(msg: AdMsg, decision: "approve" | "reject") {
		if (!msg.adSubId || lrBusyId) return;
		lrConfirmId = "";
		lrBusyId = msg.id;
		try {
			const fd = new FormData();
			fd.set("msgId", msg.dbId ?? "");
			fd.set("adId", msg.adSubId);
			const res = await fetch(
				`?/${decision === "approve" ? "approveAdSubmission" : "rejectAdSubmission"}`,
				{ method: "POST", body: fd, headers: { "x-sveltekit-action": "true" } },
			);
			const result = deserialize(await res.text());
			if (result.type === "success") {
				// ההתראה סומנה "טופל" בשרת - יורדת מהרשימה הפעילה לכאן ולכל מכשיר אחר
				messages = messages.filter((m) => m.id !== msg.id);
				const title = msg.adTitle ?? "";
				// שדרוג של פרסומת קיימת: השרת מחזיר את כותרת הישנה שירדה מהאתר
				const old = String(
					(result.data as { adReplacedTitle?: string })?.adReplacedTitle ?? "",
				);
				showLrNotice(
					"success",
					decision === "approve"
						? old
							? tFn("profile.ad_approved_replaced", { title, old })
							: tFn("profile.ad_approved", { title })
						: tFn("profile.ad_rejected", { title }),
				);
			} else {
				const errMsg =
					result.type === "failure"
						? String((result.data as { adError?: string })?.adError ?? tFn("profile.ad_error"))
						: tFn("profile.ad_error");
				showLrNotice("error", errMsg);
			}
		} catch {
			showLrNotice("error", tFn("profile.lr_network"));
		} finally {
			lrBusyId = "";
		}
	}

	// אישור/דחיית בקשת רכז מתוך כרטיס ההתראה - אותה פעולה של "בקשות להיות רכז"
	// בעמוד הניהול, בלי לנווט אליו. משתמש באותם מצב-טעינה/אישור-דחייה/משוב.
	type CoordReq = {
		requestId: string;
		requesterId: string;
		phone: string;
		name: string;
		areas: string;
	};
	type CoordMsg = { id: string; dbId?: string; coordReq?: CoordReq };
	async function decideCoordinatorRequest(msg: CoordMsg, decision: "approve" | "reject") {
		if (!msg.coordReq || lrBusyId) return;
		const { requestId, requesterId, phone, areas, name } = msg.coordReq;
		lrConfirmId = "";
		lrBusyId = msg.id;
		try {
			const fd = new FormData();
			fd.set("msgId", msg.dbId ?? "");
			fd.set("requestId", requestId);
			fd.set("requesterId", requesterId);
			fd.set("phone", phone);
			fd.set("areas", areas);
			const res = await fetch(
				`?/${decision === "approve" ? "approveCoordRequest" : "rejectCoordRequest"}`,
				{ method: "POST", body: fd, headers: { "x-sveltekit-action": "true" } },
			);
			const result = deserialize(await res.text());
			if (result.type === "success") {
				// ההתראה סומנה כטופלה ונקראה בשרת - יורדת מהרשימה כאן ובכל מכשיר אחר
				messages = messages.filter((m) => m.id !== msg.id);
				const who = String((result.data as { coordName?: string })?.coordName ?? "") || name;
				const where = String((result.data as { coordAreas?: string })?.coordAreas ?? "") || areas;
				showLrNotice(
					"success",
					decision === "approve"
						? tFn("profile.coord_approved", { name: who, areas: where })
						: tFn("profile.coord_rejected", { name: who }),
				);
			} else {
				const errMsg =
					result.type === "failure"
						? String((result.data as { coordError?: string })?.coordError ?? tFn("profile.coord_error"))
						: tFn("profile.coord_error");
				// בקשה שכבר הוכרעה: ההתראה כבר סומנה בשרת, ולכן יורדת גם כאן
				if (result.type === "failure" && result.status === 404) {
					messages = messages.filter((m) => m.id !== msg.id);
				}
				showLrNotice("error", errMsg);
			}
		} catch {
			showLrNotice("error", tFn("profile.lr_network"));
		} finally {
			lrBusyId = "";
		}
	}

	// אישור/דחיית בקשת גישה ללוח פנויים / בקשת שדכן מערכת מתוך כרטיס ההתראה -
	// אותה פעולה של דף /admin/singles-review, בלי לנווט אליו. משתמש באותם
	// מצב-טעינה/אישור-דחייה/משוב של שאר הבקשות.
	type SinglesReq = { kind: "singles_access" | "matchmaker_request"; requestId: string; name: string };
	// אישור/דחיית כרטיס פנויים (בדיקת צניעות) מכרטיס ההתראה "פנוי חדש" - אותה
	// פעולה של דף /admin/singles-review, בלי לנווט אליו. הדף נשאר זמין (כפתור
	// "לבדיקת הכרטיס") למי שרוצה לראות את התמונות לפני ההחלטה.
	type SinglesCardMsg = { id: string; dbId?: string; singlesItemId?: string; kind?: string; handled?: boolean };
	async function decideSinglesCard(msg: SinglesCardMsg, decision: "approve" | "reject") {
		if (!msg.singlesItemId || lrBusyId) return;
		lrConfirmId = "";
		lrBusyId = msg.id;
		try {
			const fd = new FormData();
			fd.set("msgId", msg.dbId ?? "");
			fd.set("cardId", msg.singlesItemId);
			const res = await fetch(`?/${decision === "approve" ? "approveSinglesCard" : "rejectSinglesCard"}`, {
				method: "POST",
				body: fd,
				headers: { "x-sveltekit-action": "true" },
			});
			const result = deserialize(await res.text());
			if (result.type === "success") {
				messages = messages.filter((m) => m.id !== msg.id);
				const label = String((result.data as { singlesCardLabel?: string })?.singlesCardLabel ?? "");
				showLrNotice(
					"success",
					decision === "approve"
						? tFn("profile.singles_card_approved", { label })
						: tFn("profile.singles_card_rejected", { label }),
				);
			} else {
				const errMsg =
					result.type === "failure"
						? String((result.data as { singlesCardError?: string })?.singlesCardError ?? tFn("profile.singles_card_error"))
						: tFn("profile.singles_card_error");
				// כרטיס שכבר הוכרע: ההתראה סומנה בשרת, ולכן יורדת גם כאן
				if (result.type === "failure" && result.status === 404) {
					messages = messages.filter((m) => m.id !== msg.id);
				}
				showLrNotice("error", errMsg);
			}
		} catch {
			showLrNotice("error", tFn("profile.lr_network"));
		} finally {
			lrBusyId = "";
		}
	}

	// אישור/דחיית משאלה לכותל מכרטיס ההתראה "משאלה חדשה" - אותה פעולה של
	// "משאלות ממתינות לאישור" בעמוד הניהול, בלי לנווט אליו.
	type WishMsg = { id: string; dbId?: string; wishId?: string; wishText?: string };
	async function decideWish(msg: WishMsg, decision: "approve" | "reject") {
		if (!msg.wishId || lrBusyId) return;
		lrConfirmId = "";
		lrBusyId = msg.id;
		try {
			const fd = new FormData();
			fd.set("msgId", msg.dbId ?? "");
			fd.set("wishId", msg.wishId);
			const res = await fetch(`?/${decision === "approve" ? "approveWishRequest" : "rejectWishRequest"}`, {
				method: "POST",
				body: fd,
				headers: { "x-sveltekit-action": "true" },
			});
			const result = deserialize(await res.text());
			if (result.type === "success") {
				messages = messages.filter((m) => m.id !== msg.id);
				showLrNotice("success", tFn(decision === "approve" ? "profile.wish_approved" : "profile.wish_rejected"));
			} else {
				const errMsg =
					result.type === "failure"
						? String((result.data as { wishError?: string })?.wishError ?? tFn("profile.wish_error"))
						: tFn("profile.wish_error");
				if (result.type === "failure" && result.status === 404) {
					messages = messages.filter((m) => m.id !== msg.id);
				}
				showLrNotice("error", errMsg);
			}
		} catch {
			showLrNotice("error", tFn("profile.lr_network"));
		} finally {
			lrBusyId = "";
		}
	}

	type SinglesReqMsg = { id: string; dbId?: string; singlesReq?: SinglesReq };
	async function decideSinglesRequest(msg: SinglesReqMsg, decision: "approve" | "reject") {
		if (!msg.singlesReq || lrBusyId) return;
		const { kind, requestId, name } = msg.singlesReq;
		const isAccess = kind === "singles_access";
		lrConfirmId = "";
		lrBusyId = msg.id;
		try {
			const fd = new FormData();
			fd.set("msgId", msg.dbId ?? "");
			fd.set("requestId", requestId);
			const action = isAccess
				? decision === "approve" ? "approveSinglesAccess" : "rejectSinglesAccess"
				: decision === "approve" ? "approveMatchmakerRequest" : "rejectMatchmakerRequest";
			const res = await fetch(`?/${action}`, {
				method: "POST",
				body: fd,
				headers: { "x-sveltekit-action": "true" },
			});
			const result = deserialize(await res.text());
			if (result.type === "success") {
				// ההתראה סומנה כטופלה בשרת (אצל כל המנהלים) - יורדת מהרשימה כאן ובכל מכשיר
				messages = messages.filter((m) => m.id !== msg.id);
				const who = String((result.data as { singlesReqName?: string })?.singlesReqName ?? "") || name;
				showLrNotice(
					"success",
					isAccess
						? decision === "approve"
							? tFn("profile.access_approved", { name: who })
							: tFn("profile.access_rejected", { name: who })
						: decision === "approve"
							? tFn("profile.mm_approved", { name: who })
							: tFn("profile.mm_rejected", { name: who }),
				);
			} else {
				const errMsg =
					result.type === "failure"
						? String((result.data as { singlesReqError?: string })?.singlesReqError ?? tFn("profile.access_error"))
						: tFn("profile.access_error");
				// בקשה שכבר הוכרעה: ההתראה כבר סומנה בשרת, ולכן יורדת גם כאן
				if (result.type === "failure" && result.status === 404) {
					messages = messages.filter((m) => m.id !== msg.id);
				}
				showLrNotice("error", errMsg);
			}
		} catch {
			showLrNotice("error", tFn("profile.lr_network"));
		} finally {
			lrBusyId = "";
		}
	}

	// ===== סימון התראת מערכת ב"קריאות שכונה שפרסמתי" כנקראה =====
	// הכרטיס נעלם מהרשימה, והסימון נשמר בשרת כדי שלא יחזור ברענון או במכשיר אחר.
	let communityReqs = $state(untrack(() => (data.communityRequests ?? []).slice()));
	let alertBusyId = $state("");
	// כרטיס ב"קריאות שכונה שפרסמתי" שנפתח לקריאה מלאה (התיאור מקוצר ל-2 שורות כברירת מחדל)
	let expandedReqId = $state<string | null>(null);
	async function dismissCommunityAlert(id: string) {
		if (alertBusyId) return;
		alertBusyId = id;
		try {
			const fd = new FormData();
			fd.set("id", id);
			const res = await fetch("?/dismissCommunityAlert", {
				method: "POST",
				body: fd,
				headers: { "x-sveltekit-action": "true" },
			});
			const result = deserialize(await res.text());
			if (result.type === "success") {
				communityReqs = communityReqs.filter((r) => r.id !== id);
				showLrNotice("success", tFn("profile.alert_dismissed"));
			} else {
				const errMsg =
					result.type === "failure"
						? String((result.data as { alertError?: string })?.alertError ?? tFn("profile.alert_error"))
						: tFn("profile.alert_error");
				showLrNotice("error", errMsg);
			}
		} catch {
			showLrNotice("error", tFn("profile.lr_network"));
		} finally {
			alertBusyId = "";
		}
	}

	// ===== מענה אוטומטי לגולש מכרטיס תקלה =====
	// בניגוד ל"כתוב לגולש" (טיוטה לעריכה), כאן ההודעה המוכנה נשלחת מיד לצ'אט הפנימי
	// של הגולש (הנוסח נבנה בשרת - action errorAutoReply). אחרי הצלחה הכרטיס מציג
	// "נשלח מענה" והכפתור נעלם - הסימון נשמר בשרת, כך שגם במכשיר אחר לא ישלחו פעמיים.
	let autoReplyBusyId = $state("");
	function autoRepliedAt(raw: string | undefined): string {
		try {
			return String(JSON.parse(raw || "{}")?.auto_replied_at ?? "");
		} catch {
			return "";
		}
	}
	async function errorAutoReply(req: { id: string; extra_fields?: string }, actorName: string) {
		if (autoReplyBusyId) return;
		if (!confirm(`לשלוח עכשיו ל${actorName || "גולש"} הודעה מוכנה שהתקלה טופלה?`)) return;
		autoReplyBusyId = req.id;
		try {
			const fd = new FormData();
			fd.set("id", req.id);
			const res = await fetch("?/errorAutoReply", {
				method: "POST",
				body: fd,
				headers: { "x-sveltekit-action": "true" },
			});
			const result = deserialize(await res.text());
			if (result.type === "success") {
				const d = result.data as { auto_replied_at?: string; message?: string } | undefined;
				let ef: Record<string, unknown> = {};
				try { ef = JSON.parse(req.extra_fields || "{}") ?? {}; } catch { /* ריק */ }
				const extra_fields = JSON.stringify({ ...ef, auto_replied_at: d?.auto_replied_at ?? new Date().toISOString() });
				communityReqs = communityReqs.map((r) => (r.id === req.id ? { ...r, extra_fields } : r));
				showLrNotice("success", d?.message ?? "✅ המענה נשלח לגולש");
			} else {
				const errMsg =
					result.type === "failure"
						? String((result.data as { alertError?: string })?.alertError ?? "שגיאה בשליחת המענה")
						: "שגיאה בשליחת המענה";
				showLrNotice("error", errMsg);
			}
		} catch {
			showLrNotice("error", tFn("profile.lr_network"));
		} finally {
			autoReplyBusyId = "";
		}
	}

	// ביטול החלטה שכבר התקבלה ("לחצתי אישור בטעות") - מהיסטוריית ההודעות שטופלו.
	// השרת מחזיר את הבקשה לממתינות ומוחק את הודעת ההחלטה מהמבקש; כאן משקפים
	// מקומית: ההודעה חוזרת לרשימה הפעילה עם כפתורי אשר/דחה.
	async function undoLocationRequest(msg: LrMsg) {
		if (!msg.lrUndo || lrBusyId) return;
		const { location, city, lat, lng, requesterId, decision } = msg.lrUndo;
		lrBusyId = msg.id;
		try {
			const fd = new FormData();
			fd.set("msgId", msg.dbId ?? "");
			fd.set("location", location);
			fd.set("city", city);
			fd.set("requesterId", requesterId);
			fd.set("decision", decision);
			const res = await fetch("?/undoLocationRequest", {
				method: "POST",
				body: fd,
				headers: { "x-sveltekit-action": "true" },
			});
			const result = deserialize(await res.text());
			if (result.type === "success") {
				messages = messages.map((m) =>
					m.id === msg.id
						? {
								...m,
								handled: false,
								lr: { location, city, lat, lng, requesterId },
								lrUndo: undefined,
								from: `📍 ${((m as LrMsg).from ?? "").replace(/^[✅❌📍]+\s*(טופל\s*\([^)]*\)\s*·\s*)?/, "")}`,
							}
						: m,
				);
				showLrNotice("success", tFn("profile.lr_undone", { location }));
			} else {
				const errMsg =
					result.type === "failure"
						? String((result.data as { lrError?: string })?.lrError ?? tFn("profile.lr_error"))
						: tFn("profile.lr_error");
				showLrNotice("error", errMsg);
			}
		} catch {
			showLrNotice("error", tFn("profile.lr_network"));
		} finally {
			lrBusyId = "";
		}
	}
	// הודעה אישית עבור טיוטת פרסומת - מופיעה למעלה אם יש טיוטה.
	// כוללת תזכורת על חלון העריכה החינמי (היום עד 23:59) או שהוא פג.
	let freeEditInfo = $derived.by(() => {
		try {
			const raw = typeof localStorage !== "undefined" ? localStorage.getItem("ad_paid_at") : null;
			if (!raw) return null;
			const paidAt = new Date(raw);
			if (isNaN(paidAt.getTime())) return null;
			const endOfPaidDay = new Date(paidAt);
			endOfPaidDay.setHours(23, 59, 59, 999);
			const expired = Date.now() > endOfPaidDay.getTime();
			const dateStr = endOfPaidDay.toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit" });
			return { expired, dateStr };
		} catch { return null; }
	});

	// התראות "כרטיס פנויים ממתין לאישור" נחשבות טופלו ברגע שאין יותר כרטיסים ממתינים.
	// אז הן יורדות מההתראות הפעילות (ומספירת שלא-נקראו) ועוברות להיסטוריית ההודעות עם וי ירוק.
	let pendingSinglesCount = $derived(data.pendingSinglesCount ?? 0);
	let pendingSinglesRefs = $derived((data as { pendingSinglesRefs?: PendingSinglesRef[] }).pendingSinglesRefs ?? []);
	let pendingAccessCount = $derived((data as { pendingAccessCount?: number }).pendingAccessCount ?? 0);
	let pendingMatchmakerCount = $derived((data as { pendingMatchmakerCount?: number }).pendingMatchmakerCount ?? 0);
	function isHandledMsg(m: { id: string; kind?: string; handled?: boolean; singlesItemId?: string; createdMs?: number }): boolean {
		// בקשת מיקום/שכונה שכבר אושרה/נדחתה (extra_fields.handled) - יורדת מההתראות
		// הפעילות (ומספירת "שלא נקראו") ועוברת להיסטוריית ההודעות שטופלו
		if (m.handled) return true;
		// התראת פנוי חדש: טופלה כשהכרטיס *שלה* כבר לא ממתין (לא "כשאין אף ממתין" -
		// אחרת כרטיס חדש אחד היה מחזיר את כל ההתראות הישנות ומקפיץ את הבאדג')
		if (m.kind === "singles_review") {
			if (pendingSinglesCount === 0) return true;
			return isSinglesReviewHandled(m.singlesItemId ?? "", m.createdMs ?? 0, pendingSinglesRefs);
		}
		// התראה ישנה על בקשת גישה/שדכנות שכבר הוכרעה בדף האישור לפני שהסימון היה קיים
		if (m.kind === "singles_access") return pendingAccessCount === 0;
		if (m.kind === "matchmaker_request") return pendingMatchmakerCount === 0;
		return false;
	}

	let visibleMessages = $derived.by(() => {
		void nowTs;
		return messages.filter((m) => {
			// מצב מקומי (localStorage) או מצב מהשרת (חוצה-מכשירים) - איחוד: מספיק שאחד מהם מסתיר
			if (deletedMsgs.has(m.id) || (m as { srvRead?: boolean }).srvRead) return false;
			if (archivedMsgs.has(m.id) || (m as { srvArchived?: boolean }).srvArchived) return false;
			if (isHandledMsg(m)) return false; // טופלה → להיסטוריה
			const sn = snoozedMsgs[m.id];
			if (sn && sn > nowTs) return false;
			const srvSn = (m as { srvSnooze?: number }).srvSnooze ?? 0;
			if (srvSn && srvSn > nowTs) return false;
			return true;
		});
	});
	let archivedList = $derived(
		messages.filter(
			(m) =>
				(archivedMsgs.has(m.id) || (m as { srvArchived?: boolean }).srvArchived) &&
				!deletedMsgs.has(m.id) &&
				!(m as { srvRead?: boolean }).srvRead,
		),
	);
	// הודעות שטופלו (התראות פנויים אחרי שכל הממתינים אושרו/נדחו) - לא מחוקות, מוצגות בהיסטוריה.
	// srvRead: הודעה שנמחקה/נקראה בשרת (חוצה-מכשירים) לא תופיע כאן במכשיר אחר.
	let handledList = $derived(
		messages.filter(
			(m) =>
				isHandledMsg(m) &&
				!deletedMsgs.has(m.id) &&
				!(m as { srvRead?: boolean }).srvRead,
		),
	);
	let displayedMessages = $derived.by(() => {
		void nowTs;
		const base = visibleMessages;
		if (!adDraft) return base;
		// אם המשתמש סיים את העריכה (100%) - לא צריך להציג nag "סיים את עריכתו".
		// הוא יראה את כרטיס "פרסומת בעריכה" למטה אם ירצה להמשיך לפרסום.
		if (adDraftProgress >= 100) return base;
		// הפרסומת כבר נשלחה לאישור. הטיוטה נשארת כדי שאפשר יהיה לערוך
		// אותה בהמשך, אבל אחוז ההשלמה סופר גם שדות רשות (לוגו, כתובת),
		// ולכן פרסומת שנשלחה במלואה הציגה "50% הושלמו" ונדנדה בלי סיבה.
		if (adDraftSubmitted) return base;
		// מכבד את אותן פעולות (מחיקה/ארכיון/הזכר) כמו הודעות רגילות
		if (deletedMsgs.has("draft")) return base;
		if (archivedMsgs.has("draft")) return base;
		const sn = snoozedMsgs["draft"];
		if (sn && sn > nowTs) return base;
		let extraTxt = "";
		if (freeEditInfo) {
			extraTxt = freeEditInfo.expired
				? tFn("profile.free_edit_expired", { date: freeEditInfo.dateStr })
				: tFn("profile.free_edit_left", { date: freeEditInfo.dateStr });
		}
		const draftMsg = {
			id: "draft",
			from: tFn("profile.draft_from"),
			text: tFn("profile.draft_text", { title: adDraft.title || tFn("profile.untitled"), progress: adDraftProgress }) + extraTxt,
			time: tFn("profile.now"),
			read: false,
			isDraft: true,
		};
		return [draftMsg, ...base];
	});
	let unreadCount = $derived(displayedMessages.filter((m) => !m.read).length);
	let _msgsAutoOpened = false;
	$effect(() => {
		if (!_msgsAutoOpened && unreadCount > 0) {
			showMessages = true;
			_msgsAutoOpened = true;
		}
	});

	// פתיחה אוטומטית של פאנל "פרטיי" אם הפרופיל לא מושלם (סטטוס לא-פטיר)
	let _myInfoAutoOpened = false;
	$effect(() => {
		if (_myInfoAutoOpened) return;
		const u = data.user;
		if (!u) return;
		// עיר ללא שכונות ברשימה → שכונה אינה נדרשת לצורך "פרופיל מושלם"
		const savedCityHasNeighborhoods =
			((data.citiesData as CityEntry[]).find((c) => c.city === u.city)?.neighborhoods ?? []).length > 0;
		const neighborhoodMissing = savedCityHasNeighborhoods && !u.neighborhood?.trim();
		const isIncomplete = !u.name?.trim() || !u.phone?.trim() || !u.city?.trim() || neighborhoodMissing;
		if (isIncomplete) {
			showMyInfo = true;
			_myInfoAutoOpened = true;
		}
	});
	let secTipShow = $state(false);
	let showStatusMenu = $state(false);
	// שגיאת שמירת סטטוס - טוסט חולף, כדי שכשל בשמירה לא יהיה בלתי-נראה
	let statusSaveError = $state(false);
	let statusSaveErrTimer: ReturnType<typeof setTimeout> | undefined;

	async function updateStatus(newStatus: string) {
		const prevStatus = status;
		status = newStatus; // עדכון אופטימי
		showStatusMenu = false;
		// שמירה מיידית ב-Strapi; בכשל - מחזירים את הסטטוס הקודם ומראים שגיאה
		try {
			const formData = new FormData();
			formData.set("status", newStatus);
			const res = await fetch("?/updateStatus", { method: "POST", body: formData });
			if (!res.ok) throw new Error("save failed");
		} catch {
			status = prevStatus;
			statusSaveError = true;
			clearTimeout(statusSaveErrTimer);
			statusSaveErrTimer = setTimeout(() => (statusSaveError = false), 5000);
		}
	}
	// ===== התראות SMS לנייד (מנהלים ורכזים) =====
	// ה-SMS יוצא מהבאקאנד על כל התראת ניהול; כאן רק ההעדפות: כיבוי כללי +
	// בחירת קבוצות. נשמר מיד בכל שינוי (כמו הסטטוס), עם משוב נראה.
	const _smsInit = normalizeSmsPrefs((_ud as any)?.sms_prefs);
	let smsEnabled = $state(_smsInit.enabled);
	let smsGroups = $state<SmsGroup[]>([..._smsInit.groups]);
	let smsSaveState = $state<"idle" | "saving" | "saved" | "error">("idle");
	let smsSaveTimer: ReturnType<typeof setTimeout> | undefined;
	const isCoordinatorUser = $derived(
		((data.user as any)?.coordinator_of?.length ?? 0) > 0,
	);
	const hasMobileForSms = $derived(
		/^0?5\d{8}$/.test(
			String((data.user as any)?.phone ?? "")
				.replace(/\D/g, "")
				.replace(/^972/, "0"),
		),
	);

	async function saveSmsPrefs() {
		smsSaveState = "saving";
		clearTimeout(smsSaveTimer);
		try {
			const fd = new FormData();
			fd.set("sms_enabled", smsEnabled ? "true" : "false");
			for (const g of smsGroups) fd.append("sms_groups", g);
			const res = await fetch("?/saveSmsPrefs", { method: "POST", body: fd });
			if (!res.ok) throw new Error("save failed");
			const result = deserialize(await res.text());
			if (result.type !== "success") throw new Error("save failed");
			smsSaveState = "saved";
		} catch {
			smsSaveState = "error";
		}
		smsSaveTimer = setTimeout(() => (smsSaveState = "idle"), 4000);
	}

	function toggleSmsGroup(g: SmsGroup, on: boolean) {
		smsGroups = on
			? Array.from(new Set([...smsGroups, g]))
			: smsGroups.filter((x) => x !== g);
		saveSmsPrefs();
	}
	let secTipX = $state(0);
	let secTipY = $state(0);
	let secTipIsOpen = $state(false);
	function handleSecMouseMove(e: MouseEvent, isOpen: boolean) {
		secTipX = e.clientX;
		secTipY = e.clientY;
		secTipIsOpen = isOpen;
	}
	let levelTipX = $state(0);
	let levelTipY = $state(0);
	function handleLevelMouseMove(e: MouseEvent) {
		levelTipX = e.clientX;
		levelTipY = e.clientY;
	}
	function scrollToTop() {
		window.scrollTo({ top: 0, behavior: "smooth" });
	}
	function scrollToMessages() {
		showMessages = true;
		setTimeout(() => {
			const el = document.getElementById("sec-messages");
			if (!el) return;
			const top = el.getBoundingClientRect().top + window.scrollY - 80;
			slowScrollTo(top);
		}, 50);
	}
	let saveSuccess = $state(false);
	// משוב לבקשת הוספת שכונה/מיקום: "ok" מוצג כטוסט קטן שנעלם לבד אחרי 4 שניות;
	// "pending"/"resolved" נשארים באנר מתמשך עד סגירה, כי הם דורשים מהמשתמש להבין מצב
	let locationNotice = $state<{ text: string; kind: "ok" | "pending" | "resolved" } | null>(null);
	let locationNoticeTimer: ReturnType<typeof setTimeout> | undefined;
	// תמונת ברירת המחדל תמיד מגוגל (oauth_image). העלאת תמונה או ייבוא מפייסבוק הם
	// דריסה זמנית בלבד; הסרתם מחזירה אוטומטית לתמונת הגוגל.
	const googleImage: string | null = untrack(() => (data as { oauth_image?: string | null }).oauth_image) ?? null;
	let avatarPreview = $state<string | null>(
		_ud?.avatar_url || googleImage || null,
	);
	let avatarBase64 = $state("");
	// דגל שמסמן לשרת למחוק את התמונה המותאמת (avatar_url=null) → נפילה חזרה לגוגל
	let avatarRemove = $state(false);
	// כפתור "הסר תמונה" מוצג רק כשמוצגת תמונה מותאמת, לא כשכבר מוצגת ברירת המחדל מגוגל
	const canRemoveAvatar = $derived(!!avatarPreview && avatarPreview !== googleImage);

	let name = $state(_ud?.name ?? "");
	let email = $state(_ud?.email ?? "");
	let nickname = $state(_ud?.nickname ?? "");
	let phone = $state(_ud?.phone ?? "");

	// נרמול טלפון בעת יציאה מהשדה - מונע פורמטים מבלבלים (+972, רווחים, סוגריים)
	// וממיר לפורמט ישראלי אחיד 05X-XXXXXXX כדי שההתאמה במערכת לא תיכשל.
	function normalizePhoneInput() {
		let d = (phone ?? "").replace(/\D/g, "");
		if (!d) { phone = ""; return; }
		if (d.startsWith("972")) d = "0" + d.slice(3);           // +972-5x → 05x
		else if (d.length === 9 && d[0] !== "0") d = "0" + d;     // 5xxxxxxxx → 05xxxxxxxx
		// הוספת מקף אחרי הקידומת (050-, 02-) לקריאוּת
		if (d.length >= 9 && d.startsWith("05")) phone = d.slice(0, 3) + "-" + d.slice(3);
		else if (d.length >= 9 && d[0] === "0") phone = d.slice(0, 2) + "-" + d.slice(2);
		else phone = d;
	}

	let city = $state(_ud?.city ?? "");
	let neighborhood = $state(_ud?.neighborhood ?? "");
	let cityQuery = $state(_ud?.city ?? "");
	let showCitySuggestions = $state(false);
	let cityHighlightIdx = $state(-1);
	// הוקלד טקסט בשדה העיר אבל לא נבחרה עיר (וגם לא זוהתה אוטומטית) → מציגים הסבר והצעות
	let cityUnresolved = $state(false);
	// רשימת שכונות נפתחת (dropdown מותאם)
	let showNbSuggestions = $state(false);
	// חיפוש בתוך רשימת השכונות - בערים גדולות (ירושלים ~140 שכונות) גלילה
	// ידנית עד שכונה כמו "פת" לוקחת דקות ארוכות; הקלדה מוצאת מיד
	let nbQuery = $state("");

	// פוקוס אוטומטי לשדה חיפוש השכונה כשהרשימה נפתחת. רק בדסקטופ - בנייד
	// פוקוס מקפיץ מקלדת שמסתירה את רוב הרשימה למי שרק רוצה לגלול ולבחור
	function focusOnMount(node: HTMLElement) {
		try {
			if (window.matchMedia("(pointer: fine)").matches) setTimeout(() => node.focus(), 0);
		} catch { /* noop */ }
	}

	function citySuggestions(): string[] {
		const all = (data.citiesData as CityEntry[]).map((c) => c.city);
		return heRank(cityQuery, all, (c) => c, 50);
	}

	// משתמשים שמקלידים את שם העיר במלואה (במקום לבחור מהרשימה) לא אמורים להיתקע:
	// התאמה מדויקת (אחרי נרמול גרשיים/רווחים) נבחרת אוטומטית, וכך גם כתיב
	// מלא/חסר (נתנייה↔נתניה) כשההתאמה חד-משמעית. מחזירה true אם יש עיר נבחרת.
	function resolveTypedCity(allowLoose = true): boolean {
		if (city) return true;
		const q = normalizeHe(cityQuery);
		if (!q) return false;
		const all = (data.citiesData as CityEntry[]).map((c) => c.city);
		const exact = all.find((c) => normalizeHe(c) === q);
		if (exact) {
			pickCity(exact);
			return true;
		}
		if (allowLoose) {
			const loose = all.filter((c) => loosenHe(normalizeHe(c)) === loosenHe(q));
			if (loose.length === 1) {
				pickCity(loose[0]);
				return true;
			}
		}
		return false;
	}

	function pickCity(c: string) {
		city = c;
		cityQuery = c;
		showCitySuggestions = false;
		cityHighlightIdx = -1;
		cityUnresolved = false;
		locationInteracted = true;
		// עיר חדשה נבחרה → אפס את מסלול "לא מצאתי שכונה" ואת הטקסט/פין הישן שלו,
		// והתחל geocoding של העיר ברקע כדי שהמפה (אם תיפתח) תמורכז עליה ולא על ירושלים.
		nbNotFound = false;
		nbPinConfirmed = false;
		nbMapCenter = null;
		customLocation = "";
		customLat = null;
		customLng = null;
		geocodeCityCenter(c);
		// קביעת השכונה לפי העיר שנבחרה
		const nbs = (data.citiesData as CityEntry[]).find((x) => x.city === c)?.neighborhoods ?? [];
		const noReal = nbs.length === 0 || (nbs.length === 1 && nbs[0] === "מרכז");
		if (noReal) {
			// אין שכונות אמיתיות בעיר → "מרכז" מסומן אוטומטית
			neighborhood = "מרכז";
			showNbSuggestions = false;
		} else {
			// יש שכונות → פתח מיד את הרשימה כדי שהמשתמש יבחר
			neighborhood = "";
			nbQuery = "";
			showNbSuggestions = true;
		}
	}

	function pickNeighborhood(n: string) {
		neighborhood = n;
		showNbSuggestions = false;
		nbQuery = "";
		locationInteracted = true;
		nbNotFound = false;
		// בחירת שכונה אמיתית מבטלת בקשת מיקום חופשי שהוקלדה - השתיים מוציאות זו את זו,
		// כך שהשמירה לא תשלח בטעות בקשה ישנה ותשאיר את המשתמש "תקוע" בהודעת בטיפול.
		customLocation = "";
		customLat = null;
		customLng = null;
		// נקה פין מקומי ישן של מיקום מותאם - אחרת הוא ירשם מחדש כשכונה בטעינה הבאה
		// למרות שהשרת דחה את הרשומה הממתינה.
		try { localStorage.removeItem(MY_PIN_LS_KEY); } catch {}
	}

	// "לא מצאתי את השכונה שלי" → חשיפת תיבת שם השכונה + מפה ממורכזת על העיר הנבחרת
	function pickNeighborhoodNotFound() {
		neighborhood = "";
		showNbSuggestions = false;
		locationInteracted = true;
		nbNotFound = true;
		nbPinConfirmed = false;
		// ודא שיש מרכז מפה לעיר הזו (אם ה-geocoding מבחירת העיר עדיין לא חזר/לא רץ)
		if (!nbMapCenter && city && !hasPreciseCoords(undefined, city)) geocodeCityCenter(city);
	}

	function onCityInputKey(e: KeyboardEvent) {
		const list = citySuggestions();
		if (e.key === "ArrowDown") {
			e.preventDefault();
			showCitySuggestions = true;
			cityHighlightIdx = Math.min(cityHighlightIdx + 1, list.length - 1);
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			cityHighlightIdx = Math.max(cityHighlightIdx - 1, 0);
		} else if (e.key === "Enter") {
			if (cityHighlightIdx >= 0 && list[cityHighlightIdx]) {
				e.preventDefault();
				pickCity(list[cityHighlightIdx]);
			} else if (list.length === 1) {
				e.preventDefault();
				pickCity(list[0]);
			}
		} else if (e.key === "Escape") {
			showCitySuggestions = false;
		}
	}
	let business = $state(_ud?.business ?? "");
	// בחירת "ללא עסק או שירות עצמאי" ממלאת את שדה העסק (כך הפרופיל מגיע ל-100%);
	// מעבר משם מנקה את ערך-הדגל כדי לא להשאיר אותו בטעות.
	$effect(() => {
		if (businessType === "none" && business !== NO_BUSINESS) business = NO_BUSINESS;
		else if (businessType !== "none" && business === NO_BUSINESS) business = "";
	});
	let customLocation = $state("");
	let customLat = $state<number | null>(null);
	let customLng = $state<number | null>(null);
	let locationInteracted = $state(false);
	// המשתמש לחץ במפורש "לא מצאתי את השכונה שלי" → חושפים תיבת שם שכונה + מפה ממורכזת על עירו
	let nbNotFound = $state(false);
	// במסלול "לא מצאתי שכונה" המפה באה ראשונה ותיבת השם נחשפת רק אחרי "אישור המיקום" -
	// כך המילוי האוטומטי של שם השכונה מהמפה רץ לפני שהמשתמש מקליד משהו בעצמו
	// (משתמש שהקליד קודם כתב את כתובת הרחוב שלו במקום שם שכונה, 17.9.2026).
	let nbPinConfirmed = $state(false);
	// הטקסט שהוקלד נראה כמו כתובת רחוב (מסתיים במספר בית / מתחיל ב"רחוב") ולא כשם שכונה
	const looksLikeAddress = $derived.by(() => {
		const s = customLocation.trim();
		return /\d+\s*[א-ת]?$/.test(s) || /^(רח'|רח\.|רחוב|שד'|שדרות|סמטת)\s/.test(s);
	});
	// מרכז חלופי לעיר שאין לה קואורדינטה מובנית (נגזר ב-geocoding), כדי שהמפה
	// תיפתח על העיר הנבחרת ולא על ירושלים כברירת מחדל.
	let nbMapCenter = $state<[number, number] | null>(null);

	// geocoding של שם העיר → מרכז המפה. best-effort ורק כשאין לעיר קואורדינטה מובנית.
	// נקרא ברקע בעת בחירת עיר, כך שהמרכז מוכן עוד לפני שהמשתמש פותח את המפה.
	async function geocodeCityCenter(c: string) {
		if (!c || hasPreciseCoords(undefined, c)) { nbMapCenter = null; return; }
		try {
			const res = await fetch(`/api/geocode?q=${encodeURIComponent(c)}`);
			if (!res.ok) return;
			const r = await res.json();
			// מתעלמים מתוצאה מיושנת אם המשתמש כבר עבר לעיר אחרת
			if (c === city && typeof r?.lat === "number" && typeof r?.lng === "number") {
				nbMapCenter = [r.lat, r.lng];
			}
		} catch { /* נכשל - המפה תיפול לברירת המחדל */ }
	}

	// המשתמש אישר מיקום שכונה על המפה (לחץ "אישור המיקום"):
	// 1) אם עדיין לא הוקלד שם שכונה - ננסה למלא אותו אוטומטית מ-reverse geocoding.
	// 2) נגלול מעט למטה כדי שימשיך למלא את שאר הפרטים (המפה כבר מוקפאת בתוך הרכיב).
	async function handleNbConfirm(la: number, ln: number) {
		if (!customLocation.trim()) {
			try {
				const res = await fetch(`/api/reverse-geocode?lat=${la}&lng=${ln}`);
				if (res.ok) {
					const j = await res.json();
					const nb = (j?.neighborhood ?? "").toString().trim();
					// ממלאים רק אם המשתמש עדיין לא הקליד בעצמו בינתיים
					if (nb && !customLocation.trim()) customLocation = nb;
				}
			} catch { /* best effort - נשאיר למשתמש להקליד */ }
		}
		// במסלול "לא מצאתי שכונה" תיבת השם נחשפת רק עכשיו - ממולאת מהמפה, לאישור או תיקון
		nbPinConfirmed = true;
		// גלילה עדינה קדימה כדי לחשוף את שדות ההמשך
		setTimeout(() => slowScrollTo(window.scrollY + 320, 700), 150);
	}

	// ---- סימון עצמי של מיקום הישוב על המפה (כשהמפה לא מדויקת) ----
	let showCityPin = $state(false);
	let cityPinLat = $state<number | null>(null);
	let cityPinLng = $state<number | null>(null);
	let savingCityPin = $state(false);
	let cityPinSaved = $state(false);
	let cityPinAlreadyPending = $state(false);
	// השכונה כבר קיימת ומאושרת → הודעה כנה ("כבר מופיעה"), לא "ממתין לאישור"
	let cityPinAlreadyApproved = $state(false);
	let cityPinError = $state("");
	// המפה כבר מדויקת לישוב? (אם לא - נציע למשתמש לסמן בעצמו)
	let cityHasCoords = $derived(hasPreciseCoords(neighborhood, city));

	async function saveCityPin() {
		if (cityPinLat == null || cityPinLng == null) {
			cityPinError = tFn("profile.pin_error_mark");
			return;
		}
		if (!city) {
			cityPinError = tFn("profile.pin_error_city");
			return;
		}
		savingCityPin = true;
		cityPinError = "";
		const nb = neighborhood || "מרכז";
		const pin = { name: nb, city, lat: cityPinLat, lng: cityPinLng };
		try {
			// 1) רשומת שכונה ממתינה - לאחר אישור אדמין תתקן את המפה לכל תושבי הישוב
			const res = await fetch("/api/neighborhoods", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(pin),
			});
			const r = await res.json();
			if (!r?.success) {
				cityPinError = r?.message || tFn("profile.pin_save_failed");
				savingCityPin = false;
				return;
			}
			// 2) תיקון מיידי למפה של המשתמש עצמו - רישום מקומי + שמירה במכשיר
			registerDynamicNeighborhoods([pin]);
			try { localStorage.setItem(MY_PIN_LS_KEY, JSON.stringify(pin)); } catch {}
			cityPinSaved = true;
			cityPinAlreadyPending = !!r.alreadyPending;
			cityPinAlreadyApproved = !!r.alreadyApproved;
		} catch {
			cityPinError = tFn("profile.pin_save_error");
		}
		savingCityPin = false;
	}
	let family_status = $state(_ud?.family_status ?? "");
	let gender = $state(_ud?.gender ?? "");
	let whatsappMatches = $derived(findWhatsAppGroups(city, neighborhood));
	const birthParts = (_ud?.birth_date ?? "").split("-");
	let birthYear = $state(birthParts[0] ?? "");
	let birthMonth = $state(
		birthParts[1] ? String(parseInt(birthParts[1])) : "",
	);
	let birthDay = $state(birthParts[2] ? String(parseInt(birthParts[2])) : "");
	let notifications = $state(_ud?.notifications !== 0);
	let security_question = $state(_ud?.security_question ?? "");
	let security_answer = $state(_ud?.security_answer ?? "");
	let securityAnswerConfirmed = $state(false);
	let security_question_2 = $state((_ud as any)?.security_question_2 ?? "");
	let security_answer_2 = $state((_ud as any)?.security_answer_2 ?? "");
	let securityAnswer2Confirmed = $state(false);

	function confirmSecurityAnswer() {
		if (!security_question || !security_answer.trim()) return;
		securityAnswerConfirmed = true;
	}
	function confirmSecurityAnswer2() {
		if (!security_question_2 || !security_answer_2.trim()) return;
		securityAnswer2Confirmed = true;
	}
	let status = $state((_ud as any)?.status ?? "active");

	// ===== ערך תצוגה בלוח המכוונים: מתעדכן אחרי שמירה מוצלחת בלבד =====
	let savedCity         = $state(_ud?.city ?? "");
	let savedNeighborhood = $state(_ud?.neighborhood ?? "");

	// ===== אזהרת שינויים לא-שמורים =====
	const initialSnapshot = {
		name:              _ud?.name ?? "",
		email:             _ud?.email ?? "",
		nickname:          _ud?.nickname ?? "",
		phone:             _ud?.phone ?? "",
		city:              _ud?.city ?? "",
		neighborhood:      _ud?.neighborhood ?? "",
		business:          _ud?.business ?? "",
		family_status:     _ud?.family_status ?? "",
		gender:            _ud?.gender ?? "",
		birth_date:        _ud?.birth_date ?? "",
		notifications:     _ud?.notifications !== 0,
		security_question:   _ud?.security_question ?? "",
		security_answer:     _ud?.security_answer ?? "",
		security_question_2: (_ud as any)?.security_question_2 ?? "",
		security_answer_2:   (_ud as any)?.security_answer_2 ?? "",
		status:              (_ud as any)?.status ?? "active",
		avatar_url:        _ud?.avatar_url ?? null,
	};
	let suppressDirtyCheck = $state(false);

	let composedBirth = $derived(
		(birthYear || birthMonth || birthDay)
			? `${birthYear}-${String(birthMonth).padStart(2, '0')}-${String(birthDay).padStart(2, '0')}`
			: ""
	);

	let isDirty = $derived(
		isEditing && !suppressDirtyCheck && (
			name              !== initialSnapshot.name              ||
			email             !== initialSnapshot.email             ||
			nickname          !== initialSnapshot.nickname          ||
			phone             !== initialSnapshot.phone             ||
			city              !== initialSnapshot.city              ||
			neighborhood      !== initialSnapshot.neighborhood      ||
			business          !== initialSnapshot.business          ||
			family_status     !== initialSnapshot.family_status     ||
			gender            !== initialSnapshot.gender            ||
			composedBirth     !== initialSnapshot.birth_date        ||
			notifications     !== initialSnapshot.notifications     ||
			security_question   !== initialSnapshot.security_question   ||
			security_answer     !== initialSnapshot.security_answer     ||
			security_question_2 !== initialSnapshot.security_question_2 ||
			security_answer_2   !== initialSnapshot.security_answer_2   ||
			status              !== initialSnapshot.status              ||
			!!avatarBase64
		)
	);

	$effect(() => {
		function onBeforeUnload(e: BeforeUnloadEvent) {
			if (isDirty) {
				e.preventDefault();
				e.returnValue = "";
			}
		}
		window.addEventListener("beforeunload", onBeforeUnload);
		return () => window.removeEventListener("beforeunload", onBeforeUnload);
	});

	beforeNavigate(({ cancel, to }) => {
		if (!isDirty) return;
		const target = to?.url?.pathname ?? "";
		if (target === page.url.pathname) return;
		const ok = window.confirm(
			tFn("profile.unsaved_confirm")
		);
		if (!ok) cancel();
	});

	// ===== מאגר 12 ההמלצות =====
	let allRecs = $derived<DailyRec[]>([
		{
			id: "biz_discount",
			emoji: "🎁",
			title: tFn("profile.rec_biz_title"),
			sub: tFn("profile.rec_biz_sub"),
			href: "https://groups.gofreeil.com/",
			external: true,
			color: "amber",
			eligible: () => businessType === "business_owner",
		},
		{
			id: "service_index",
			emoji: "🛠️",
			title: tFn("profile.rec_service_title"),
			sub: tFn("profile.rec_service_sub"),
			href: "https://index.gofreeil.com/",
			external: true,
			color: "orange",
			eligible: () => businessType === "service_provider",
		},
		{
			id: "singles",
			emoji: "💑",
			title: tFn("profile.rec_singles_title"),
			sub: gender === "female" ? tFn("profile.rec_singles_sub_f") : tFn("profile.rec_singles_sub_m"),
			href: "/national/singles",
			external: false,
			color: "pink",
			eligible: () => family_status === "single_m" || family_status === "single_f",
		},
		{
			id: "coordinator",
			emoji: "🏘️",
			title: tFn("profile.rec_coord_title"),
			sub: tFn("profile.rec_coord_sub"),
			href: "/about/revenue#section-4",
			external: false,
			color: "amber",
			eligible: () => true,
		},
		{
			id: "shareholders",
			emoji: "📈",
			title: tFn("profile.rec_shares_title"),
			sub: tFn("profile.rec_shares_sub"),
			href: "/about/revenue#section-5",
			external: false,
			color: "blue",
			eligible: () => true,
		},
		{
			id: "ad_pius",
			emoji: "🤝",
			title: tFn("profile.rec_pius_title"),
			sub: tFn("profile.rec_pius_sub"),
			href: "https://chachmim.gofreeil.com/",
			external: true,
			color: "red",
			eligible: () => true,
		},
		{
			id: "ad_gemach",
			emoji: "🎁",
			title: tFn("profile.rec_gemach_title"),
			sub: tFn("profile.rec_gemach_sub"),
			href: "https://gemach.gofreeil.com/",
			external: true,
			color: "pink",
			eligible: () => true,
		},
		{
			id: "ad_vaadim",
			emoji: "🏛️",
			title: tFn("profile.rec_vaadim_title"),
			sub: tFn("profile.rec_vaadim_sub"),
			href: "https://neighborhoods.gofreeil.com/",
			external: true,
			color: "cyan",
			eligible: () => true,
		},
		{
			id: "ad_criticism",
			emoji: "🔎",
			title: tFn("profile.rec_criticism_title"),
			sub: tFn("profile.rec_criticism_sub"),
			href: "https://criticism.gofreeil.com/",
			external: true,
			color: "blue",
			eligible: () => true,
		},
		{
			id: "ad_rating",
			emoji: "⭐",
			title: tFn("profile.rec_rating_title"),
			sub: tFn("profile.rec_rating_sub"),
			href: "https://rating.gofreeil.com/",
			external: true,
			color: "amber",
			eligible: () => true,
		},
		{
			id: "ad_referendum",
			emoji: "🗳️",
			title: tFn("profile.rec_referendum_title"),
			sub: tFn("profile.rec_referendum_sub"),
			href: "https://referendum.gofreeil.com/",
			external: true,
			color: "purple",
			eligible: () => true,
		},
		{
			id: "ad_shop",
			emoji: "🛍️",
			title: tFn("profile.rec_shop_title"),
			sub: tFn("profile.rec_shop_sub"),
			href: "https://shop.gofreeil.com/",
			external: true,
			color: "green",
			eligible: () => true,
		},
	]);

	// ===== "אחת ליומיים עד שתסתיים הרשימה" =====
	const DAILY_KEY = "daily_rec_v1";
	const REC_INTERVAL_DAYS = 2; // המלצה חדשה רק אחרי יומיים (במקום כל יום)
	type DailyState = { lastDate: string; shownIds: string[] };
	function loadDaily(): DailyState {
		if (typeof localStorage === "undefined") return { lastDate: "", shownIds: [] };
		try {
			const raw = localStorage.getItem(DAILY_KEY);
			if (!raw) return { lastDate: "", shownIds: [] };
			const p = JSON.parse(raw);
			return {
				lastDate: typeof p?.lastDate === "string" ? p.lastDate : "",
				shownIds: Array.isArray(p?.shownIds) ? p.shownIds.filter((x: unknown) => typeof x === "string") : [],
			};
		} catch { return { lastDate: "", shownIds: [] }; }
	}
	function saveDaily(s: DailyState) {
		try { localStorage.setItem(DAILY_KEY, JSON.stringify(s)); } catch {}
	}
	let dailyState = $state<DailyState>(loadDaily());

	onMount(() => {
		const today = new Date().toISOString().slice(0, 10);
		const daysSince = (date: string) => date
			? Math.floor((new Date(today).getTime() - new Date(date).getTime()) / 86_400_000)
			: Infinity;
		// המלצה שנדחתה ב"הזכר לי בהמשך" חוזרת קודם - אם עברו REC_INTERVAL_DAYS מהדחייה
		const due = allRecs.find(r => r.id in snoozedRecs && !dismissedRecs.has(r.id) && r.eligible()
			&& daysSince(snoozedRecs[r.id]) >= REC_INTERVAL_DAYS);
		if (due) {
			const { [due.id]: _, ...rest } = snoozedRecs;
			snoozedRecs = rest;
			saveSnoozed(snoozedRecs);
			dailyState = { lastDate: today, shownIds: [...dailyState.shownIds.filter(id => id !== due.id), due.id] };
			saveDaily(dailyState);
			return;
		}
		// כמה ימים עברו מאז ההמלצה האחרונה - מתקדמים להמלצה הבאה רק אחרי REC_INTERVAL_DAYS
		const daysSinceLast = daysSince(dailyState.lastDate);
		if (daysSinceLast < REC_INTERVAL_DAYS && dailyState.shownIds.length > 0) {
			const lastId = dailyState.shownIds[dailyState.shownIds.length - 1];
			if (allRecs.find(r => r.id === lastId && r.eligible() && isRecVisible(r.id))) return;
		}
		const next = allRecs.find(r => r.eligible() && isRecVisible(r.id) && !dailyState.shownIds.includes(r.id));
		if (!next) return;
		dailyState = { lastDate: today, shownIds: [...dailyState.shownIds, next.id] };
		saveDaily(dailyState);
	});

	let todaysRec = $derived.by<DailyRec | null>(() => {
		if (!dailyState.shownIds.length) return null;
		const lastId = dailyState.shownIds[dailyState.shownIds.length - 1];
		const r = allRecs.find(rec => rec.id === lastId);
		if (!r || !r.eligible() || !isRecVisible(r.id)) return null;
		return r;
	});

	// סטטוסים לפי מגדר
	const statusOptions = $derived(() => {
		const isFemale = gender === "female";
		return [
			{
				value: "active",
				emoji: "🟢",
				label: isFemale ? tFn("profile.st_active_f") : tFn("profile.st_active_m"),
			},
			{
				value: "unavailable",
				emoji: "🔴",
				label: isFemale ? tFn("profile.st_unavailable_f") : tFn("profile.st_unavailable_m"),
			},
			{
				value: "pregnant",
				emoji: "🤰",
				label: tFn("profile.st_pregnant"),
				femaleOnly: true,
			},
			{
				value: "postbirth",
				emoji: "👶",
				label: tFn("profile.st_postbirth"),
				femaleOnly: true,
			},
			{ value: "vacation", emoji: "🏖️", label: tFn("profile.st_vacation") },
			{ value: "sick", emoji: "🤒", label: tFn("profile.st_sick") },
			{ value: "miluim", emoji: "🪖", label: tFn("profile.st_miluim") },
		].filter((o) => !("femaleOnly" in o) || isFemale);
	});
	let termsAccepted = $state(
		typeof localStorage !== "undefined"
			? localStorage.getItem("terms_accepted") === "1"
			: false,
	);

	// ===== Web Push =====
	async function handleNotificationsToggle(enabled: boolean) {
		if (enabled) {
			const sub = await subscribeToPush();
			if (sub) {
				await saveSubscription(sub, data.user?.id);
			} else {
				// המשתמש סירב להרשאה - החזר toggle
				notifications = false;
			}
		} else {
			const reg = await navigator.serviceWorker?.getRegistration?.("/");
			const sub = await reg?.pushManager?.getSubscription?.();
			if (sub) {
				await deleteSubscription(sub);
				await unsubscribeFromPush();
			}
		}
	}
	let showTermsError = $state(false);
	let termsAttention = $state(false);
	let termsLabelEl = $state<HTMLElement | undefined>(undefined);
	let termsAttentionTimer: ReturnType<typeof setTimeout> | undefined;

	// ניסיון שמירה בלי לסמן את תנאי השימוש - גוללים אל התיבה ומדגישים אותה
	// לכ-2 שניות (גדילה הלוך ושוב + זוהר על הכיתוב), כדי שיהיה ברור מה חוסם
	function flashTermsAttention() {
		termsLabelEl?.scrollIntoView({ behavior: "smooth", block: "center" });
		clearTimeout(termsAttentionTimer);
		termsAttention = false;
		// שתי פריימים כדי שהסרת המחלקה תיצבע לפני ההוספה מחדש - אחרת האנימציה לא תתאפס בלחיצה חוזרת
		requestAnimationFrame(() => {
			requestAnimationFrame(() => {
				termsAttention = true;
				termsAttentionTimer = setTimeout(
					() => (termsAttention = false),
					2100,
				);
			});
		});
	}

	// ===== משוב שמירה ליד הכפתור =====
	// במקום alert() (שבדפדפנים פנימיים של וואטסאפ/טלגרם לא תמיד מוצג) ובמקום בועת ה-required
	// של הדפדפן (שם לא מוצגת בכלל): הודעה ליד כפתור השמירה, גלילה אליה והדגשת השדה לתיקון.
	let profileFormEl = $state<HTMLFormElement | null>(null);
	let profileSaving = $state(false);
	let saveFeedback = $state("");
	// form.error נשאר מהכשל האחרון גם אחרי שמירה מוצלחת (התוצאה המוצלחת לא עוברת update()),
	// ובפתיחה הבאה של הטופס הוא היה מופיע שוב. אחרי שמירה מוצלחת מסתירים אותו, ובכל שליחה חדשה מחזירים.
	let saveFormErrorHidden = $state(false);
	let saveFeedbackEl = $state<HTMLElement | null>(null);
	// טופס "משוב לצוות" בתחתית הפרופיל: אותו עיקרון (הודעה ליד הכפתור, הכפתור לא נתקע)
	let feedbackSending = $state(false);
	let feedbackLocalError = $state("");
	let feedbackErrorEl = $state<HTMLElement | null>(null);
	function showSaveHint(message: string, fieldId?: string | null, field?: HTMLElement | null) {
		saveFeedback = message;
		void tick().then(() => {
			revealFeedback(saveFeedbackEl, field ?? (fieldId ? document.getElementById(fieldId) : null));
			if (fieldId) flashField(fieldId);
		});
	}

	// ===== שליפת תמונה מפייסבוק =====
	let showSocialPhotoModal = $state<"facebook" | null>(null);
	let socialPhotoInput = $state("");
	let socialPhotoError = $state("");
	let socialPhotoLoading = $state(false);

	async function fetchSocialPhoto() {
		socialPhotoError = "";
		socialPhotoLoading = true;
		try {
			// חילוץ שם משתמש מ-URL או שימוש ישיר
			const username = socialPhotoInput
				.trim()
				.replace(/^https?:\/\/(www\.)?facebook\.com\//, "")
				.replace(/\/$/, "");
			const url = `https://graph.facebook.com/${username}/picture?type=large&redirect=true`;
			// טעינת התמונה כ-base64
			const res = await fetch(url);
			if (!res.ok) throw new Error("image load failed");
			const blob = await res.blob();
			const reader = new FileReader();
			reader.onload = (e) => {
				avatarPreview = e.target?.result as string;
				avatarBase64 = e.target?.result as string;
				avatarRemove = false;
				showSocialPhotoModal = null;
				socialPhotoInput = "";
			};
			reader.readAsDataURL(blob);
		} catch {
			socialPhotoError = tFn("profile.social_load_failed");
		} finally {
			socialPhotoLoading = false;
		}
	}

	// ===== חיתוך תמונה =====
	const CROP_VP = 280;
	let showCrop = $state(false);
	let cropSrc = $state("");
	let cropScale = $state(1);
	let cropMinScale = $state(0.5);
	let cropOffsetX = $state(0);
	let cropOffsetY = $state(0);
	let cropNatW = $state(0);
	let cropNatH = $state(0);

	// נקה טיוטת פרופיל ישנה + טען טיוטת בילדר פרסומת
	onMount(() => {
		// קישור ישיר למקטע ("/profile?tab=feedback" = צ'אט התמיכה "כתוב למערכת") -
		// פותח את המקטע וגולל אליו, גם בנייד וגם בדסקטופ
		try {
			const tab = page.url.searchParams.get("tab");
			if (tab === "main" || tab === "profile" || tab === "messages" || tab === "items" || tab === "levels" || tab === "feedback") {
				selectTab(tab);
				const secId = tab === "profile" ? "sec-edit-profile" : `sec-${tab}`;
				setTimeout(() => {
					document.getElementById(secId)?.scrollIntoView({ behavior: "smooth", block: "start" });
				}, 150);
			}
		} catch {}
		try {
			// חזרה מגשר ה-SSO של האתר הראשי בלי זיהוי (sso_error) — פותחים את
			// אזור ההתחברות ומציגים את העצה במקום נחיתה שקטה, ומנקים את הפרמטר
			if (page.url.searchParams.get("sso_error")) {
				showLoginOptions = true;
				ssoError = tFn("profile.sso_advice");
				history.replaceState(null, "", "/profile");
			}
		} catch {}
		try {
			localStorage.removeItem(DRAFT_KEY);
		} catch {}
		try {
			if (localStorage.getItem(VIEWER_TIP_KEY) === "1")
				viewerTipDismissed = true;
		} catch {}
		try {
			const raw = localStorage.getItem(AD_DRAFT_KEY);
			if (raw) {
				const d = JSON.parse(raw);
				if (d && (d.title || d.mainImage || d.subtitle)) {
					adDraft = d;
				}
			}
		} catch {}
		adDraftSubmitted = isAdSubmitted();
	});

	// שמור טיוטה ב-localStorage בכל שינוי
	$effect(() => {
		try {
			localStorage.setItem(
				DRAFT_KEY,
				JSON.stringify({
					name,
					email,
					nickname,
					phone,
					city,
					neighborhood,
					business,
					family_status,
					gender,
					notifications,
				}),
			);
		} catch {}
	});

	function clearDraft() {
		try {
			localStorage.removeItem(DRAFT_KEY);
		} catch {}
	}

	// טולטיפ כפתור עריכה
	let showEditTooltip = $state(false);
	let editTooltipX = $state(0);
	let editTooltipY = $state(0);

	function handleEditMouseMove(e: MouseEvent) {
		editTooltipX = e.clientX + 14;
		editTooltipY = e.clientY + 20;
	}

	// שכונות מאושרות שהוצעו ע"י תושבים (פין על המפה) - מתמזגות לרשימה לפי עיר
	let approvedForCity = $derived(
		((data as any).approvedNeighborhoods as Array<{ name: string; city: string }> | undefined)
			?.filter((n) => n.city === city)
			.map((n) => n.name) ?? [],
	);

	let availableNeighborhoods = $derived([
		...((data.citiesData as CityEntry[]).find((c) => c.city === city)?.neighborhoods ?? []),
		...approvedForCity.filter(
			(n) => !((data.citiesData as CityEntry[]).find((c) => c.city === city)?.neighborhoods ?? []).includes(n),
		),
	]);

	// סינון רשימת השכונות לפי ההקלדה. heRank סלחני (סדר מילים, כתיב מלא/חסר),
	// ובנוסף: אם אין תוצאות והשאילתה מתחילה ב"שכונת" - מנסים בלעדיה
	// ("שכונת פת" → "פת"), כי אנשים מקלידים את השם עם הקידומת אבל ברשימה הוא נקי
	let filteredNeighborhoods = $derived.by(() => {
		const q = nbQuery.trim();
		if (!q) return availableNeighborhoods;
		const ranked = heRank(q, availableNeighborhoods, (n) => n, 200);
		if (ranked.length > 0) return ranked;
		const stripped = q.replace(/^שכונת\s+/, "");
		return stripped !== q ? heRank(stripped, availableNeighborhoods, (n) => n, 200) : [];
	});
	// שדה החיפוש מוצג רק כשהרשימה ארוכה מספיק כדי להצדיק אותו
	let nbSearchable = $derived(availableNeighborhoods.length > 10);

	// אותו עיקרון כמו resolveTypedCity: הוקלד שם שכונה מלא בשדה החיפוש בלי
	// לחיצה על הרשימה? נבחר אותה אוטומטית ביציאה מהשדה - כולל כתיב שונה
	// ("קריית משה" → "קרית משה") וקידומת "שכונת". בכוונה *לא* רץ תוך כדי
	// הקלדה: "רמות" היא גם שכונה שלמה וגם תחילת "רמות אלון" - בחירה מוקדמת
	// הייתה סוגרת את הרשימה באמצע ההקלדה.
	function resolveTypedNeighborhood(): boolean {
		if (neighborhood) return true;
		const q = normalizeHe(nbQuery.replace(/^שכונת\s+/, ""));
		if (!q) return false;
		const exact = availableNeighborhoods.find((n) => normalizeHe(n) === q);
		if (exact) {
			pickNeighborhood(exact);
			return true;
		}
		const loose = availableNeighborhoods.filter((n) => loosenHe(normalizeHe(n)) === loosenHe(q));
		if (loose.length === 1) {
			pickNeighborhood(loose[0]);
			return true;
		}
		return false;
	}

	// עיר נבחרה אך אין לה שכונות אמיתיות (לדוגמה: כפר תפוח - רק "מרכז") →
	// אין לחייב בחירת שכונה, אפשר לשמור עם העיר בלבד
	let cityWithoutNeighborhoods = $derived(
		!!city &&
			(availableNeighborhoods.length === 0 ||
				(availableNeighborhoods.length === 1 &&
					availableNeighborhoods[0] === "מרכז")),
	);

	// יש בקשת "הוסף שכונה" ממתינה (או שהמשתמש ממלא אחת עכשיו) → נחשיב את שדה השכונה כמולא
	// כדי שהאחוז יעלה ולא ייראה "לא הושלם", מה שגרם למשתמשים לשלוח שוב ושוב.
	// נשען על data.communityRequests כדי שהמצב יישמר גם אחרי טעינה מחדש.
	// הסגירה נרשמת ב-extra_fields (handled/withdrawn) - הסכמה של Strapi לא
	// מקבלת status 'handled', ולכן בדיקת ה-status לבדה השאירה בקשות "פתוחות".
	let hasPendingLocationRequest = $derived(
		!!customLocation.trim() ||
			(data.communityRequests ?? []).some(
				(r) =>
					r.category === "location_request" &&
					r.status !== "handled" &&
					!/"(handled|withdrawn)"\s*:\s*true/.test(r.extra_fields ?? ""),
			),
	);

	// ===== קיצור "כתוב לגולש" בכרטיסי תקלה =====
	// כרטיס תקלה (server_error / client_error / order_failed) נושא ב-extra_fields את זהות הגולש
	// שנפל עליו הדף. הכפתור פותח את הצ'אט הפנימי עם טיוטת התנצלות מוכנה
	// (?draft=) - ניתנת לעריכה לפני שליחה, לא נשלחת מעצמה.
	type AlertActor = {
		type: string;
		ref: string;
		actor_id: string;
		actor_name: string;
		actor_email: string;
		actor_gender: string;
	};

	function alertActor(raw: string | undefined): AlertActor | null {
		try {
			const ef = JSON.parse(raw || "{}") ?? {};
			if (ef.type !== "server_error" && ef.type !== "client_error" && ef.type !== "order_failed")
				return null;
			if (!ef.actor_id && !ef.actor_email) return null;
			return {
				type: String(ef.type),
				ref: String(ef.ref ?? ""),
				actor_id: String(ef.actor_id ?? ""),
				actor_name: String(ef.actor_name ?? ""),
				actor_email: String(ef.actor_email ?? ""),
				actor_gender: String(ef.actor_gender ?? ""),
			};
		} catch {
			return null;
		}
	}

	/** טיוטת ההתנצלות, בלשון המתאימה למגדר הגולש (ניטרלי כשלא ידוע). */
	function apologyDraft(a: AlertActor): string {
		const greeting = a.actor_name
			? `${a.actor_name} יקר${a.actor_gender === "female" ? "ה" : ""},`
			: a.actor_gender === "female"
				? "גולשת יקרה,"
				: a.actor_gender === "male"
					? "גולש יקר,"
					: "שלום,";
		// "ניסית" זהה בזכר ובנקבה; רק פניית ההזמנה משתנה, ובלי מגדר ידוע - לשון רבים.
		const invited =
			a.actor_gender === "female"
				? "את מוזמנת"
				: a.actor_gender === "male"
					? "אתה מוזמן"
					: "אתם מוזמנים";
		const what = a.type === "order_failed" ? "שניסית לשלוח בקשת פרסום" : "שניסית להשתמש באתר";

		return (
			`${greeting}\n\n` +
			`שמתי לב שנתקלת בתקלה באתר בזמן ${what} — ואני מתנצל על אי-הנוחות.\n\n` +
			`חשוב לי למסור לך שהתקלה אותרה ותוקנה, והמערכת חזרה לפעול כרגיל. ` +
			`${invited} לנסות שוב, ואם משהו עדיין לא עובד — אני כאן.\n\n` +
			`תודה על הסבלנות, ובעיקר תודה שבחרת בנו.\n\n` +
			`יהב אנטר\nקהילה בשכונה`
		);
	}

	/** צ'אט פנימי כשיש מזהה משתמש, אחרת mailto - בשניהם הטיוטה כבר בפנים. */
	function apologyHref(a: AlertActor): string {
		const draft = apologyDraft(a);
		if (a.actor_id) {
			return `/admin/users/${a.actor_id}?draft=${encodeURIComponent(draft)}#chat`;
		}
		const subject = "קהילה בשכונה — התקלה שנתקלת בה תוקנה";
		return `mailto:${a.actor_email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(draft)}`;
	}

	let avatarLetter = $derived(
		(data.user?.name ?? data.user?.email ?? "U").charAt(0).toUpperCase(),
	);

	// מעגל מילוי פרופיל - דינמי: כל שדה שווה 100/מספר_שדות
	const ringCircumference = 2 * Math.PI * 43; // r=43, SVG 92×92

	// שדות פרופיל שהמשתמש צריך למלא (לא notifications שמגיע כברירת מחדל)
	let profileFields = $derived([
		!!name,
		!!email,
		!!avatarPreview,
		!!nickname,
		!!phone,
		!!city,
		!!neighborhood || cityWithoutNeighborhoods || hasPendingLocationRequest,
		!!gender,
		!!business,
		!!family_status,
		!!(birthYear && birthMonth && birthDay),
		!!(security_question && security_answer),
	]);

	let profileCompletion = $derived(
		Math.round(
			(profileFields.filter(Boolean).length / profileFields.length) * 100,
		),
	);

	// פרופיל הושלם ל-100% → להסתיר תזכורת "השלם את הפרופיל"
	let finalDisplayedMessages = $derived(
		profileCompletion >= 100
			? displayedMessages.filter((m) => !m.text?.includes("השלם את הפרופיל"))
			: displayedMessages,
	);
	let finalUnreadCount = $derived(
		finalDisplayedMessages.filter((m) => !m.read).length,
	);
	// הפרדת ההתראות לשני ערוצים - מערכת (בקשות שמחכות לטיפול ניהולי) מול פרטיות
	// (מה שנוגע למשתמש עצמו). אותו סיווג בדיוק שמשמש את הבאדג'ים בהדר.
	let msgChannel = $state<"all" | "system" | "private">("all");
	let systemUnreadCount = $derived(
		finalDisplayedMessages.filter(
			(m) => !m.read && isSystemNotification((m as { kind?: string }).kind),
		).length,
	);
	let privateUnreadCount = $derived(finalUnreadCount - systemUnreadCount);
	// הרשימה שמוצגת בפועל בתיבה, אחרי בחירת הערוץ בשורת הסינון
	// קיצור הדרך מהבאדג'ים שסביב תמונת הפרופיל בהדר: /profile?tab=messages&filter=…
	// $effect (ולא onMount) כדי שגם לחיצה על באדג' מתוך דף הפרופיל עצמו - ניווט
	// פנימי שלא מרכיב את הדף מחדש - תחליף את הערוץ המוצג.
	let _lastFilterParam = "";
	$effect(() => {
		const ch = page.url.searchParams.get("filter") ?? "";
		if (ch === _lastFilterParam) return;
		_lastFilterParam = ch;
		if (ch !== "system" && ch !== "private" && ch !== "all") return;
		msgChannel = ch;
		showMessages = true;
		_msgsAutoOpened = true;
		mobileTab = "messages";
		setTimeout(() => {
			document
				.getElementById("sec-messages")
				?.scrollIntoView({ behavior: "smooth", block: "start" });
		}, 150);
	});

	let channelMessages = $derived(
		msgChannel === "all"
			? finalDisplayedMessages
			: finalDisplayedMessages.filter(
					(m) =>
						isSystemNotification((m as { kind?: string }).kind) ===
						(msgChannel === "system"),
				),
	);

	let ringColor = $derived(
		profileCompletion >= 100
			? "#fbbf24" // זהב — פרופיל מלא 100%
			: profileCompletion < 40
				? "#ef4444"
				: profileCompletion < 70
					? "#eab308"
					: "#22c55e",
	);

	// דרגה 1 = צופה (נרשם בלבד)
	// דרגה 2 = משתמש (מילא עיר, שכונה, אימייל וטלפון)
	let userLevel = $derived(
		city && (neighborhood || cityWithoutNeighborhoods || hasPendingLocationRequest) && email && phone ? 2 : 1,
	);

	// טיפ ל"צופה" - מעודד למלא שכונה ושאר פרטים כדי לעלות לדרגת משתמש.
	// נסגר ע"י המשתמש (נשמר ב-localStorage) ומוסתר אוטומטית כשמגיע לדרגה 2.
	const VIEWER_TIP_KEY = "profile_viewer_tip_dismissed";
	let viewerTipDismissed = $state(false);
	function dismissViewerTip() {
		viewerTipDismissed = true;
		try {
			localStorage.setItem(VIEWER_TIP_KEY, "1");
		} catch {}
	}

	// מספר מניות פלטפורמה - נשלף מ-DAG (ה-NFT של הפלטפורמה); 0 למי שאין לו חשבון מקושר
	let userShares = $state(0);
	$effect(() => {
		fetch("/api/dag/shares")
			.then((r) => (r.ok ? r.json() : null))
			.then((j) => {
				if (j && Number.isFinite(j.shares)) userShares = j.shares;
			})
			.catch(() => {});
	});

	// טיוטות במסירה - מודעות שהמשתמש התחיל אך טרם הוסיף תמונה
	let giveawayDrafts = $derived(
		data.items.filter(
			(i: import("$lib/server/db").DbItem) =>
				i.category === "giveaway" && i.status === "draft",
		),
	);

	let isUserAdmin = $derived(
		(data.user as any)?.role === "neighborhood_admin" ||
			(data.user as any)?.role === "super_admin",
	);

	let isSuperAdmin = $derived((data.user as any)?.role === "super_admin");
	// קישור פרטי שלי בלבד - גישה ישירה ל-DB של Strapi
	let isPrimaryAdmin = $derived((data.user as any)?.email === "yahavanter@gmail.com");

	// ---- כפתור 🌐 של הסופר-אדמין ברשימת "הפרסומות שלי": סנדיקציה לכל אתרי
	// הרשת ישירות מהפרופיל. שולח לאותו action של עמוד אישור הפרסומות
	// (cross-route) כדי שהלוגיקה וההרשאות יישארו במקום אחד. ----
	let syndicatingAdId = $state("");
	let syndicatedIds = $state<string[]>([]);
	// הודעת הפלאש של רשימת "הפרסומות שלי" - משותפת לסנדיקציה ולקיצורי הניהול
	let myAdsMsg = $state("");
	let myAdsOk = $state(false);

	// ---- קיצורי הניהול ברשימת "הפרסומות שלי" (אשר/דחה/השהה/המשך/הורד) ----
	// שאלת אישור לפני השליחה (ביטול = לא נשלח); בדחייה - סיבה לא-חובה שנכנסת
	// לשדה reason של הטופס. התוצאה מוצגת מעל הרשימה, והרשימה נטענת מחדש
	// ב-invalidateAll במקום update() - כדי ש-form.error של הפרופיל לא יזוהם.
	let myAdsBusyId = $state("");
	function myAdsAction(
		row: { id: string },
		opts: { confirm?: string; promptReason?: boolean } = {},
	): import("@sveltejs/kit").SubmitFunction {
		return ({ formData, cancel }) => {
			if (opts.confirm && !confirm(opts.confirm)) {
				cancel();
				return;
			}
			if (opts.promptReason) {
				const reason = prompt("סיבת הדחייה (אפשר להשאיר ריק):", "");
				if (reason === null) {
					cancel();
					return;
				}
				formData.set("reason", reason);
			}
			myAdsBusyId = row.id;
			return async ({ result }) => {
				myAdsBusyId = "";
				if (result.type === "success") {
					myAdsOk = true;
					myAdsMsg = (result.data as { message?: string } | undefined)?.message ?? "בוצע ✅";
					await invalidateAll();
				} else if (result.type === "failure") {
					myAdsOk = false;
					myAdsMsg = (result.data as { error?: string } | undefined)?.error ?? "הפעולה נכשלה";
				} else {
					myAdsOk = false;
					myAdsMsg = "הפעולה נכשלה - נסה שוב";
				}
			};
		};
	}
	function syndicateFromProfile(row: {
		id: string;
		title: string;
		syndicatedAt?: string;
	}): import("@sveltejs/kit").SubmitFunction {
		return ({ cancel }) => {
			const already = Boolean(row.syndicatedAt) || syndicatedIds.includes(row.id);
			if (
				!confirm(
					already
						? `לעדכן את "${row.title}" בכל האתרים לפי הגרסה הנוכחית?`
						: `לפרסם את "${row.title}" בכל האתרים שלך (אינדקס העסקים, קבוצות רכישה, הגמח הארצי)?`,
				)
			) {
				cancel();
				return;
			}
			syndicatingAdId = row.id;
			return async ({ result }) => {
				syndicatingAdId = "";
				if (result.type === "success") {
					myAdsOk = true;
					if (!syndicatedIds.includes(row.id)) syndicatedIds = [...syndicatedIds, row.id];
					myAdsMsg =
						(result.data as { message?: string } | undefined)?.message ??
						`🌐 "${row.title}" פורסמה בכל האתרים`;
				} else if (result.type === "failure") {
					myAdsOk = false;
					myAdsMsg =
						(result.data as { error?: string } | undefined)?.error ??
						"הפרסום בכל האתרים נכשל";
				} else {
					myAdsOk = false;
					myAdsMsg = "הפרסום בכל האתרים נכשל - נסה שוב";
				}
			};
		};
	}

	// דרגה 3 - רכז שכונה: מי שיש לו coordinator_of או role=neighborhood_admin (לא super_admin)
	let isCoordOrNbhAdmin = $derived(
		((data.user as any)?.coordinator_of?.length ?? 0) > 0 ||
		(data.user as any)?.role === "neighborhood_admin",
	);

	// דרגה אפקטיבית סופית - הגבוהה מבין השלמת-הפרופיל (userLevel) לבין התפקיד שהוקצה.
	// רכז/מנהל שאושר הוא לפחות דרגה 3 גם אם לא מילא פרופיל מלא, ולכן לעולם לא "צופה".
	// 1=צופה, 2=משתמש, 3=רכז/מנהל-שכונה, 4=סופר-אדמין.
	let effectiveLevel = $derived(
		isSuperAdmin ? 4 : isCoordOrNbhAdmin ? 3 : userLevel,
	);

	// טיפ למעגל - המפתח של השדה הבא שלא מולא
	const ringTipKeys = [
		"tip_name",
		"tip_email",
		"tip_avatar",
		"tip_nickname",
		"tip_phone",
		"tip_city",
		"tip_neighborhood",
		"tip_gender",
		"tip_business",
		"tip_family_status",
		"tip_birth_date",
		"tip_security",
	] as const;
	let nextTipKey = $derived(
		profileCompletion >= 100
			? "profile_complete"
			: (ringTipKeys[profileFields.findIndex((f) => !f)] ??
					"profile_complete"),
	);

	// ספירת שדות ביטחון שנשארו (שאלה + תשובה = 2 שדות)
	let securityFieldsRemaining = $derived(
		(security_question ? 0 : 1) + (security_answer ? 0 : 1),
	);

	let showRingTooltip = $state(false);
	let ringTipX = $state(0);

	// אנימציה מדורגת של המעגל - מופעלת רק כשנכנס לתצוגה
	let animatedCompletion = $state(0);
	let ringAnimated = $state(false);

	// ברגע שהפרופיל הגיע ל-100% האנימציה רצה פעם אחת אחרונה ואז לא חוזרת.
	// מסמנים זאת ב-localStorage כדי שבביקורים הבאים המעגל יוצג מלא מיד, בלי מילוי וצליל.
	const RING_DONE_KEY = "profile_ring_100_done";
	function ringAlreadyCelebrated(): boolean {
		try {
			return typeof window !== "undefined" &&
				localStorage.getItem(RING_DONE_KEY) === "1";
		} catch {
			return false;
		}
	}

	// ניגון צליל קצר (WebAudio) בזמן מילוי המעגל
	let ringAudioCtx: AudioContext | null = null;
	function playRingTone(progress: number, isFinal = false) {
		try {
			if (typeof window === "undefined") return;
			if (!ringAudioCtx) {
				const Ctor = (window as any).AudioContext ?? (window as any).webkitAudioContext;
				if (!Ctor) return;
				ringAudioCtx = new Ctor();
			}
			const ctx = ringAudioCtx!;
			if (ctx.state === "suspended") ctx.resume().catch(() => {});
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			// תדר עולה עם ההתקדמות (440Hz → ~880Hz)
			const freq = 440 + Math.min(progress, 100) * 4.4;
			osc.type = "sine";
			osc.frequency.value = isFinal ? freq + 80 : freq;
			const peak = isFinal ? 0.09 : 0.045;
			const tail = isFinal ? 0.22 : 0.09;
			const now = ctx.currentTime;
			gain.gain.setValueAtTime(0.0001, now);
			gain.gain.exponentialRampToValueAtTime(peak, now + 0.012);
			gain.gain.exponentialRampToValueAtTime(0.0001, now + tail);
			osc.connect(gain);
			gain.connect(ctx.destination);
			osc.start(now);
			osc.stop(now + tail + 0.02);
		} catch {
			// אין תמיכה – פשוט בלי צליל
		}
	}

	function animateRing(target: number) {
		if (ringAnimated) return;
		ringAnimated = true;
		const duration = 2800; // ms - איטי יותר כדי שהמשתמש יראה את המעגל מתמלא
		const startTime = performance.now();
		let lastTickAt = 0;
		let lastReported = -1;

		function step(now: number) {
			const elapsed = now - startTime;
			const tNorm = Math.min(elapsed / duration, 1);
			// easeOutCubic - מילוי מורגש בסוף
			const eased = 1 - Math.pow(1 - tNorm, 3);
			const current = target * eased;
			animatedCompletion = Math.round(current);

			// צליל "טיק" כל ~140ms תוך כדי המילוי
			if (tNorm < 1 && now - lastTickAt > 140 && animatedCompletion !== lastReported) {
				playRingTone(current);
				lastTickAt = now;
				lastReported = animatedCompletion;
			}

			if (tNorm < 1) {
				requestAnimationFrame(step);
			} else {
				animatedCompletion = target;
				// צליל סיום בולט יותר
				playRingTone(target, true);
				// הגענו ל-100% → לסמן שהאנימציה רצה פעם אחת אחרונה ולא תחזור
				if (target >= 100) {
					try {
						localStorage.setItem(RING_DONE_KEY, "1");
					} catch {
						// אין localStorage – פשוט בלי שמירה
					}
				}
			}
		}
		requestAnimationFrame(step);
	}

	// אם profileCompletion משתנה אחרי האנימציה (נטען מהשרת), עדכן ישירות
	$effect(() => {
		if (ringAnimated) {
			animatedCompletion = profileCompletion;
		}
	});

	function ringObserver(node: SVGElement) {
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries[0].isIntersecting) {
					// כבר חגגנו 100% בעבר → להציג את המעגל מלא מיד, בלי מילוי וצליל
					if (profileCompletion >= 100 && ringAlreadyCelebrated()) {
						ringAnimated = true;
						animatedCompletion = profileCompletion;
					} else {
						setTimeout(() => animateRing(profileCompletion), 400);
					}
					observer.disconnect();
				}
			},
			{ threshold: 0.5 },
		);
		observer.observe(node);
		return { destroy: () => observer.disconnect() };
	}
	let ringTipY = $state(0);
	function slowScrollTo(targetTop: number, duration = 800) {
		const start = window.scrollY;
		const dist = targetTop - start;
		const startTime = performance.now();
		function step(now: number) {
			const elapsed = now - startTime;
			const progress = Math.min(elapsed / duration, 1);
			// easeInOutCubic
			const ease =
				progress < 0.5
					? 4 * progress * progress * progress
					: 1 - Math.pow(-2 * progress + 2, 3) / 2;
			window.scrollTo(0, start + dist * ease);
			if (progress < 1) requestAnimationFrame(step);
		}
		requestAnimationFrame(step);
	}
	function scrollToLevels() {
		if (showLevels) return;
		showLevels = true;
		setTimeout(() => {
			const el = document.getElementById("sec-levels");
			if (!el) return;
			const top = el.getBoundingClientRect().top + window.scrollY - 80;
			slowScrollTo(top);
		}, 50);
	}
	// קיצורי דרך בדסקטופ - גלילה למקטע המתאים + פתיחת התוכן שלו
	// (מקביל ל-selectTab בנייד, אך בדסקטופ הכל גלוי ולכן רק גוללים)
	function gotoSection(
		id: "main" | "messages" | "items" | "levels" | "profile" | "feedback",
	) {
		if (id === "main") {
			scrollToTop();
			return;
		}
		if (id === "messages") {
			showMessages = true;
		} else if (id === "items") {
			showMyInfo = true;
		} else if (id === "levels") {
			showLevels = true;
		} else if (id === "profile") {
			isEditing = true;
		} else if (id === "feedback") {
			showFeedback = true;
		}
		const anchor = id === "profile" ? "sec-edit-profile" : `sec-${id}`;
		setTimeout(() => {
			const el = document.getElementById(anchor);
			if (!el) return;
			// אופסט גדול יותר כדי שההדר הדביק לא יסתיר את כותרת המקטע + מעט רווח מעל
			const top = el.getBoundingClientRect().top + window.scrollY - 130;
			slowScrollTo(top);
			// הבהוב קצר על המקטע שהגענו אליו כדי לסמן למשתמש לאן נחת
			setTimeout(() => {
				el.classList.remove("section-flash");
				void (el as HTMLElement).offsetWidth;
				el.classList.add("section-flash");
				setTimeout(
					() => el.classList.remove("section-flash"),
					1500,
				);
			}, 450);
		}, 50);
	}
	// מיפוי שדות פרופיל ל-ID של האלמנט המתאים בטופס העריכה
	const profileFieldElementIds = [
		"p-name",          // 0  - שם
		"email",           // 1  - אימייל
		"p-avatar",        // 2  - תמונת פרופיל
		"p-nickname",      // 3  - כינוי
		"p-phone",         // 4  - טלפון
		"p-city",          // 5  - עיר
		"p-neighborhood",  // 6  - שכונה
		"p-gender",        // 7  - מגדר
		"p-business",      // 8  - עסק
		"p-family-status", // 9  - סטטוס משפחתי
		"p-birth-day",     // 10 - תאריך לידה
		"p-security",      // 11 - שאלת ביטחון
	] as const;

	function flashField(id: string) {
		const el = document.getElementById(id);
		if (!el) return;
		el.classList.remove("field-flash");
		// כפיית reflow כדי להפעיל מחדש את האנימציה אם קוראים פעמיים ברצף
		void (el as HTMLElement).offsetWidth;
		el.classList.add("field-flash");
		setTimeout(() => el.classList.remove("field-flash"), 1300);
	}

	function scrollToEditProfile() {
		// בנייד מקטע עריכת הפרופיל מוסתר (hidden md:block) כל עוד הלשונית הפעילה
		// אינה 'profile'. הכפתורים שקוראים לכאן ("השלמת הפרטים שלי", מעגל המילוי)
		// יושבים בלשונית "main"/מעל הלשוניות, ולכן בלי החלפת לשונית היינו גוללים
		// לאלמנט display:none והמשתמש חווה "הכפתור לא עובד".
		mobileTab = "profile";
		const wasEditing = isEditing;
		if (!wasEditing) isEditing = true;

		// מצא את השדה הראשון שלא מולא. אם הפרופיל מלא (100%) - אין שדה חסר,
		// עדיין פותחים את מצב העריכה וגוללים לראש המקטע (התגית אומרת "ערוך פרופיל").
		const missingIdx = profileFields.findIndex((f) => !f);
		const targetId =
			missingIdx >= 0 ? profileFieldElementIds[missingIdx] : null;

		// אם הטופס כבר פתוח – נגלול מיד; אחרת ניתן זמן ל-DOM להיבנות
		const delay = wasEditing ? 50 : 200;
		setTimeout(() => {
			const targetEl = targetId
				? document.getElementById(targetId)
				: null;
			const fallback = document.getElementById("sec-edit-profile");
			const el = targetEl ?? fallback;
			if (!el) return;
			const top = el.getBoundingClientRect().top + window.scrollY - 100;
			slowScrollTo(top);
			if (targetEl && targetId) {
				// היבהוב קל אחרי שהגלילה מתחילה
				setTimeout(() => flashField(targetId), 350);
			}
		}, delay);
	}
	function handleRingMouseMove(e: MouseEvent) {
		ringTipX = e.clientX + 14;
		ringTipY = e.clientY + 20;
	}

	function processProfileImage(files: File[]) {
		const file = files[0];
		if (!file) return;
		const reader = new FileReader();
		reader.onload = (ev) => {
			cropSrc = ev.target?.result as string;
			cropOffsetX = 0;
			cropOffsetY = 0;
			showCrop = true;
		};
		reader.readAsDataURL(file);
	}
	function handleImageChange(e: Event) {
		processProfileImage(Array.from((e.target as HTMLInputElement).files ?? []));
	}

	function onCropLoad(e: Event) {
		const img = e.target as HTMLImageElement;
		cropNatW = img.naturalWidth;
		cropNatH = img.naturalHeight;
		const minS = Math.max(CROP_VP / cropNatW, CROP_VP / cropNatH);
		cropMinScale = minS;
		cropScale = minS;
		cropOffsetX = 0;
		cropOffsetY = 0;
	}

	function cropInteraction(node: HTMLElement) {
		let dragging = false,
			sx = 0,
			sy = 0,
			sox = 0,
			soy = 0;

		function wheel(ev: WheelEvent) {
			ev.preventDefault();
			const f = ev.deltaY > 0 ? 0.92 : 1.09;
			cropScale = Math.max(
				cropMinScale,
				Math.min(cropScale * f, cropMinScale * 6),
			);
		}
		function mdown(ev: MouseEvent) {
			dragging = true;
			sx = ev.clientX;
			sy = ev.clientY;
			sox = cropOffsetX;
			soy = cropOffsetY;
		}
		function mmove(ev: MouseEvent) {
			if (!dragging) return;
			cropOffsetX = sox + ev.clientX - sx;
			cropOffsetY = soy + ev.clientY - sy;
		}
		function mup() {
			dragging = false;
		}
		function tstart(ev: TouchEvent) {
			ev.preventDefault();
			dragging = true;
			sx = ev.touches[0].clientX;
			sy = ev.touches[0].clientY;
			sox = cropOffsetX;
			soy = cropOffsetY;
		}
		function tmove(ev: TouchEvent) {
			ev.preventDefault();
			if (!dragging) return;
			cropOffsetX = sox + ev.touches[0].clientX - sx;
			cropOffsetY = soy + ev.touches[0].clientY - sy;
		}
		function tend() {
			dragging = false;
		}

		node.addEventListener("wheel", wheel, { passive: false });
		node.addEventListener("mousedown", mdown);
		node.addEventListener("mousemove", mmove);
		node.addEventListener("mouseup", mup);
		node.addEventListener("mouseleave", mup);
		node.addEventListener("touchstart", tstart, { passive: false });
		node.addEventListener("touchmove", tmove, { passive: false });
		node.addEventListener("touchend", tend);

		return {
			destroy() {
				node.removeEventListener("wheel", wheel);
				node.removeEventListener("mousedown", mdown);
				node.removeEventListener("mousemove", mmove);
				node.removeEventListener("mouseup", mup);
				node.removeEventListener("mouseleave", mup);
				node.removeEventListener("touchstart", tstart);
				node.removeEventListener("touchmove", tmove);
				node.removeEventListener("touchend", tend);
			},
		};
	}

	async function confirmCrop() {
		const OUT = 400;
		const canvas = document.createElement("canvas");
		canvas.width = OUT;
		canvas.height = OUT;
		const ctx = canvas.getContext("2d")!;

		ctx.beginPath();
		ctx.arc(OUT / 2, OUT / 2, OUT / 2, 0, Math.PI * 2);
		ctx.clip();

		const img = new Image();
		img.src = cropSrc;
		await new Promise<void>((r) => {
			if (img.complete) r();
			else img.onload = () => r();
		});

		const factor = OUT / CROP_VP;
		const scaledW = cropNatW * cropScale;
		const scaledH = cropNatH * cropScale;
		const drawX = (CROP_VP / 2 + cropOffsetX - scaledW / 2) * factor;
		const drawY = (CROP_VP / 2 + cropOffsetY - scaledH / 2) * factor;

		ctx.drawImage(img, drawX, drawY, scaledW * factor, scaledH * factor);

		const result = canvas.toDataURL("image/jpeg", 0.92);
		avatarPreview = result;
		avatarBase64 = result;
		avatarRemove = false;
		showCrop = false;
	}
</script>

<svelte:head>
	<title>{tFn("profile_title")} | יוצאים לחירות</title>
</svelte:head>

<!-- בורר "הסטטוס שלי בלוח פנויים" - כפתור קומפקטי עם תפריט נפתח (משובץ גם בפרופיל וגם בנכסים שלי) -->
{#snippet singlesStatusCard(id: string)}
	{@const cur = SINGLES_STATUS_OPTIONS.find((s) => s.id === userStatus) ?? SINGLES_STATUS_OPTIONS[0]}
	<div class="relative flex items-center gap-2 flex-wrap">
		<span class="text-gray-300 text-xs font-bold flex items-center gap-1.5">
			<span class="text-sm">💜</span>{tFn("profile.ss_short")}
		</span>
		<button
			type="button"
			onclick={() => (openStatusMenu = openStatusMenu === id ? null : id)}
			aria-expanded={openStatusMenu === id}
			aria-haspopup="listbox"
			class="flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-bold text-white transition-all {cur.active}"
		>
			<span class="text-base leading-none">{cur.emoji}</span>
			<span>{tFn(cur.labelKey)}</span>
			<svg
				class="w-3.5 h-3.5 transition-transform duration-200 {openStatusMenu === id ? 'rotate-180' : ''}"
				viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
				stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
		</button>

		{#if openStatusMenu === id}
			<!-- שכבת סגירה בלחיצה בחוץ -->
			<button
				type="button" tabindex={-1} aria-hidden="true"
				class="fixed inset-0 z-40 cursor-default"
				onclick={() => (openStatusMenu = null)}
			></button>
			<div
				role="listbox" aria-label={tFn("profile.ss_short")}
				class="absolute top-full right-0 mt-2 z-50 w-56 rounded-xl bg-[#0f172a] border border-white/15 shadow-2xl p-1.5 flex flex-col gap-1"
			>
				{#each SINGLES_STATUS_OPTIONS as opt}
					<button
						type="button" role="option" aria-selected={userStatus === opt.id}
						onclick={() => { userStatus = opt.id; openStatusMenu = null; }}
						class="flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-bold text-white transition-all border {userStatus === opt.id
							? opt.active
							: 'border-transparent hover:bg-white/10'}"
					>
						<span class="text-lg leading-none">{opt.emoji}</span>
						<span class="flex-1 text-right">{tFn(opt.labelKey)}</span>
						{#if userStatus === opt.id}<span class="text-green-400">✓</span>{/if}
					</button>
				{/each}
			</div>
		{/if}
	</div>
{/snippet}

<!-- כרטיס פריט ב"הנכסים שלי" (פרסומיי; כרטיס הפנויים מוצג גם הוא דרכו, למעלה) -->
{#snippet itemCard(item: (typeof data.items)[number])}
								{@const eff = restoredItemIds.includes(item.id) ? 'active' : item.status}
								{@const daysLeft = eff === 'deleted' ? itemRestoreDaysLeft(item) : 0}
								{@const sp = item.category === 'singles' ? dbItemToProfile(item) : null}
								{@const upgrade = sp && eff !== 'deleted' ? singlesUpgradeNeeded(item.extra_fields) : null}
								<div class="relative bg-white/5 rounded-2xl border {sp ? 'border-pink-500/30' : 'border-white/10'} p-4 hover:border-purple-500/30 hover:bg-white/8 transition-all group {eff === 'deleted' ? 'opacity-75' : ''} {upgrade ? 'mt-4' : ''}">
								{#if upgrade}
									<!-- מדבקת שדרוג: מפנה לתא הראשון שעוד לא מולא (לשדכנים / שאלון ההתאמה) -->
									<a
										href="/add/singles?edit={item.id}&level={upgrade.level}&upgrade=1"
										class="upgrade-sticker absolute -top-5 left-2 z-10 rounded-2xl border-2 border-white/90 bg-gradient-to-br from-yellow-300 via-amber-400 to-orange-500 px-4 py-2 text-center text-black shadow-2xl shadow-amber-500/40"
									>
										<span class="block text-lg md:text-xl font-black leading-tight">{tFn("profile.up_sticker")}</span>
										<span class="block text-[11px] font-bold">{tFn("profile.up_sticker_sub")}</span>
									</a>
								{/if}
								<a
									href="/{sp ? 'singles' : 'items'}/{item.id}"
									class="block"
								>
									<div class="flex items-start gap-3">
										{#if sp}
											<img src={sp.avatar} alt={sp.nickname} class="w-12 h-12 rounded-full object-cover flex-shrink-0 bg-pink-500/20 border border-pink-500/30" />
										{:else}
											<span class="text-3xl flex-shrink-0 mt-0.5"
												>{item.icon ?? "📋"}</span
											>
										{/if}
										<div class="min-w-0 flex-1">
											<div
												class="flex items-center gap-2 flex-wrap mb-1"
											>
												<h3
													class="text-white font-bold text-sm truncate group-hover:text-purple-300 transition-colors"
												>
													{sp ? `❤️ ${sp.nickname}${sp.label ? ' · ' + sp.label : ''}` : item.label}
												</h3>
												<span
													class="text-xs px-2 py-0.5 rounded-full font-bold flex-shrink-0
											  {eff === 'active'
														? 'bg-green-500/20 text-green-400 border border-green-500/30'
														: eff === 'frozen'
														? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
														: eff === 'deleted'
														? 'bg-red-500/20 text-red-300 border border-red-500/30'
														: 'bg-gray-500/20 text-gray-400 border border-gray-500/30'}"
												>
													{eff === "active"
														? tFn("status_active")
														: eff === "frozen"
															? tFn("profile.item_inactive")
															: eff === "deleted"
																? tFn("profile.item_deleted")
																: eff}
												</span>
												{#if eff === 'deleted'}
													<span class="text-[11px] font-bold {daysLeft > 0 ? 'text-amber-300' : 'text-gray-500'}">
														{daysLeft > 0 ? tFn("profile.restore_days_left", { n: daysLeft }) : tFn("profile.restore_window_over")}
													</span>
												{/if}
											</div>
											{#if item.description}
												<p
													class="text-gray-400 text-xs line-clamp-2"
												>
													{item.description}
												</p>
											{/if}
											<div class="flex items-center gap-3 mt-1.5 flex-wrap">
												{#if item.neighborhood}
													<span
														class="text-purple-400/70 text-xs"
														>📍 {item.neighborhood}</span
													>
												{/if}
												<span class="text-gray-600 text-xs">
													{new Date(
														item.created_at,
													).toLocaleDateString("he-IL")}
												</span>
												{#if item.view_count !== undefined}
													<span
														class="text-yellow-400/70 text-xs flex items-center gap-1"
													>
														{tFn("profile.item_visits", { n: item.view_count })}
													</span>
												{/if}
											</div>
										</div>
									</div>
								</a>
								{#if upgrade}
									<div class="mt-3 rounded-xl border border-amber-400/40 bg-amber-500/10 p-2.5">
										<p class="text-amber-100 text-xs leading-relaxed"><b>{tFn("profile.up_title")}</b> {tFn("profile.up_intro")}</p>
										<div class="mt-2 grid grid-cols-2 gap-2">
											{#each [
												{ lv: 2, done: upgrade.matchmakers, title: tFn("profile.up_mm_title"), sub: tFn("profile.up_mm_sub") },
												{ lv: 3, done: upgrade.quiz, title: tFn("profile.up_quiz_title"), sub: tFn("profile.up_quiz_sub") },
											] as s (s.lv)}
												<a
													href="/add/singles?edit={item.id}&level={s.lv}&upgrade=1"
													class="rounded-lg border px-2.5 py-1.5 transition-colors {s.done ? 'border-emerald-400/30 bg-emerald-500/10' : 'border-amber-300/50 bg-black/20 hover:bg-amber-500/15'}"
												>
													<span class="flex items-center justify-between gap-1 text-white text-xs font-black">
														{s.title}
														<span class="text-[10px] font-bold {s.done ? 'text-emerald-300' : 'text-amber-300'}">{s.done ? tFn("profile.up_done") : tFn("profile.up_fill")}</span>
													</span>
													<span class="block text-gray-300 text-[11px] leading-snug mt-0.5">{s.sub}</span>
												</a>
											{/each}
										</div>
									</div>
								{/if}
								{#if !sp || eff === 'deleted' || item.status === 'frozen' || republishedItemIds.includes(item.id)}
								<div class="mt-3 pt-3 border-t border-white/5 flex justify-end gap-2 flex-wrap">
									{#if eff === 'deleted' && daysLeft > 0}
										<button
											type="button"
											onclick={() => restoreOwnItem(item.id)}
											disabled={restoringItemId === item.id}
											class="text-[11px] font-bold text-emerald-400/90 hover:text-emerald-300 hover:bg-emerald-500/10 px-2.5 py-1 rounded-md transition-colors disabled:opacity-50"
											title={tFn("profile.restore_item_title")}
										>{restoringItemId === item.id ? '...' : tFn('profile.restore_item')}</button>
									{:else if item.status === 'frozen' && !republishedItemIds.includes(item.id)}
										<button
											type="button"
											onclick={() => republishOwnItem(item.id)}
											disabled={republishingItemId === item.id}
											class="text-[11px] font-bold text-green-400/90 hover:text-green-300 hover:bg-green-500/10 px-2.5 py-1 rounded-md transition-colors disabled:opacity-50"
											title={tFn("profile.republish_title")}
										>{republishingItemId === item.id ? '...' : tFn('profile.republish')}</button>
									{:else if republishedItemIds.includes(item.id)}
										<span class="text-[11px] font-bold text-green-300 px-2.5 py-1">{tFn("profile.republished")}</span>
									{/if}
									{#if eff !== 'deleted' && item.category !== 'singles'}
										<button
											type="button"
											onclick={() => openTransfer(item.id, item.label)}
											class="text-[11px] font-bold text-purple-300/90 hover:text-purple-200 hover:bg-purple-500/10 px-2.5 py-1 rounded-md transition-colors"
											title={tFn("profile.transfer_item_title")}
										>{tFn('profile.transfer_item')}</button>
									{/if}
									<!-- כרטיס פנויים: "מחק לצמיתות" רק אחרי שהמשתמש מחק אותו מתוך הכרטיס
									     (סטטוס "מחוק") - לצד "שחזר". בכרטיס פעיל אין כאן מחיקה. -->
									{#if !sp || eff === 'deleted'}
										<button
											type="button"
											onclick={() => deleteOwnItem(item.id, item.label)}
											disabled={deletingItemId === item.id}
											class="text-[11px] font-bold text-red-400/80 hover:text-red-300 hover:bg-red-500/10 px-2.5 py-1 rounded-md transition-colors disabled:opacity-50"
											title={tFn("profile.delete_forever_item_title")}
										>{deletingItemId === item.id ? '...' : tFn('profile.delete_forever')}</button>
									{/if}
								</div>
								{/if}
							</div>
{/snippet}

<!-- "האהבתי" - בראש "הנכסים שלי" לצד כרטיס הפנויים, או במקומו הרגיל כשאין כרטיס -->
{#snippet likedSection()}
				<!-- ===== סאב-מקטע: האהבתי (קיצורי דרך לפריטים שאהבתי). @container: בטור צר לצד
				     כרטיס הפנויים הרשתות הפנימיות יורדות לטור אחד, וברוחב מלא חוזרות לשניים ===== -->
				<div class="@container min-w-0 bg-[#0a1224]/60 rounded-2xl border border-white/10 p-3 md:p-4">
					<h3 class="text-white font-bold text-sm mb-3 flex items-center gap-2">
						<span class="text-lg" aria-hidden="true">❤️</span>
						{tFn("profile.liked_title")}
						{#if likedItems.length > 0}
							<span class="text-xs bg-rose-500/20 text-rose-300 border border-rose-500/30 px-2.5 py-0.5 rounded-full font-bold">{likedItems.length}</span>
						{/if}
					</h3>

					{#if likedItems.length === 0}
						<div class="text-center py-6">
							<span class="text-4xl block mb-2">💔</span>
							<p class="text-gray-400 text-sm mb-3">
								{tFn("profile.liked_empty")}
							</p>
							<p class="text-gray-500 text-xs leading-relaxed">
								{tFn("profile.liked_hint_click")} <a href="/giveaways" class="text-orange-400 hover:text-orange-300 font-bold">{tFn("profile.liked_giveaways_link")}</a>{tFn("profile.liked_hint_page")} <a href="/singles" class="text-pink-400 hover:text-pink-300 font-bold">{tFn("profile.liked_singles_link")}</a> {tFn("profile.liked_hint_or")} <a href="/babysitters" class="text-rose-400 hover:text-rose-300 font-bold">{tFn("profile.liked_babysitter_link")}</a> {tFn("profile.liked_hint_suffix")}
							</p>
						</div>
					{:else}
						<div class="flex flex-col gap-4">
							{#if likedGiveaways.length > 0}
								<div>
									<h4 class="text-white font-bold text-xs mb-2 flex items-center gap-2">
										<span class="text-orange-400">🎁</span>
										{tFn("profile.liked_giveaways")} ({likedGiveaways.length})
									</h4>
									<div class="grid grid-cols-1 @md:grid-cols-2 gap-3">
										{#each likedGiveaways as it (it.id)}
											<div class="group relative flex items-center gap-3 bg-white/5 hover:bg-white/8 border border-white/10 hover:border-orange-500/40 rounded-2xl p-3 transition-all">
												<a
													href={it.url}
													class="flex items-center gap-3 flex-1 min-w-0"
												>
													{#if it.image}
														<img
															src={it.image}
															alt=""
															loading="lazy"
															class="w-14 h-14 rounded-xl object-cover flex-shrink-0 bg-[#0a0f1a]"
														/>
													{:else}
														<div class="w-14 h-14 rounded-xl bg-orange-500/20 flex items-center justify-center text-2xl flex-shrink-0">🎁</div>
													{/if}
													<div class="min-w-0 flex-1">
														<p class="text-white text-sm font-bold truncate group-hover:text-orange-300 transition-colors">{it.label}</p>
														{#if it.summary}
															<p class="text-gray-400 text-xs truncate mt-0.5">📍 {it.summary}</p>
														{/if}
													</div>
												</a>
												<button
													type="button"
													onclick={() => unlike(it)}
													aria-label={tFn("profile.unlike")}
													title={tFn("profile.unlike")}
													class="shrink-0 w-8 h-8 rounded-full flex items-center justify-center bg-rose-500/10 hover:bg-rose-500/25 text-rose-300 hover:text-rose-200 text-base transition-colors"
												>❤️</button>
											</div>
										{/each}
									</div>
								</div>
							{/if}

							{#if likedSingles.length > 0}
								<div>
									<h4 class="text-white font-bold text-xs mb-2 flex items-center gap-2">
										<span class="text-pink-400">💑</span>
										{tFn("profile.liked_singles")} ({likedSingles.length})
									</h4>
									<div class="grid grid-cols-1 @md:grid-cols-2 gap-3">
										{#each likedSingles as it (it.id)}
											<div class="group relative flex items-center gap-3 bg-white/5 hover:bg-white/8 border border-white/10 hover:border-pink-500/40 rounded-2xl p-3 transition-all">
												<a
													href={it.url}
													class="flex items-center gap-3 flex-1 min-w-0"
												>
													<div class="w-14 h-14 rounded-full bg-pink-500/20 flex items-center justify-center text-2xl flex-shrink-0">
														{it.summary?.startsWith("👨") ? "👨" : "👩"}
													</div>
													<div class="min-w-0 flex-1">
														<p class="text-white text-sm font-bold truncate group-hover:text-pink-300 transition-colors">{it.label}</p>
														{#if it.summary}
															<p class="text-gray-400 text-xs truncate mt-0.5">{it.summary}</p>
														{/if}
													</div>
												</a>
												<button
													type="button"
													onclick={() => unlike(it)}
													aria-label={tFn("profile.unlike")}
													title={tFn("profile.unlike")}
													class="shrink-0 w-8 h-8 rounded-full flex items-center justify-center bg-rose-500/10 hover:bg-rose-500/25 text-rose-300 hover:text-rose-200 text-base transition-colors"
												>❤️</button>
											</div>
										{/each}
									</div>
								</div>
							{/if}

							{#if likedBabysitters.length > 0}
								<div>
									<h4 class="text-white font-bold text-xs mb-2 flex items-center gap-2">
										<span class="text-rose-400">👶</span>
										{tFn("profile.liked_babysitters")} ({likedBabysitters.length})
									</h4>
									<div class="grid grid-cols-1 @md:grid-cols-2 gap-3">
										{#each likedBabysitters as it (it.id)}
											<div class="group relative flex items-center gap-3 bg-white/5 hover:bg-white/8 border border-white/10 hover:border-rose-500/40 rounded-2xl p-3 transition-all">
												<a
													href={it.url}
													class="flex items-center gap-3 flex-1 min-w-0"
												>
													<div class="w-14 h-14 rounded-full bg-gradient-to-br from-pink-500 to-rose-600 flex items-center justify-center text-2xl flex-shrink-0 shadow-md">👶</div>
													<div class="min-w-0 flex-1">
														<p class="text-white text-sm font-bold truncate group-hover:text-rose-300 transition-colors">{it.label}</p>
														{#if it.summary}
															<p class="text-gray-400 text-xs truncate mt-0.5">📍 {it.summary}</p>
														{/if}
													</div>
												</a>
												<button
													type="button"
													onclick={() => unlike(it)}
													aria-label={tFn("profile.unlike")}
													title={tFn("profile.unlike")}
													class="shrink-0 w-8 h-8 rounded-full flex items-center justify-center bg-rose-500/10 hover:bg-rose-500/25 text-rose-300 hover:text-rose-200 text-base transition-colors"
												>❤️</button>
											</div>
										{/each}
									</div>
								</div>
							{/if}
						</div>
					{/if}
				</div>
{/snippet}

<div class="dense-zone max-w-3xl mx-auto px-4 py-8 overflow-x-hidden" dir="rtl">
	<!-- כפתור התחברות/הרשמה לאורחים בלבד -->
	{#if !data.user}
		<div class="mb-4 p-4 bg-[#0f172a] rounded-2xl border border-white/10">
			<!-- הודעה ברורה למשתמש חדש: בפעם הראשונה יש להירשם תחילה -->
			<p class="mb-3 text-center text-amber-200 text-[13px] sm:text-sm font-bold leading-relaxed">
				{tFn("profile.first_time_register")}
			</p>
			<!-- שני כפתורים ראשיים: התחבר / הירשם -->
			<div class="flex flex-wrap justify-center gap-2">
				<button
					type="button"
					onclick={() => (showLoginOptions = !showLoginOptions)}
					aria-expanded={showLoginOptions}
					class="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-blue-600
				          hover:from-purple-500 hover:to-blue-500 text-white text-sm font-bold
				          shadow-lg transition-all duration-200 hover:-translate-y-0.5 cursor-pointer"
				>
					{tFn("profile.login_connect")}
					<svg class="w-4 h-4 transition-transform duration-300 {showLoginOptions ? 'rotate-180' : ''}"
						viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
						<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
					</svg>
				</button>
				<a
					href="/register"
					class="register-glow group relative px-6 py-2.5 rounded-xl border border-white/15 hover:border-purple-500/50
				          text-gray-300 hover:text-white text-sm font-bold transition-all hover:bg-white/5"
				>
					{tFn("profile.register")}
					<span class="absolute top-full right-1/2 translate-x-1/2 mt-2 hidden group-hover:block
					             bg-gray-900 text-white text-xs font-bold rounded-lg px-3 py-1.5
					             whitespace-nowrap border border-white/10 shadow-xl pointer-events-none z-50">
						{tFn("profile.register_tooltip")}
					</span>
				</a>
			</div>

			<!-- אפשרויות התחברות - נפתחות בלחיצה על 'התחבר' -->
			{#if showLoginOptions}
				<div class="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
					<!-- 1. יוצאים לחירות (החשבון המאוחד לכל אתרי gofreeil) -->
					<!-- הזיהוי עובד רק דרך עוגיית gofreeil-auth (פר-דפדפן, לא חוצה-מכשירים).
					     אם היא חסרה/פגה - loginWithGofreeil מציג עצה במקום כישלון שקט. -->
					<button
						type="button"
						onclick={loginWithGofreeil}
						disabled={ssoLoading}
						class="flex items-center justify-center gap-2 px-4 py-3 rounded-xl cursor-pointer
						       bg-gradient-to-r from-amber-500/15 to-pink-500/15 border border-amber-400/30
						       hover:border-amber-400/60 text-sm font-bold text-white transition-all hover:-translate-y-0.5
						       disabled:opacity-60 disabled:cursor-not-allowed"
					>
						{#if ssoLoading}
							<span class="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>
							{tFn("profile.sso_identifying")}
						{:else}
							<span class="text-base">🕊️</span>
							{tFn("profile.login_gofreeil")}
						{/if}
					</button>
					<!-- 2. גוגל -->
					<button
						type="button"
						onclick={() => signIn("google", { callbackUrl: "/profile" })}
						class="flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-white/5 hover:bg-white/10
						       border border-white/10 hover:border-red-400/40 text-sm font-bold text-gray-200 transition-all cursor-pointer"
					>
						<img src="https://www.google.com/favicon.ico" class="w-4 h-4" alt="" />
						{tFn("profile.login_google")}
					</button>
					<!-- 3. פייסבוק -->
					<button
						type="button"
						onclick={() => signIn("facebook", { callbackUrl: "/profile" })}
						class="flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-white/5 hover:bg-white/10
						       border border-white/10 hover:border-blue-400/40 text-sm font-bold text-gray-200 transition-all cursor-pointer"
					>
						<img src="https://www.facebook.com/favicon.ico" class="w-4 h-4" alt="" />
						{tFn("profile.login_facebook")}
					</button>
					<!-- 4. שם משתמש וסיסמה -->
					<a
						href="/login?redirect=/profile"
						class="flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-white/5 hover:bg-white/10
						       border border-white/10 hover:border-purple-400/40 text-sm font-bold text-gray-200 transition-all"
					>
						<span class="text-base">🔑</span>
						{tFn("profile.login_password")}
					</a>
				</div>

				<!-- הודעת שגיאה + עצה כשזיהוי "יוצאים לחירות" לא הצליח -->
				{#if ssoError}
					<div role="alert" class="mt-3 rounded-xl bg-amber-500/10 border border-amber-400/30 px-4 py-3 text-right">
						<p class="text-amber-200 text-sm font-medium leading-relaxed">{ssoError}</p>
					</div>
				{/if}
			{/if}
		</div>
	{/if}

	<!-- ===== לשוניות ניווט - נייד בלבד ===== -->
	<div class="md:hidden flex gap-1 mb-3">
		{#each [{ id: "main", icon: "🎛️", label: tFn("profile.tab_main") }, { id: "profile", icon: "👤", label: tFn("profile.tab_profile") }, { id: "messages", icon: "💬", label: tFn("profile.tab_messages") }, { id: "items", icon: "💼", label: tFn("profile.tab_items") }, { id: "levels", icon: "🔑", label: tFn("profile.tab_levels") }, { id: "feedback", icon: "✉️", label: tFn("profile.tab_feedback") }] as tab}
			<button
				type="button"
				onclick={() => selectTab(tab.id as typeof mobileTab)}
				class="relative flex-1 min-w-0 flex flex-col items-center justify-center gap-1 px-1 py-2.5 rounded-2xl text-[13px] leading-tight font-bold transition-all
					{mobileTab === tab.id
					? 'bg-purple-600/30 border border-purple-500/50 text-white'
					: 'bg-white/5 border border-white/10 text-gray-400 hover:text-white hover:bg-white/10'}"
			>
				<span class="text-xl leading-none">{tab.icon}</span>
				<span class="text-center">{tab.label}</span>
				{#if tab.id === "messages" && finalUnreadCount > 0}
					<span class="absolute top-1 left-1 min-w-[16px] h-[16px] px-1 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 border border-[#0f172a] text-white text-[9px] font-black leading-none flex items-center justify-center">{finalUnreadCount}</span>
				{:else if tab.id === "items" && data.items.length > 0}
					<span class="absolute top-1 left-1 min-w-[16px] h-[16px] px-1 rounded-full bg-purple-500 border border-[#0f172a] text-white text-[9px] font-black leading-none flex items-center justify-center">{data.items.length}</span>
				{/if}
			</button>
		{/each}
	</div>

	<!-- ===== קיצורי דרך - דסקטופ בלבד ===== -->
	<!-- בדסקטופ כל המקטעים גלויים בערימה; הכפתורים גוללים ישירות למקטע המבוקש -->
	<!-- המספרים תואמים למספרי המקטעים שמופיעים בכותרות -->
	<div class="hidden md:flex gap-2 mb-3">
		{#each [{ id: "messages", num: 2, icon: "💬", label: tFn("profile.tab_messages") }, { id: "items", num: 3, icon: "💼", label: tFn("profile.tab_items") }, { id: "levels", num: 4, icon: "🔑", label: tFn("profile.tab_levels") }, { id: "profile", num: 5, icon: "👤", label: tFn("profile.tab_profile") }, { id: "feedback", num: 6, icon: "✉️", label: tFn("profile.tab_feedback") }] as sc}
			<button
				type="button"
				onclick={() =>
					gotoSection(sc.id as "main" | "messages" | "items" | "levels" | "profile" | "feedback")}
				class="flex flex-1 basis-0 min-w-0 items-center justify-center gap-2 px-4 py-2 rounded-md text-sm font-bold bg-white/5 border border-white/10 text-gray-300 hover:text-white hover:bg-purple-600/25 hover:border-purple-500/50 transition-all cursor-pointer"
			>
				<span class="text-base leading-none">{sc.icon}</span>
				<span>{sc.label}</span>
				{#if sc.id === "messages" && finalUnreadCount > 0}
					<span class="flex-shrink-0 min-w-[18px] h-[18px] px-1 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-white text-[10px] font-black leading-none flex items-center justify-center">{finalUnreadCount}</span>
				{:else if sc.id === "items" && data.items.length > 0}
					<span class="flex-shrink-0 min-w-[18px] h-[18px] px-1 rounded-full bg-purple-500 text-white text-[10px] font-black leading-none flex items-center justify-center">{data.items.length}</span>
				{/if}
			</button>
		{/each}
	</div>

	<!-- באנר outage - מוצג כש-Strapi לא זמין -->
	{#if data.user && data.strapiAvailable === false}
		<div
			class="mb-3 rounded-2xl border-2 border-amber-500/40 bg-gradient-to-r from-amber-500/15 to-orange-500/10 px-4 py-3 flex items-start gap-3 shadow-lg"
			role="alert"
		>
			<span class="text-2xl flex-shrink-0">⚠️</span>
			<div class="flex-1 min-w-0">
				<p class="text-amber-200 font-black text-sm md:text-base mb-0.5">
					{tFn("profile.outage_title")}
				</p>
				<p class="text-amber-100/80 text-xs md:text-sm">
					{tFn("profile.outage_body_secure")}
					{#if data.userFromStaleCache}
						{tFn("profile.outage_body_stale")}
					{/if}
					{tFn("profile.outage_body_retry")}
				</p>
			</div>
			<button
				type="button"
				onclick={() => location.reload()}
				class="flex-shrink-0 px-3 py-1.5 rounded-lg bg-amber-500/20 text-amber-200 text-xs font-black border border-amber-500/40 hover:bg-amber-500/30 transition-colors"
			>
				{tFn("profile.refresh")}
			</button>
		</div>
	{/if}

	<!-- ===== טיפ לצופה - מעודד למלא שכונה ופרטים ===== -->
	{#if data.user && effectiveLevel === 1 && !viewerTipDismissed}
		<div
			class="mb-4 rounded-2xl border border-purple-500/30 bg-gradient-to-r from-blue-600/15 to-purple-600/15 px-4 py-3 md:px-5 md:py-4 flex items-start gap-3 shadow-lg"
			role="status"
		>
			<span class="text-2xl flex-shrink-0">👋</span>
			<div class="flex-1 min-w-0">
				<p class="text-white font-black text-sm md:text-base mb-0.5">
					{tFn("profile.viewer_level_prefix")} <span class="text-purple-300">{tFn("profile.role_viewer")}</span>
				</p>
				<p class="text-gray-300 text-xs md:text-sm leading-relaxed">
					{tFn("profile.viewer_tip_body")}
				</p>
				<button
					type="button"
					onclick={scrollToEditProfile}
					class="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-purple-600/30 text-purple-100 text-xs md:text-sm font-black border border-purple-500/40 hover:bg-purple-600/50 transition-colors cursor-pointer"
				>
					{tFn("profile.complete_my_details")}
				</button>
			</div>
			<button
				type="button"
				onclick={dismissViewerTip}
				class="flex-shrink-0 w-7 h-7 flex items-center justify-center rounded-full text-gray-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
				aria-label={tFn("profile.close")}
			>
				✕
			</button>
		</div>
	{/if}

	<!-- ===== קומה 1: האזור האישי ===== -->
	<div
		class="bg-[#0f172a] rounded-3xl border border-white/10 p-4 md:p-6 shadow-xl mb-2 {mobileTab !==
		'main'
			? 'hidden md:block'
			: ''}"
	>
		<!-- כותרת + כפתור התנתקות -->
		<div class="flex items-center justify-between mb-5">
			<div class="flex items-center gap-2">
				<h2 class="text-base font-black text-white">
					<span class="md:hidden">{tFn("profile.tab_main")}</span>
					<span class="hidden md:inline"
						>{tFn("section_personal_area")}</span
					>
				</h2>
			</div>
			<div class="flex items-center gap-2">
				<!-- כפתורי ניהול סופר־אדמין הועברו לסקציית "הנכסים שלי" → "ניהול האתר" -->

				{#if data.user}
					<button
						onclick={async () => {
							// מחיקת עוגיות ה-JWT לפני signOut - אחרת ssoAutoAdopt מחבר מחדש אוטומטית
							try { await fetch('/api/logout', { method: 'POST' }); } catch { /* ממשיכים */ }
							signOut({ callbackUrl: "/" });
						}}
						class="text-sm font-bold text-gray-400 hover:text-red-400 transition-colors cursor-pointer px-4 py-2 rounded-xl hover:bg-red-500/10 border border-white/10 hover:border-red-500/30"
						title={tFn("logout_btn")}
					>
						{tFn("logout_btn")}
					</button>
				{/if}
			</div>
		</div>

		<!-- נייד: שם(ימין)|אווטר(מרכז)|ארנק קטן(שמאל) | דסקטופ: RTL אווטר|ארנק|שם -->
		<div
			class="flex flex-wrap md:flex-nowrap items-stretch gap-3 md:gap-6 w-full"
			style="justify-content: space-between;"
		>
			<!-- אווטר + מעגל מילוי -->
			<div
				class="order-2 md:order-1 flex-shrink-0 flex flex-col items-center justify-between min-h-[120px] mr-2"
			>
				<div
					class="relative cursor-pointer"
					onmouseenter={() => (showRingTooltip = true)}
					onmouseleave={() => (showRingTooltip = false)}
					onmousemove={handleRingMouseMove}
					onclick={scrollToEditProfile}
					onkeydown={(e) => {
						if (e.key === "Enter" || e.key === " ")
							scrollToEditProfile();
					}}
					role="button"
					tabindex={0}
					aria-label={tFn(nextTipKey)}
				>
					{#if avatarPreview}
						<img
							src={avatarPreview}
							alt={tFn("profile_photo")}
							class="w-24 h-24 rounded-full border-2 border-purple-500/40 shadow-xl object-cover"
						/>
					{:else}
						<div
							class="w-24 h-24 rounded-full bg-gray-700
						            flex items-center justify-center border-2 border-gray-600 shadow-xl"
						>
							<svg
								viewBox="0 0 24 24"
								class="w-12 h-12 text-gray-400"
								fill="currentColor"
								xmlns="http://www.w3.org/2000/svg"
							>
								<circle cx="12" cy="8" r="4" />
								<path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
							</svg>
						</div>
					{/if}

					<!-- מעגל מילוי פרופיל -->
					<svg
						class="absolute -inset-[6px] -rotate-90 pointer-events-none"
						viewBox="0 0 92 92"
						xmlns="http://www.w3.org/2000/svg"
						use:ringObserver
					>
						<circle
							cx="46"
							cy="46"
							r="43"
							stroke="rgba(255,255,255,0.08)"
							stroke-width="3"
							fill="none"
						/>
						<circle
							cx="46"
							cy="46"
							r="43"
							stroke={ringColor}
							stroke-width="3"
							fill="none"
							stroke-linecap="round"
							stroke-dasharray={ringCircumference}
							stroke-dashoffset={ringCircumference *
								(1 - Math.min(animatedCompletion, 100) / 100)}
							style="filter: drop-shadow(0 0 4px {ringColor}88);"
						/>
					</svg>

					<!-- עיגול הודעות - שמאל מטה -->
					{#if finalUnreadCount > 0}
						<button
							onclick={(e) => {
								e.stopPropagation();
								scrollToMessages();
							}}
							class="absolute -bottom-1 -left-1 px-2 h-[22px]
						       bg-orange-500 border-2 border-[#0f172a] rounded-full
						       flex items-center justify-center cursor-pointer
						       text-white text-[11px] font-black leading-none shadow-lg
						       hover:bg-orange-400 transition-colors whitespace-nowrap"
						>
							{tFn("profile.messages_badge", { n: finalUnreadCount })}
						</button>
					{/if}
				</div>

				<!-- תווית סטטוס מתחת לתמונה -->
				<div
					class="relative flex items-center gap-2 flex-wrap justify-center mt-auto pt-4"
				>
					<span class="text-base text-orange-400 font-bold"
						>{tFn("profile.status")}</span
					>
					{#if true}
						{@const currentStatus = statusOptions().find(
							(o) => o.value === status,
						)}
						<button
							type="button"
							onclick={() => (showStatusMenu = !showStatusMenu)}
							class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold cursor-pointer transition-all hover:scale-105
								{status === 'active'
								? 'bg-green-500/20 text-green-400 border border-green-500/30 hover:bg-green-500/30'
								: 'bg-purple-500/20 text-purple-300 border border-purple-500/30 hover:bg-purple-500/30'}"
						>
							{currentStatus?.emoji ?? "🟢"}
							{currentStatus?.label ?? tFn("profile.st_default")} ▾
						</button>
					{/if}

					{#if showStatusMenu}
						<!-- backdrop -->
						<button
							type="button"
							class="fixed inset-0 z-40"
							onclick={() => (showStatusMenu = false)}
							aria-label={tFn("profile.close_menu")}
						></button>
						<!-- תפריט -->
						<div
							class="absolute top-full mt-2 right-0 z-50 bg-[#0f172a] border border-white/15 rounded-2xl shadow-2xl p-2 min-w-[180px] flex flex-col gap-1"
						>
							{#each statusOptions() as opt}
								<button
									type="button"
									onclick={() => updateStatus(opt.value)}
									class="flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-bold transition-all cursor-pointer text-right
										{status === opt.value
										? 'bg-purple-600/30 text-white'
										: 'text-gray-300 hover:bg-white/8 hover:text-white'}"
								>
									{opt.emoji}
									{opt.label}
									{#if status === opt.value}<span
											class="mr-auto text-purple-400 text-xs"
											>✓</span
										>{/if}
								</button>
							{/each}
						</div>
					{/if}
				</div>
			</div>

			<!-- הארנק שלי - גם בנייד בלשונית ראשי -->
			<a
				href="/receipts"
				class="order-3 md:order-2 flex-1 {mobileTab === 'main'
					? 'flex'
					: 'hidden md:flex'} flex-col items-center justify-between cursor-pointer group select-none no-underline"
			>
				<div
					class="w-20 md:w-52 group-hover:scale-105 transition-transform duration-200 md:-mt-8"
					style="-webkit-mask-image: radial-gradient(ellipse 60% 60% at 50% 50%, black 20%, transparent 80%); mask-image: radial-gradient(ellipse 60% 60% at 50% 50%, black 20%, transparent 80%);"
				>
					<img
						src="/images/wallet.webp"
						alt={tFn("profile.wallet_alt")}
						class="w-full h-auto block"
					/>
				</div>
				<span
					class="text-xs md:text-base text-gray-300 font-bold pt-1 md:pt-4 mt-auto text-center"
					>{tFn("profile.my_balance")}<br class="md:hidden" /><span
						class="text-green-400"
					>
						{(data.user as { balance?: number })?.balance ??
							0}₪</span
					></span
				>
			</a>

			<div
				class="order-1 md:order-3 min-w-0 flex-shrink-0 flex flex-col justify-between pl-4 md:pl-8"
			>
				<div class="flex flex-col gap-0.5">
					<div class="flex items-center gap-2">
						<h1
							class="text-2xl font-black truncate {data.user
								?.nickname || data.user?.name
								? 'text-white'
								: 'text-gray-500 italic'}"
						>
							{data.user?.nickname ||
								data.user?.name ||
								tFn("profile.anonymous_viewer")}
						</h1>
					</div>
					{#if data.user?.email}
						<p class="text-gray-400 text-sm">{data.user.email}</p>
					{/if}
					<p class="text-purple-400 text-sm">
						{#if savedNeighborhood || savedCity}
							📍 {[savedNeighborhood, savedCity]
								.filter(Boolean)
								.join(", ")}
						{:else}
							📍 {tFn("profile.unknown_neighborhood")}
						{/if}
					</p>
				</div>
				<div class="flex-1 min-h-[24px]"></div>
				<div class="flex gap-3 mt-2 flex-wrap items-center">
					{#if data.items.length > 0}
						<span
							class="text-sm text-blue-400 font-bold"
						>
							{data.items.length}
							{tFn("publications_count")}
						</span>
					{/if}
					<span
						class="text-sm text-amber-300 font-bold"
						title={tFn("profile.shares_title")}
					>
						📈 {userShares.toLocaleString("he-IL")} {tFn("profile.shares")}
					</span>
				</div>
				<div
					class="flex items-center gap-1.5 cursor-pointer hover:opacity-80 transition-opacity"
					onclick={scrollToLevels}
					onkeydown={(e) => {
						if (e.key === "Enter" || e.key === " ")
							scrollToLevels();
					}}
					role="button"
					tabindex={0}
				>
					<span class="text-white/50 text-base font-bold">{tFn("profile.level_label")}</span>
					{#if isUserAdmin}
						<span class="text-red-400 text-base font-black"
							>{(data.user as any)?.role === "super_admin"
								? tFn("profile.role_super")
								: tFn("profile.role_nbh_admin")}</span
						>
					{:else if (data.user as any)?.coordinator_of?.length > 0}
						<span class="text-amber-400 text-base font-black"
							>{tFn("profile.role_coordinator")}</span
						>
					{:else if userLevel >= 2}
						<span class="text-emerald-400 text-base font-black"
							>{tFn("profile.role_user")}</span
						>
					{:else}
						<span class="text-gray-400 text-base font-black"
							>{tFn("profile.role_viewer")}</span
						>
					{/if}
				</div>
			</div>
		</div>
		<div class="mt-2"></div>
	</div>

	<!-- ===== ניהול האתר (סופר־אדמין בלבד) - מתחת ללוח הבקרה ===== -->
	{#if isSuperAdmin}
		<div class="bg-gradient-to-br from-amber-500/10 to-emerald-500/10 rounded-2xl border border-amber-500/30 p-3 md:p-4 mb-2 {mobileTab !== 'main' ? 'hidden md:block' : ''}">
			<div class="flex items-center justify-between gap-2 mb-3 flex-wrap">
				<h3 class="text-white font-bold text-sm flex items-center gap-2">
					<span class="text-amber-400 text-lg">👑</span>
					{tFn("profile.site_admin")}
					<span class="text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded-full font-bold">{tFn("profile.super_admin_badge")}</span>
				</h3>
				{#if isPrimaryAdmin}
					<a
						href="https://api.gofreeil.com/admin"
						target="_blank"
						rel="noopener noreferrer"
						class="text-[10px] text-white/35 hover:text-white/70 transition-colors px-1.5 py-0.5"
						title={tFn("profile.strapi_title")}
					>
						🗄️ Strapi DB
					</a>
				{/if}
			</div>
			<div class="flex flex-wrap gap-2">
				<a
					href="/admin?tab=users"
					class="relative flex-1 min-w-[160px] text-xs md:text-sm font-bold text-amber-300 hover:text-amber-200 transition-colors cursor-pointer px-3 py-2 rounded-lg hover:bg-amber-500/10 border border-amber-500/30 hover:border-amber-400/50 flex items-center justify-center gap-1.5"
					title={tFn("profile.manage_users_title")}
				>
					{tFn("profile.manage_users_short")}
					{#if (data.registeredUsersCount ?? 0) > 0}
						<span class="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-amber-500/30 text-amber-100 border border-amber-400/40 text-[11px] font-black">
							{data.registeredUsersCount}
						</span>
					{/if}
				</a>
				<a
					href="/admin/ads-review"
					class="relative flex-1 min-w-[160px] text-xs md:text-sm font-bold text-emerald-300 hover:text-emerald-200 transition-colors cursor-pointer px-3 py-2 rounded-lg hover:bg-emerald-500/10 border border-emerald-500/30 hover:border-emerald-400/50 flex items-center justify-center gap-1.5"
					title={tFn("profile.manage_content_title")}
				>
					{tFn("profile.manage_content_short")}
					{#if (data.pendingAdsCount ?? 0) > 0}
						<span class="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-amber-500 text-black text-[11px] font-black shadow-lg animate-pulse">
							{data.pendingAdsCount}
						</span>
					{/if}
				</a>
				<a
					href="/admin/chats"
					class="flex-1 min-w-[160px] text-xs md:text-sm font-bold text-sky-300 hover:text-sky-200 transition-colors cursor-pointer px-3 py-2 rounded-lg hover:bg-sky-500/10 border border-sky-500/30 hover:border-sky-400/50 flex items-center justify-center gap-1.5"
					title={tFn("profile.chats_title")}
				>
					{tFn("profile.chats_short")}
				</a>
				<a
					href="/coordinator"
					class="flex-1 min-w-[160px] text-xs md:text-sm font-bold text-emerald-300 hover:text-emerald-200 transition-colors cursor-pointer px-3 py-2 rounded-lg hover:bg-emerald-500/10 border border-emerald-500/30 hover:border-emerald-400/50 flex items-center justify-center gap-1.5"
					title={tFn("profile.coord_area_title")}
				>
					🏘️ {tFn("profile.coord_area_short")}
				</a>
					<a
						href="/singles/matchmaker"
						class="flex-1 min-w-[160px] text-xs md:text-sm font-bold text-pink-300 hover:text-pink-200 transition-colors cursor-pointer px-3 py-2 rounded-lg hover:bg-pink-500/10 border border-pink-500/30 hover:border-pink-400/50 flex items-center justify-center gap-1.5"
						title={tFn("profile.matchmakers_title")}
					>
						💞 {tFn("profile.matchmakers")}
							{#if pendingMatchmakerCount > 0}
								<span class="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-amber-500 text-black text-[11px] font-black shadow-lg">
									{pendingMatchmakerCount}
								</span>
							{/if}
					</a>
			</div>
		</div>
	{:else if isUserAdmin || ((data.user as any)?.coordinator_of?.length ?? 0) > 0}
		<div class="bg-gradient-to-br from-emerald-500/10 to-blue-500/10 rounded-2xl border border-emerald-500/30 p-3 md:p-4 mb-2 {mobileTab !== 'main' ? 'hidden md:block' : ''}">
			<div class="flex items-center justify-between gap-2 mb-3 flex-wrap">
				<h3 class="text-white font-bold text-sm flex items-center gap-2">
					<span class="text-emerald-400 text-lg">🏘️</span>
					{tFn("profile.coord_area")}
				</h3>
			</div>
			<div class="flex flex-wrap gap-2">
				{#if ((data.user as any)?.coordinator_of?.length ?? 0) > 0}
					<a
						href="/coordinator"
						class="flex-1 min-w-[160px] text-center text-xs md:text-sm font-bold text-emerald-300 hover:text-emerald-200 transition-colors cursor-pointer px-3 py-2 rounded-lg hover:bg-emerald-500/10 border border-emerald-500/30 hover:border-emerald-400/50"
						title={tFn("profile.coord_area_title")}
					>
						{tFn("profile.coord_enter")}
					</a>
				{/if}
				{#if isUserAdmin}
					<!-- אדמין שמונה מקבל את ההתראה על בקשת פרסום חדשה, ולכן צריך גם
					     דרך קבועה להיכנס לאשר/לדחות ולנהל את הפרסומות שכבר באתר -->
					<a
						href="/admin/ads-review"
						class="relative flex-1 min-w-[160px] text-center text-xs md:text-sm font-bold text-amber-300 hover:text-amber-200 transition-colors cursor-pointer px-3 py-2 rounded-lg hover:bg-amber-500/10 border border-amber-500/30 hover:border-amber-400/50 flex items-center justify-center gap-1.5"
						title={tFn("profile.manage_content_title")}
					>
						{tFn("profile.manage_content")}
						{#if (data.pendingAdsCount ?? 0) > 0}
							<span class="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-amber-500 text-black text-[11px] font-black shadow-lg animate-pulse">
								{data.pendingAdsCount}
							</span>
						{/if}
					</a>
					<a
						href="/admin/chats"
						class="flex-1 min-w-[160px] text-center text-xs md:text-sm font-bold text-sky-300 hover:text-sky-200 transition-colors cursor-pointer px-3 py-2 rounded-lg hover:bg-sky-500/10 border border-sky-500/30 hover:border-sky-400/50"
						title={tFn("profile.chats_title")}
					>
						{tFn("profile.chats_short")}
					</a>
				{/if}
			</div>
		</div>
	{/if}

	<!-- ===== שדכן/ית מערכת מאושר/ת - כניסה לכלי השדכנות (רק למי שכבר שדכן) ===== -->
	{#if data.isApprovedMatchmaker}
		<a href="/singles/matchmaker" class="group block mb-2 rounded-2xl bg-gradient-to-r from-rose-500/15 to-pink-500/10 border border-rose-500/40 px-4 py-3.5 hover:border-rose-500/70 transition {mobileTab !== 'main' ? 'hidden md:block' : ''}">
			<div class="flex items-center gap-3">
				<div class="text-2xl">💘</div>
				<div class="flex-1 text-right">
					<p class="text-white font-bold text-sm">{tFn("extras.s_mm_approved")}</p>
					<p class="text-rose-200/80 text-xs mt-0.5">{tFn("extras.s_mm_tools_hint")}</p>
				</div>
				<span class="shrink-0 inline-flex items-center gap-1.5 bg-gradient-to-l from-rose-600 to-fuchsia-600 text-white text-sm font-bold ps-3 pe-2 py-2 rounded-xl shadow-lg shadow-rose-600/30 ring-1 ring-white/15 group-hover:from-rose-500 group-hover:to-fuchsia-500 group-hover:shadow-rose-500/50 transition-all">
					<svg class="w-4 h-4 opacity-90" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
						<path d="M15 4V2"/><path d="M15 16v-2"/><path d="M8 9h2"/><path d="M20 9h2"/><path d="M17.8 11.8 19 13"/><path d="M15 9h.01"/><path d="M17.8 6.2 19 5"/><path d="m3 21 9-9"/><path d="M12.2 6.2 11 5"/>
					</svg>
					{tFn("extras.s_mm_tools_btn")}
					<span class="w-5 h-5 rounded-lg bg-white/20 flex items-center justify-center transition-transform group-hover:-translate-x-0.5 ltr:group-hover:translate-x-0.5">
						<svg class="w-3.5 h-3.5 ltr:rotate-180" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
					</span>
				</span>
			</div>
		</a>
	{/if}

	<!-- ===== קומה 2: הודעות אישיות ===== -->
	<div
		id="sec-messages"
		class="relative bg-[#0f172a] rounded-3xl border border-white/10 p-4 md:p-6 shadow-xl mb-2 overflow-hidden
	            before:absolute before:inset-x-0 before:top-0 before:h-24 before:rounded-t-3xl
	            before:bg-gradient-to-b before:from-white/8 before:to-transparent
	            before:transition-all before:duration-300 before:pointer-events-none
	            hover:before:from-white/18 {!showMessages
			? 'cursor-pointer'
			: ''} {mobileTab !== 'messages' ? 'hidden md:block' : ''}"
		role="presentation"
		onclick={() => {
			if (!showMessages) showMessages = true;
		}}
	>
		<div
			class="relative flex items-center justify-between cursor-pointer select-none -mx-4 px-4 -mt-4 pt-3 md:-mx-6 md:px-6 md:-mt-6 md:pt-4 min-h-14 {showMessages
				? 'pb-4 mb-4'
				: 'pb-4'}"
			onclick={(e) => {
				e.stopPropagation();
				showMessages = !showMessages;
			}}
			role="button"
			tabindex={0}
			onmouseenter={() => {
				secTipShow = true;
				secTipIsOpen = showMessages;
			}}
			onmouseleave={() => (secTipShow = false)}
			onmousemove={(e) => handleSecMouseMove(e, showMessages)}
			onkeydown={(e) => {
				if (e.key === "Enter" || e.key === " ") {
					if (showMessages) {
						showMessages = false;
					} else {
						showMessages = true;
					}
				}
			}}
		>
			<h2 class="text-xl font-black text-white flex items-center gap-2">
				{tFn("profile.messages_title")}
			</h2>
			<div class="flex items-center gap-2">
				{#if finalUnreadCount > 0}
					<span
						class="text-sm bg-purple-500/20 text-purple-300 border border-purple-500/30 px-3 py-1.5 rounded-full font-bold"
						>{tFn("profile.unread_count", { n: finalUnreadCount })}</span
					>
				{/if}
				<svg
					class="w-4 h-4 text-yellow-400 transition-transform duration-300 flex-shrink-0 {showMessages
						? 'rotate-180'
						: ''}"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2.5"
					stroke-linecap="round"
					stroke-linejoin="round"
					><polyline points="6 9 12 15 18 9" /></svg
				>
			</div>
		</div>

		{#if showMessages}
			<div
				class="flex flex-col gap-3"
				role="presentation"
				onclick={(e) => e.stopPropagation()}
			>
				<!-- הפרדה בין התראות מערכת להתראות פרטיות - אותם צבעים כמו בהדר -->
				{#if finalDisplayedMessages.length > 0 || msgChannel !== "all"}
					<div class="flex flex-wrap items-center gap-2">
						{#each [{ id: "all", label: tFn("profile.msg_ch_all"), n: finalUnreadCount, on: "bg-gradient-to-br from-indigo-500 to-violet-600 border-violet-400/60 text-white" }, { id: "system", label: tFn("profile.msg_ch_system"), n: systemUnreadCount, on: "bg-gradient-to-br from-rose-500 to-red-600 border-rose-400/60 text-white" }, { id: "private", label: tFn("profile.msg_ch_private"), n: privateUnreadCount, on: "bg-gradient-to-br from-emerald-500 to-green-600 border-emerald-400/60 text-white" }] as ch}
							<button
								type="button"
								onclick={() => (msgChannel = ch.id as "all" | "system" | "private")}
								aria-pressed={msgChannel === ch.id}
								class="flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-black transition-all cursor-pointer
									{msgChannel === ch.id
									? ch.on
									: 'bg-white/5 border-white/10 text-gray-400 hover:text-white hover:bg-white/10'}"
							>
								<span>{ch.label}</span>
								<span
									class="min-w-[18px] h-[18px] px-1 rounded-full text-[10px] leading-none flex items-center justify-center
										{msgChannel === ch.id ? 'bg-black/25' : 'bg-white/10'}">{ch.n}</span
								>
							</button>
						{/each}
					</div>
				{/if}
				{#if lrNotice}
					<!-- משוב אישור/דחייה בתוך הדף (במקום alert של הדפדפן) -->
					<div
						class="flex items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 text-sm font-bold {lrNotice.kind === 'success'
							? 'bg-green-500/10 border-green-500/40 text-green-200'
							: 'bg-red-500/10 border-red-500/40 text-red-200'}"
					>
						<span>{lrNotice.text}</span>
						<button
							type="button"
							onclick={() => (lrNotice = null)}
							class="text-xs text-gray-400 hover:text-white transition-colors cursor-pointer flex-shrink-0"
							title={tFn("profile.close")}
						>
							✕
						</button>
					</div>
				{/if}
				{#each channelMessages as msg}
					{@const isDraft = (msg as { isDraft?: boolean }).isDraft}
					{@const msgLr = (msg as LrMsg).lr ? (msg as LrMsg) : null}
					{@const msgAd = (msg as AdMsg).adSubId ? (msg as AdMsg) : null}
					{@const msgCoord = (msg as CoordMsg).coordReq ? (msg as CoordMsg) : null}
					{@const msgSingles = (msg as SinglesReqMsg).singlesReq ? (msg as SinglesReqMsg) : null}
					{@const msgWish = (msg as WishMsg).wishId && !(msg as { handled?: boolean }).handled ? (msg as WishMsg) : null}
					{@const msgCard = (msg as SinglesCardMsg).kind === 'singles_review' && (msg as SinglesCardMsg).singlesItemId && !(msg as { handled?: boolean }).handled ? (msg as SinglesCardMsg) : null}
					{@const isSinglesReview = (msg as { kind?: string }).kind === 'singles_review' && !(msg as { handled?: boolean }).handled}
					{@const isSinglesMatch = msg.id === 'singles-match'}
					{@const msgLink = (msg as { link?: string }).link}
					{@const navTarget = isSinglesMatch ? '/singles' : msgLink}
					{@const isClickable = !!navTarget}
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<!-- role/tabindex/onkeydown נקבעים יחד באותו תנאי: כשהכרטיס
					     לחיץ הוא role="link" עם tabindex, וכשלא - אין אף אחד מהם.
					     המנתח לא יכול להוכיח את הקשר הזה סטטית -->
					<div
						role={isClickable ? 'link' : undefined}
						tabindex={isClickable ? 0 : undefined}
						aria-label={isSinglesMatch ? tFn('profile.open_singles_board') : (isClickable ? tFn('profile.open_admin_msg') : undefined)}
						onclick={isClickable ? () => openMsgLink(navTarget!) : undefined}
						onkeydown={isClickable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMsgLink(navTarget!); } } : undefined}
						class="flex items-start gap-3 rounded-2xl border px-4 py-3 transition-all
							{isClickable ? 'cursor-pointer hover:scale-[1.01] hover:shadow-lg focus:outline-none focus:ring-2' : ''}
							{isSinglesMatch ? 'hover:shadow-pink-500/10 focus:ring-pink-400/60' : (isClickable ? 'hover:shadow-blue-500/10 focus:ring-blue-400/60' : '')}
							{isDraft
								? 'bg-gradient-to-br from-purple-900/30 to-indigo-900/20 border-purple-500/50 hover:border-purple-400/70'
								: isSinglesMatch
									? 'bg-gradient-to-br from-pink-900/30 to-rose-900/20 border-pink-500/40 hover:border-pink-400/60'
									: msg.read
										? 'bg-white/5 border-white/5 hover:border-white/15'
										: 'bg-white/5 border-orange-500/20 hover:border-white/15'}"
					>
						<div
							class="w-2 h-2 rounded-full mt-1.5 flex-shrink-0
								{isDraft ? 'bg-purple-400 animate-pulse' : msg.read ? 'bg-white/10' : 'bg-orange-500'}"
						></div>
						<div class="min-w-0 flex-1">
							<div
								class="flex items-center justify-between gap-2 mb-0.5"
							>
								<span class="text-white text-xs font-black"
									>{msg.from}</span
								>
								<span
									class="text-gray-600 text-[10px] flex-shrink-0"
									>{msg.time}</span
								>
							</div>
							<!-- pre-line: ההודעות נכתבות בשורות (\n) - בלי זה הכל מתמזג לפסקה אחת.
							     plaintext: כיווניות לכל שורה בנפרד, כדי ששורת קואורדינטות/קישור
							     לא תתערבב עם העברית שלידה; text-right משאיר את כולן מיושרות לימין -->
							<p class="text-gray-300 text-xs leading-relaxed whitespace-pre-line [unicode-bidi:plaintext] text-right">{msg.text}</p>
							{#if isDraft}
								<div class="flex items-center gap-1.5 justify-between mt-2 flex-wrap">
									<a href="/about/advertise/builder" onclick={() => setAdIntent('edit')}
									   class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-black font-black text-xs transition-colors">
										{tFn("profile.finish_edit")}
									</a>
									<div class="flex items-center gap-1.5 flex-wrap">
										<button
											type="button"
											onclick={() => snoozeMsg(msg.id)}
											class="text-[11px] text-gray-400 hover:text-yellow-300 transition-colors px-2 py-1 rounded-lg hover:bg-yellow-500/10"
											title={tFn("profile.snooze_title")}
										>
											{tFn("profile.snooze")}
										</button>
										<button
											type="button"
											onclick={() => archiveMsg(msg.id)}
											class="text-[11px] text-gray-400 hover:text-blue-400 transition-colors px-2 py-1 rounded-lg hover:bg-blue-500/10"
											title={tFn("profile.archive_title")}
										>
											{tFn("profile.archive")}
										</button>
										<button
											type="button"
											onclick={() => deleteMsg(msg.id)}
											class="text-[11px] text-gray-400 hover:text-red-400 transition-colors px-2 py-1 rounded-lg hover:bg-red-500/10"
											title={tFn("profile.draft_remove_title")}
										>
											{tFn("profile.delete")}
										</button>
									</div>
								</div>
							{:else}
								<div
									class="flex items-center gap-1.5 justify-end mt-2 pt-2 border-t border-white/8 flex-wrap"
									onclick={(e) => e.stopPropagation()}
									onkeydown={(e) => e.stopPropagation()}
									role="presentation"
								>
									{#if msgLr}
										<!-- אשר/דחה בקשת מיקום - ישירות מהכרטיס, בלי לחפש בעמוד הניהול -->
										<button
											type="button"
											disabled={lrBusyId === msg.id}
											onclick={(e) => { e.stopPropagation(); decideLocationRequest(msgLr, "approve"); }}
											class="text-xs font-black bg-green-500/15 text-green-300 border border-green-500/40 hover:bg-green-500/25 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
											title={tFn("profile.lr_approve_title")}
										>
											{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn("profile.lr_approve")}
										</button>
										<!-- "דחה" פותח מיד את תיבת ההודעה עם הטיוטה (למטה) - לא שאלת כן/לא -->
										<button
											type="button"
											disabled={lrBusyId === msg.id}
											onclick={(e) => { e.stopPropagation(); if (lrRejectId === msg.id) closeLrReject(); else openLrReject(msgLr); }}
											class="text-xs font-black border px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait {lrRejectId === msg.id
												? 'bg-red-500/25 text-red-100 border-red-400/70'
												: 'bg-red-500/10 text-red-300 border-red-500/40 hover:bg-red-500/20'}"
											title={tFn("profile.lr_reject_title")}
										>
											{tFn("profile.lr_reject")}
										</button>
										<span class="flex-1"></span>
									{:else if msgAd}
										<!-- אשר/דחה בקשת פרסום - ישירות מההתראה, בלי לנווט למסך אישור הפרסומות -->
										{#if lrConfirmId === msg.id}
											<span class="text-xs font-bold text-red-200">{tFn("profile.ad_reject_confirm")}</span>
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); decideAdSubmission(msgAd, "reject"); }}
												class="text-xs font-black bg-red-500/20 text-red-200 border border-red-500/50 hover:bg-red-500/30 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
											>
												{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn("profile.lr_yes_reject")}
											</button>
											<button
												type="button"
												onclick={(e) => { e.stopPropagation(); lrConfirmId = ""; }}
												class="text-xs font-bold text-gray-300 border border-white/15 hover:bg-white/10 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
											>
												{tFn("profile.cancel")}
											</button>
										{:else}
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); decideAdSubmission(msgAd, "approve"); }}
												class="text-xs font-black bg-green-500/15 text-green-300 border border-green-500/40 hover:bg-green-500/25 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
												title={tFn("profile.ad_approve_title")}
											>
												{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn("profile.ad_approve")}
											</button>
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); lrConfirmId = msg.id; }}
												class="text-xs font-black bg-red-500/10 text-red-300 border border-red-500/40 hover:bg-red-500/20 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
												title={tFn("profile.ad_reject_title")}
											>
												{tFn("profile.ad_reject")}
											</button>
										{/if}
										<span class="flex-1"></span>
									{:else if msgCoord}
										<!-- אשר/דחה בקשת רכז - ישירות מההתראה, בלי לנווט לעמוד הניהול -->
										{#if lrConfirmId === msg.id}
											<span class="text-xs font-bold text-red-200">{tFn("profile.coord_reject_confirm")}</span>
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); decideCoordinatorRequest(msgCoord, "reject"); }}
												class="text-xs font-black bg-red-500/20 text-red-200 border border-red-500/50 hover:bg-red-500/30 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
											>
												{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn("profile.lr_yes_reject")}
											</button>
											<button
												type="button"
												onclick={(e) => { e.stopPropagation(); lrConfirmId = ""; }}
												class="text-xs font-bold text-gray-300 border border-white/15 hover:bg-white/10 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
											>
												{tFn("profile.cancel")}
											</button>
										{:else}
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); decideCoordinatorRequest(msgCoord, "approve"); }}
												class="text-xs font-black bg-green-500/15 text-green-300 border border-green-500/40 hover:bg-green-500/25 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
												title={tFn("profile.coord_approve_title")}
											>
												{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn("profile.coord_approve")}
											</button>
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); lrConfirmId = msg.id; }}
												class="text-xs font-black bg-red-500/10 text-red-300 border border-red-500/40 hover:bg-red-500/20 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
												title={tFn("profile.coord_reject_title")}
											>
												{tFn("profile.coord_reject")}
											</button>
										{/if}
										<span class="flex-1"></span>
									{:else if msgSingles}
										<!-- אשר/דחה בקשת גישה ללוח פנויים / בקשת שדכן - ישירות מההתראה, בלי לנווט לדף האישור -->
										{@const isAccessReq = msgSingles.singlesReq?.kind === 'singles_access'}
										{#if lrConfirmId === msg.id}
											<span class="text-xs font-bold text-red-200">{tFn(isAccessReq ? "profile.access_reject_confirm" : "profile.mm_reject_confirm")}</span>
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); decideSinglesRequest(msgSingles, "reject"); }}
												class="text-xs font-black bg-red-500/20 text-red-200 border border-red-500/50 hover:bg-red-500/30 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
											>
												{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn("profile.lr_yes_reject")}
											</button>
											<button
												type="button"
												onclick={(e) => { e.stopPropagation(); lrConfirmId = ""; }}
												class="text-xs font-bold text-gray-300 border border-white/15 hover:bg-white/10 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
											>
												{tFn("profile.cancel")}
											</button>
										{:else}
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); decideSinglesRequest(msgSingles, "approve"); }}
												class="text-xs font-black bg-green-500/15 text-green-300 border border-green-500/40 hover:bg-green-500/25 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
												title={tFn(isAccessReq ? "profile.access_approve_title" : "profile.mm_approve_title")}
											>
												{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn(isAccessReq ? "profile.access_approve" : "profile.mm_approve")}
											</button>
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); lrConfirmId = msg.id; }}
												class="text-xs font-black bg-red-500/10 text-red-300 border border-red-500/40 hover:bg-red-500/20 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
												title={tFn(isAccessReq ? "profile.access_reject_title" : "profile.mm_reject_title")}
											>
												{tFn("profile.coord_reject")}
											</button>
										{/if}
										<span class="flex-1"></span>
									{:else if msgWish}
										<!-- אשר/דחה משאלה לכותל - ישירות מההתראה (הטקסט המלא בגוף ההודעה), בלי לנווט לעמוד הניהול -->
										{#if lrConfirmId === msg.id}
											<span class="text-xs font-bold text-red-200">{tFn("profile.wish_reject_confirm")}</span>
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); decideWish(msgWish, "reject"); }}
												class="text-xs font-black bg-red-500/20 text-red-200 border border-red-500/50 hover:bg-red-500/30 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
											>
												{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn("profile.lr_yes_reject")}
											</button>
											<button
												type="button"
												onclick={(e) => { e.stopPropagation(); lrConfirmId = ""; }}
												class="text-xs font-bold text-gray-300 border border-white/15 hover:bg-white/10 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
											>
												{tFn("profile.cancel")}
											</button>
										{:else}
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); decideWish(msgWish, "approve"); }}
												class="text-xs font-black bg-green-500/15 text-green-300 border border-green-500/40 hover:bg-green-500/25 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
												title={tFn("profile.wish_approve_title")}
											>
												{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn("profile.wish_approve")}
											</button>
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); lrConfirmId = msg.id; }}
												class="text-xs font-black bg-red-500/10 text-red-300 border border-red-500/40 hover:bg-red-500/20 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
												title={tFn("profile.wish_reject_title")}
											>
												{tFn("profile.coord_reject")}
											</button>
										{/if}
										<span class="flex-1"></span>
									{:else if isSinglesReview && (msgCard || msgLink)}
										<!-- כרטיס פנויים ממתין לבדיקת צניעות: אשר/דחה ישירות מההתראה (קיצור דרך),
										     ולצדם "לבדיקת הכרטיס" שפותח את דף האישור למי שרוצה לראות את התמונות קודם -->
										{#if msgCard && lrConfirmId === msg.id}
											<span class="text-xs font-bold text-red-200">{tFn("profile.singles_card_reject_confirm")}</span>
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={(e) => { e.stopPropagation(); decideSinglesCard(msgCard, "reject"); }}
												class="text-xs font-black bg-red-500/20 text-red-200 border border-red-500/50 hover:bg-red-500/30 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
											>
												{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn("profile.lr_yes_reject")}
											</button>
											<button
												type="button"
												onclick={(e) => { e.stopPropagation(); lrConfirmId = ""; }}
												class="text-xs font-bold text-gray-300 border border-white/15 hover:bg-white/10 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
											>
												{tFn("profile.cancel")}
											</button>
										{:else}
											{#if msgCard}
												<button
													type="button"
													disabled={lrBusyId === msg.id}
													onclick={(e) => { e.stopPropagation(); decideSinglesCard(msgCard, "approve"); }}
													class="text-xs font-black bg-green-500/15 text-green-300 border border-green-500/40 hover:bg-green-500/25 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
													title={tFn("profile.singles_card_approve_title")}
												>
													{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn("profile.singles_card_approve")}
												</button>
												<button
													type="button"
													disabled={lrBusyId === msg.id}
													onclick={(e) => { e.stopPropagation(); lrConfirmId = msg.id; }}
													class="text-xs font-black bg-red-500/10 text-red-300 border border-red-500/40 hover:bg-red-500/20 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
													title={tFn("profile.singles_card_reject_title")}
												>
													{tFn("profile.coord_reject")}
												</button>
											{/if}
											{#if msgLink}
												<button
													type="button"
													onclick={(e) => { e.stopPropagation(); openMsgLink(msgLink); }}
													class="text-xs font-black bg-pink-500/15 text-pink-200 border border-pink-500/40 hover:bg-pink-500/25 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
													title={tFn("profile.singles_review_open_title")}
												>
													{tFn("profile.singles_review_open")}
												</button>
											{/if}
										{/if}
										<span class="flex-1"></span>
									{/if}
									{#if (msg as ReplyMsg).replyTo}
										<button
											type="button"
											onclick={(e) => { e.stopPropagation(); toggleReply(msg as ReplyMsg); }}
											class="text-[11px] font-bold transition-colors px-2 py-1 rounded-lg {replyOpenId === msg.id
												? 'text-purple-200 bg-purple-500/20'
												: 'text-purple-300 hover:text-purple-200 hover:bg-purple-500/10'}"
											title={tFn("profile.reply_title")}
										>
											{tFn("profile.reply")}
										</button>
									{/if}
									<button
										type="button"
										onclick={(e) => { e.stopPropagation(); markRead(msg.id); }}
										class="text-[11px] text-gray-400 hover:text-green-400 transition-colors px-2 py-1 rounded-lg hover:bg-green-500/10"
										title={tFn("profile.mark_read_title")}
									>
										{tFn("profile.mark_read")}
									</button>
									<button
										type="button"
										onclick={(e) => { e.stopPropagation(); snoozeMsg(msg.id); }}
										class="text-[11px] text-gray-400 hover:text-yellow-300 transition-colors px-2 py-1 rounded-lg hover:bg-yellow-500/10"
										title={tFn("profile.snooze_title")}
									>
										{tFn("profile.snooze")}
									</button>
									<button
										type="button"
										onclick={(e) => { e.stopPropagation(); archiveMsg(msg.id); }}
										class="text-[11px] text-gray-400 hover:text-blue-400 transition-colors px-2 py-1 rounded-lg hover:bg-blue-500/10"
										title={tFn("profile.archive_title")}
									>
										{tFn("profile.archive")}
									</button>
									<button
										type="button"
										onclick={(e) => { e.stopPropagation(); dismissMsg(msg.id); }}
										class="text-[11px] text-gray-400 hover:text-red-400 transition-colors px-2 py-1 rounded-lg hover:bg-red-500/10"
										title={tFn("profile.delete_forever_title")}
									>
										{tFn("profile.delete")}
									</button>
								</div>

								<!-- תיבת הדחייה - הטיוטה שתישלח למבקש, לעריכה, או דחייה בלי הודעה -->
								{#if msgLr && lrRejectId === msg.id}
									<div
										class="mt-2 rounded-xl border border-red-500/30 bg-red-500/5 p-2.5"
										onclick={(e) => e.stopPropagation()}
										onkeydown={(e) => e.stopPropagation()}
										role="presentation"
									>
										<p class="text-[11px] text-red-200/80 mb-1.5">{tFn("profile.lr_reject_compose_hint")}</p>
										<!-- svelte-ignore a11y_autofocus -->
										<textarea
											bind:value={lrRejectText}
											autofocus
											rows="3"
											maxlength="4000"
											disabled={lrBusyId === msg.id}
											class="w-full resize-y rounded-lg bg-[#0b1220] border border-white/10 focus:border-red-400/60 focus:outline-none text-white text-xs leading-relaxed px-3 py-2 disabled:opacity-50"
										></textarea>
										<div class="flex items-center gap-1.5 flex-wrap mt-2">
											<button
												type="button"
												disabled={lrBusyId === msg.id || !lrRejectText.trim()}
												onclick={() => decideLocationRequest(msgLr, "reject", { message: lrRejectText })}
												class="text-[11px] font-black bg-red-500/20 text-red-200 border border-red-500/50 hover:bg-red-500/30 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
											>
												{lrBusyId === msg.id ? tFn("profile.lr_processing") : tFn("profile.lr_reject_send")}
											</button>
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={() => decideLocationRequest(msgLr, "reject", { noMessage: true })}
												class="text-[11px] font-bold text-red-300/90 border border-red-500/30 hover:bg-red-500/10 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
												title={tFn("profile.lr_reject_silent_title")}
											>
												{tFn("profile.lr_reject_silent")}
											</button>
											<button
												type="button"
												disabled={lrBusyId === msg.id}
												onclick={closeLrReject}
												class="text-[11px] font-bold text-gray-300 border border-white/15 hover:bg-white/10 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
											>
												{tFn("profile.cancel")}
											</button>
										</div>
									</div>
								{/if}

								<!-- תיבת התשובה - נפתחת בתוך הכרטיס, בלי לעזוב את האזור האישי -->
								{#if replyOpenId === msg.id}
									<div
										class="mt-2 rounded-xl border border-purple-500/30 bg-purple-500/5 p-2.5"
										onclick={(e) => e.stopPropagation()}
										onkeydown={(e) => e.stopPropagation()}
										role="presentation"
									>
										<!-- svelte-ignore a11y_autofocus -->
										<textarea
											bind:value={replyText}
											autofocus
											rows="2"
											maxlength="4000"
											disabled={replyBusy}
											placeholder={tFn("profile.reply_placeholder", {
												name: (msg as ReplyMsg).replyName || tFn("profile.reply_recipient_fallback"),
											})}
											class="w-full resize-y rounded-lg bg-[#0b1220] border border-white/10 focus:border-purple-400/60 focus:outline-none text-white text-xs leading-relaxed px-3 py-2 placeholder:text-gray-500 disabled:opacity-50"
										></textarea>
										<div class="flex items-center gap-1.5 flex-wrap mt-2">
											<button
												type="button"
												disabled={replyBusy || !replyText.trim()}
												onclick={() => sendReply(msg as ReplyMsg)}
												class="text-[11px] font-black bg-purple-500/20 text-purple-200 border border-purple-500/50 hover:bg-purple-500/30 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
											>
												{replyBusy ? tFn("profile.reply_sending") : tFn("profile.reply_send")}
											</button>
											<button
												type="button"
												disabled={replyBusy}
												onclick={() => { replyOpenId = ""; replyText = ""; }}
												class="text-[11px] font-bold text-gray-300 border border-white/15 hover:bg-white/10 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
											>
												{tFn("profile.cancel")}
											</button>
											{#if (msg as ReplyMsg).replyPhone}
												<a
													href={replyWaHref((msg as ReplyMsg).replyPhone ?? "")}
													target="_blank"
													rel="noopener noreferrer"
													class="text-[11px] font-bold bg-emerald-500/10 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/20 px-3 py-1.5 rounded-lg transition-colors ms-auto"
													title={tFn("profile.reply_wa_title")}
												>
													{tFn("profile.reply_wa")}
												</a>
											{/if}
										</div>
										<p class="text-[10px] text-gray-500 mt-1.5">{tFn("profile.reply_hint")}</p>
									</div>
								{/if}
							{/if}
						</div>
					</div>
				{/each}

				<!-- מצב ריק: אין הודעות פעילות → 0 שלא נקראו + קישור להיסטוריה -->
				{#if channelMessages.length === 0}
					<div class="flex flex-col items-center text-center py-6 gap-3">
						<div class="text-4xl">📭</div>
						<p class="font-bold text-gray-300">{tFn("profile.unread_count", { n: 0 })}</p>
						<a
							href="/messages"
							class="inline-flex items-center gap-1.5 text-sm font-bold text-blue-300 hover:text-blue-200 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/30 px-4 py-2 rounded-xl transition-colors"
						>
							{tFn("profile.history_link")}
						</a>
					</div>
				{/if}

				<!-- כפתור הצגת הארכיון -->
				{#if archivedList.length > 0}
					<button
						type="button"
						onclick={() => (showArchive = !showArchive)}
						class="self-start text-xs font-bold text-blue-300 hover:text-blue-200 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/30 px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 mt-1"
					>
						{tFn("profile.archive_list")}
						<span class="bg-blue-500/30 text-white rounded-full px-2 py-0.5 text-[10px]">{archivedList.length}</span>
						<svg class="w-3 h-3 transition-transform {showArchive ? 'rotate-180' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
					</button>

					{#if showArchive}
						<div class="flex flex-col gap-2 mt-1">
							<p class="text-[11px] text-gray-500 px-1">{tFn("profile.archive_hint")}</p>
							{#each archivedList as msg}
								<div class="flex items-start gap-3 rounded-2xl border border-white/5 bg-white/[0.02] px-4 py-3">
									<div class="w-2 h-2 rounded-full mt-1.5 flex-shrink-0 bg-blue-400/60"></div>
									<div class="min-w-0 flex-1">
										<div class="flex items-center justify-between gap-2 mb-0.5">
											<span class="text-gray-300 text-xs font-black">{msg.from}</span>
											<span class="text-gray-600 text-[10px] flex-shrink-0">{msg.time}</span>
										</div>
										<p class="text-gray-400 text-xs leading-relaxed">{msg.text}</p>
										<div class="flex items-center gap-1.5 justify-end mt-2 pt-2 border-t border-white/8 flex-wrap">
											<button
												type="button"
												onclick={() => unarchiveMsg(msg.id)}
												class="text-[11px] text-gray-400 hover:text-green-400 transition-colors px-2 py-1 rounded-lg hover:bg-green-500/10"
												title={tFn("profile.restore_title")}
											>
												{tFn("profile.restore")}
											</button>
											<button
												type="button"
												onclick={() => { unarchiveMsg(msg.id); dismissMsg(msg.id); }}
												class="text-[11px] text-gray-400 hover:text-red-400 transition-colors px-2 py-1 rounded-lg hover:bg-red-500/10"
												title={tFn("profile.delete_forever_title")}
											>
												{tFn("profile.delete")}
											</button>
										</div>
									</div>
								</div>
							{/each}
						</div>
					{/if}
				{/if}

				<!-- היסטוריית הודעות שטופלו (התראות פנויים אחרי שכל הממתינים אושרו/נדחו) -->
				{#if handledList.length > 0}
					<button
						type="button"
						onclick={() => (showHandled = !showHandled)}
						class="self-start text-xs font-bold text-green-300 hover:text-green-200 bg-green-500/10 hover:bg-green-500/20 border border-green-500/30 px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 mt-1"
					>
						{tFn("profile.handled_list")}
						<span class="bg-green-500/30 text-white rounded-full px-2 py-0.5 text-[10px]">{handledList.length}</span>
						<svg class="w-3 h-3 transition-transform {showHandled ? 'rotate-180' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
					</button>

					{#if showHandled}
						<div class="flex flex-col gap-2 mt-1">
							<p class="text-[11px] text-gray-500 px-1">{tFn("profile.handled_hint")}</p>
							{#each handledList as msg}
								{@const handledLink = (msg as { link?: string }).link}
								{@const handledUndo = (msg as LrMsg).lrUndo}
								<!-- לחיצה על הכרטיס פותחת את עמוד המשתמש המבקש בניהול - מי שלח ומה ביקש -->
								<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
								<!-- כמו למעלה: role/tabindex/onkeydown תמיד יחד -->
								<div
									role={handledLink ? "link" : undefined}
									tabindex={handledLink ? 0 : undefined}
									aria-label={handledLink ? tFn("profile.open_admin_msg") : undefined}
									onclick={handledLink ? () => openMsgLink(handledLink) : undefined}
									onkeydown={handledLink ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openMsgLink(handledLink); } } : undefined}
									class="flex items-start gap-3 rounded-2xl border border-green-500/20 bg-green-500/[0.04] px-4 py-3 transition-all
										{handledLink ? 'cursor-pointer hover:border-green-400/40 hover:shadow-lg hover:shadow-green-500/10 focus:outline-none focus:ring-2 focus:ring-green-400/60' : ''}"
								>
									<div class="w-5 h-5 rounded-full mt-0.5 flex-shrink-0 bg-green-500/20 border border-green-500/40 flex items-center justify-center">
										<span class="text-green-400 text-xs font-black leading-none">✓</span>
									</div>
									<div class="min-w-0 flex-1">
										<div class="flex items-center justify-between gap-2 mb-0.5">
											<span class="text-gray-300 text-xs font-black">{msg.from}</span>
											<span class="text-gray-600 text-[10px] flex-shrink-0">{msg.time}</span>
										</div>
										<p class="text-gray-400 text-xs leading-relaxed">{msg.text}</p>
										<div
											class="flex items-center gap-1.5 justify-between mt-2 pt-2 border-t border-white/8 flex-wrap"
											onclick={(e) => e.stopPropagation()}
											onkeydown={(e) => e.stopPropagation()}
											role="presentation"
										>
											<span class="inline-flex items-center gap-1 text-[10px] font-bold text-green-300 bg-green-500/15 border border-green-500/30 px-2 py-0.5 rounded-full">
												{tFn("profile.handled_badge")}
											</span>
											<div class="flex items-center gap-1.5 flex-wrap">
												{#if handledUndo}
													<!-- ביטול ההחלטה - "לחצתי אישור בטעות": הבקשה חוזרת לממתינות -->
													<button
														type="button"
														disabled={lrBusyId === msg.id}
														onclick={() => undoLocationRequest(msg as LrMsg)}
														class="text-xs font-black bg-amber-500/15 text-amber-300 border border-amber-500/40 hover:bg-amber-500/25 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
														title={tFn("profile.lr_undo_title")}
													>
														{lrBusyId === msg.id
															? tFn("profile.lr_processing")
															: tFn(handledUndo.decision === "approve" ? "profile.lr_undo_approve" : "profile.lr_undo_reject")}
													</button>
												{/if}
												<button
													type="button"
													onclick={() => dismissMsg(msg.id)}
													class="text-[11px] text-gray-400 hover:text-red-400 transition-colors px-2 py-1 rounded-lg hover:bg-red-500/10"
													title={tFn("profile.delete_forever_title")}
												>
													{tFn("profile.delete")}
												</button>
											</div>
										</div>
									</div>
								</div>
							{/each}
						</div>
					{/if}
				{/if}

				<!-- קריאות שכונה שפרסמתי -->
				{#if communityReqs.length > 0}
					<div class="mt-2 mb-1">
						<p class="text-xs font-black text-orange-400 mb-2 px-1">{tFn("profile.community_requests")}</p>
						<div class="flex flex-col gap-2">
							{#each communityReqs as req (req.id)}
								{@const actor = alertActor(req.extra_fields)}
								<div class="flex items-start gap-3 bg-orange-500/5 rounded-2xl border border-orange-500/20 px-4 py-3">
									<span class="text-xl flex-shrink-0">{req.icon ?? '🆘'}</span>
									<div class="min-w-0 flex-1">
										<div class="flex items-center justify-between gap-2 mb-0.5">
											<span class="text-white text-xs font-black">{req.label}</span>
											<span class="text-gray-600 text-[10px] flex-shrink-0">{new Date(req.created_at).toLocaleDateString('he-IL')}</span>
										</div>
										{#if req.description}
											<!-- לחיצה פותחת את כל הטקסט עם שבירות השורה (מזהה, גולש, כתובת, שגיאה, סיווג) -->
											<button
												type="button"
												onclick={() => (expandedReqId = expandedReqId === String(req.id) ? null : String(req.id))}
												class="block w-full text-start text-gray-400 text-xs cursor-pointer hover:text-gray-300 transition-colors
													{expandedReqId === String(req.id) ? 'whitespace-pre-line break-words' : 'line-clamp-2'}"
												aria-expanded={expandedReqId === String(req.id)}
											>{req.description}</button>
										{/if}
										<div class="flex items-center gap-2 flex-wrap mt-1">
											<span class="inline-block text-[10px] px-2 py-0.5 rounded-full font-bold
												{req.status === 'active' ? 'bg-green-500/20 text-green-400 border border-green-500/30' : 'bg-gray-500/20 text-gray-400 border border-gray-500/30'}">
												{req.status === 'active' ? tFn('profile.active') : req.status}
											</span>
											<!-- כרטיס תקלה עם זהות גולש: פותח צ'אט/מייל עם טיוטה מוכנה לעריכה -->
											{#if actor}
												<a
													href={apologyHref(actor)}
													class="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full
													       bg-purple-500/15 text-purple-200 border border-purple-500/40 hover:bg-purple-500/30 transition-colors"
													title={actor.actor_id
														? `פתח צ'אט פנימי עם ${actor.actor_name || actor.actor_email || 'הגולש'} עם טיוטת התנצלות מוכנה`
														: `שלח מייל ל-${actor.actor_email} עם טיוטת התנצלות מוכנה`}
												>
													✍️ כתוב {actor.actor_id ? 'לגולש' : 'מייל'}
												</a>
											{/if}
											<!-- מענה אוטומטי: שולח מיד לצ'אט הפנימי הודעה מוכנה "התקלה טופלה, האם הגעת למבוקשך?"
											     (רק כשהגולש היה מחובר - יש למי לשלוח). אחרי שליחה מוצג "נשלח מענה" במקום הכפתור. -->
											{#if actor?.actor_id}
												{@const repliedAt = autoRepliedAt(req.extra_fields)}
												{#if repliedAt}
													<span
														class="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full
														       bg-sky-500/10 text-sky-300/80 border border-sky-500/30"
														title={`מענה אוטומטי נשלח לגולש ב-${new Date(repliedAt).toLocaleString('he-IL')}`}
													>
														🤖 נשלח מענה
													</span>
												{:else}
													<button
														type="button"
														disabled={autoReplyBusyId === req.id}
														onclick={() => errorAutoReply(req, actor.actor_name)}
														class="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full
														       bg-sky-500/15 text-sky-200 border border-sky-500/40 hover:bg-sky-500/30
														       transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
														title={`שלח עכשיו ל${actor.actor_name || 'גולש'} הודעה מוכנה: התקלה טופלה - האם הגעת למבוקשך?`}
													>
														{autoReplyBusyId === req.id ? tFn("profile.lr_processing") : "🤖 מענה אוטומטי"}
													</button>
												{/if}
											{/if}
											<!-- התראת מערכת (תקלה/פנייה): סימון כנקראה מוריד את הכרטיס
											     מהרשימה לתמיד, גם ברענון ובכל מכשיר. קריאות קהילתיות
											     אמיתיות (קריאת עזרה, אבידה) נשארות כמות שהן. -->
											{#if req.category === 'admin_alert' || req.category === 'user_feedback'}
												<button
													type="button"
													disabled={alertBusyId === req.id}
													onclick={() => dismissCommunityAlert(req.id)}
													class="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full
													       bg-green-500/15 text-green-300 border border-green-500/40 hover:bg-green-500/30
													       transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-wait"
													title={tFn("profile.alert_dismiss_title")}
												>
													{alertBusyId === req.id ? tFn("profile.lr_processing") : tFn("profile.alert_dismiss")}
												</button>
											{/if}
										</div>
									</div>
								</div>
							{/each}
						</div>
					</div>
				{/if}

				<!-- קבוצות וואטסאפ של השכונה (מידע קהילתי - תמיד מוצג כשיש התאמה) -->
				{#if whatsappMatches.length > 0}
					<div class="mt-2 flex flex-col gap-2">
						<p class="text-xs text-gray-400 uppercase tracking-widest font-bold">
							{tFn("profile.whatsapp_title")}
						</p>
						{#each whatsappMatches as g}
							<a
								href={g.url}
								target="_blank"
								rel="noopener noreferrer"
								class="block rounded-xl border border-green-500/30 bg-green-500/10 hover:bg-green-500/20 transition-colors px-3 py-2"
							>
								<p class="text-white font-bold text-sm">💬 {g.label}</p>
								<p class="text-green-300/80 text-xs mt-0.5">{tFn("profile.whatsapp_join")}</p>
							</a>
						{/each}
					</div>
				{/if}

				<!-- המלצה מתחלפת אחת ליומיים (עד שמיצינו את כל הרשימה) -->
				{#if todaysRec}
					<div class="mt-2 flex flex-col gap-3">
						<p class="text-xs text-gray-400 uppercase tracking-widest font-bold">
							{tFn("profile.rec_title")}
						</p>
						<div class="rounded-2xl border px-4 pt-4 pb-3 {recColorClasses(todaysRec.color)}">
							<div class="flex items-center gap-3 mb-3">
								<span class="text-3xl flex-shrink-0">{todaysRec.emoji}</span>
								<div class="flex-1 text-right">
									<p class="text-white font-bold text-sm">{todaysRec.title}</p>
									<p class="text-xs mt-0.5 {recSubColorClass(todaysRec.color)}">
										{todaysRec.sub} ←
									</p>
								</div>
							</div>
							<div class="flex items-center gap-2 justify-end border-t border-white/8 pt-2.5">
								<button
									type="button"
									onclick={() => dismissRec(todaysRec!.id)}
									class="text-[11px] text-gray-500 hover:text-red-400 transition-colors px-2 py-1 rounded-lg hover:bg-red-500/10"
								>
									{tFn("profile.delete")}
								</button>
								<button
									type="button"
									onclick={() => snoozeRec(todaysRec!.id)}
									class="text-[11px] text-gray-500 hover:text-yellow-300 transition-colors px-2 py-1 rounded-lg hover:bg-yellow-500/10"
								>
									{tFn("profile.rec_snooze")}
								</button>
								<a
									href={todaysRec.href}
									target={todaysRec.external ? "_blank" : "_self"}
									rel={todaysRec.external ? "noopener noreferrer" : ""}
									class="text-[11px] font-bold text-white px-3 py-1 rounded-lg transition-colors {recButtonClasses(todaysRec.color)}"
								>
									{tFn("profile.rec_go")}
								</a>
							</div>
						</div>
					</div>
				{/if}
			</div>
		{/if}
	</div>

	<!-- ===== קומה 3: המידע שלי ===== -->
	<div
		id="sec-items"
		class="relative bg-[#0f172a] rounded-3xl border border-white/10 p-4 md:p-6 shadow-xl overflow-hidden
	            before:absolute before:inset-x-0 before:top-0 before:h-24 before:rounded-t-3xl
	            before:bg-gradient-to-b before:from-white/8 before:to-transparent
	            before:transition-all before:duration-300 before:pointer-events-none
	            hover:before:from-white/18 {mobileTab !== 'items'
			? 'hidden md:block'
			: ''}"
	>
		<div
			class="relative flex items-center justify-between cursor-pointer select-none -mx-4 px-4 -mt-4 pt-3 md:-mx-6 md:px-6 md:-mt-6 md:pt-4 min-h-14 {showMyInfo
				? 'pb-4 mb-4'
				: 'pb-4'}"
			onclick={() => {
				showMyInfo = !showMyInfo;
			}}
			onmouseenter={() => {
				secTipShow = true;
				secTipIsOpen = showMyInfo;
			}}
			onmouseleave={() => (secTipShow = false)}
			onmousemove={(e) => handleSecMouseMove(e, showMyInfo)}
			role="button"
			tabindex={0}
			onkeydown={(e) => {
				if (e.key === "Enter" || e.key === " ")
					showMyInfo = !showMyInfo;
			}}
		>
			<h2 class="text-xl font-black text-white flex items-center gap-2">
				{tFn("profile.my_assets")}
			</h2>
			<svg
				class="w-4 h-4 text-yellow-400 transition-transform duration-300 flex-shrink-0 {showMyInfo
					? 'rotate-180'
					: ''}"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2.5"
				stroke-linecap="round"
				stroke-linejoin="round"
				><polyline points="6 9 12 15 18 9" /></svg
			>
		</div>

		{#if showMyInfo}
			<div class="flex flex-col gap-4">
				<!-- ===== הסטטוס שלי בלוח פנויים (רק למי שיש כרטיס פנוי/פנויה) ===== -->
				{#if hasSinglesCard}
					{@render singlesStatusCard('assets')}
				{/if}
				<!-- ===== כרטיס הפנויים שלי - למעלה, בשמו ובתמונתו (ה-label שלו הוא רק העיר);
				     "האהבתי" לצידו בדסקטופ ומתחתיו בנייד ===== -->
				{#if mySinglesCards.length > 0}
					<div class="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
						<div class="flex flex-col gap-4 min-w-0">
							{#each mySinglesCards as item (item.id)}
								{@render itemCard(item)}
							{/each}
						</div>
						{@render likedSection()}
					</div>
				{/if}
				<!-- ===== ערבי מפגש / סעודות קהילתיות ===== -->
				<a href="/gatherings" class="inline-flex self-start max-w-[18rem] items-center gap-3 rounded-2xl bg-gradient-to-r from-amber-500/15 to-rose-500/10 border border-amber-500/30 hover:border-amber-500/60 px-4 py-3.5 transition-all group">
					<span class="text-3xl flex-shrink-0">🍽️</span>
					<div class="flex-1 min-w-0">
						<p class="text-white font-bold text-sm">{tFn("profile.gatherings_title")}</p>
						<p class="text-amber-200/80 text-xs mt-0.5">{tFn("profile.gatherings_sub")}</p>
					</div>
					<span class="text-amber-300 text-lg flex-shrink-0 transition-transform group-hover:translate-x-[-3px]" aria-hidden="true">←</span>
				</a>

				<!-- ===== סאב-מקטע: פרסומיי ===== -->
				<div class="bg-[#0a1224]/60 rounded-2xl border border-white/10 p-3 md:p-4">
					<div class="flex items-center justify-between gap-2 mb-3 flex-wrap">
						<h3 class="text-white font-bold text-sm flex items-center gap-2">
							<span class="text-purple-400 text-lg">📋</span>
							{tFn("profile.my_pubs")}
							{#if data.items.length > 0}
								<span class="text-xs bg-purple-500/20 text-purple-300 border border-purple-500/30 px-2.5 py-0.5 rounded-full font-bold">{data.items.length}</span>
							{/if}
						</h3>
						{#if isSuperAdmin}
							<a
								href="/about/advertise/builder"
								class="text-xs font-bold text-purple-300 hover:text-purple-200 transition-colors cursor-pointer px-3 py-1.5 rounded-lg hover:bg-purple-500/10 border border-purple-500/30 hover:border-purple-400/50 flex items-center gap-1.5"
								title={tFn("profile.ad_builder_title")}
							>
								{tFn("profile.ad_builder")}
							</a>
						{/if}
					</div>

					{#if adDraft}
						<div class="mb-3 rounded-2xl border-2 border-purple-500/40 bg-gradient-to-br from-purple-900/30 to-indigo-900/20 p-3 md:p-4">
							<div class="flex items-start gap-3">
								{#if adDraft.mainImage}
									<img src={adDraft.mainImage} alt={tFn("profile.ad_draft_alt")} class="w-14 h-14 md:w-16 md:h-16 rounded-xl object-cover flex-shrink-0 border border-white/10" />
								{:else}
									<div class="w-14 h-14 md:w-16 md:h-16 rounded-xl bg-purple-500/20 border border-purple-500/40 flex items-center justify-center flex-shrink-0 text-2xl">🎨</div>
								{/if}
								<div class="flex-1 min-w-0">
									<!-- שלושה מצבים אמיתיים: מפורסמת באתר / ממתינה לאישור / טיוטה.
									     "טיוטה" נכון רק לפני השליחה הראשונה. -->
									<div class="flex items-center gap-2 mb-1 flex-wrap">
										{#if adIsLive}
											<span class="text-green-300 font-black text-sm md:text-base">{tFn("profile.ad_live")}</span>
											<span class="text-[10px] px-2 py-0.5 rounded-full bg-green-500/20 text-green-300 border border-green-500/40 font-bold">{tFn("profile.ad_live_badge")}</span>
										{:else if adIsPending}
											<span class="text-purple-300 font-black text-sm md:text-base">{tFn("profile.ad_editing")}</span>
											<!-- כבר אצל המנהל: אחוז ההשלמה כאן מטעה, כי הוא סופר גם שדות רשות -->
											<span class="text-[10px] px-2 py-0.5 rounded-full bg-green-500/20 text-green-300 border border-green-500/40 font-bold">{tFn("profile.ad_draft_sent")}</span>
										{:else}
											<span class="text-purple-300 font-black text-sm md:text-base">{tFn("profile.ad_editing")}</span>
											<span class="text-[10px] px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-300 border border-purple-500/40 font-bold">{tFn("profile.pct_completed", { n: adDraftProgress })}</span>
										{/if}
									</div>
									<p class="text-white font-bold text-xs md:text-sm leading-tight mb-2 truncate">
										{adDraft.title || tFn("profile.untitled")}{adDraft.subtitle ? " - " + adDraft.subtitle : ""}
									</p>
									<div class="flex items-center gap-2 flex-wrap">
										<!-- הגעה מכאן = עריכה של הפרסומת הקיימת, ולכן השליחה
										     תחליף אותה ולא תוסיף שנייה לצידה -->
										<a href="/about/advertise/builder" onclick={() => setAdIntent('edit')}
										   class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-black font-black text-xs transition-colors">
											{adIsLive ? tFn("profile.ad_edit_live") : tFn("profile.continue_edit")}
										</a>
										<!-- הכפתור מוחק את העותק המקומי בלבד. כשהפרסומת כבר על האתר
										     "מחק טיוטה" נשמע כאילו הוא מוריד אותה משם - ולכן ניסוח אחר. -->
										<button type="button" onclick={dismissAdDraft}
										   class="text-[11px] text-gray-400 hover:text-red-400 underline underline-offset-2 font-bold">
											{adIsLive ? tFn("profile.ad_clear_local") : tFn("profile.delete_draft")}
										</button>
									</div>
								</div>
							</div>
						</div>
					{/if}

					<!-- ===== הפרסומות שלי: שורה לכל פרסומת, עריכה ממוקדת לכל אחת =====
					     "ערוך" כאן פותח את הבילדר עם התוכן של אותה פרסומת בדיוק,
					     והשליחה תעדכן רק אותה - שאר הפרסומות לא מושפעות. -->
					{#if (data.myAds ?? []).length > 0}
						<div class="mb-3 rounded-2xl border border-white/10 bg-black/20 p-3">
							<p class="text-white font-bold text-xs mb-2 flex items-center gap-1.5">
								<span class="text-amber-400">📢</span>
								{tFn("profile.my_ads_list")}
								<span class="text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded-full font-bold">{(data.myAds ?? []).length}</span>
								{#if isUserAdmin}
									<!-- לאדמין: קיצור למסך הניהול המלא (שינוי מסלול, מקום בטור, קציבה) -->
									<a href="/admin/ads-review" class="ms-auto text-[10px] font-bold text-purple-300 hover:text-purple-200 no-underline whitespace-nowrap" title="ניהול כל הפרסומות">🛠 לניהול הפרסומות</a>
								{/if}
							</p>
							{#if myAdsMsg}
								<p class="mb-2 text-[11px] font-bold m-0 {myAdsOk ? 'text-green-300' : 'text-red-300'}">{myAdsMsg}</p>
							{/if}
							<div class="space-y-1.5">
								{#each data.myAds ?? [] as myAdRow (myAdRow.id)}
									{@const st = myAdRow.status === 'approved' ? (myAdRow.paused ? 'paused' : myAdRow.live ? 'live' : 'expired') : myAdRow.status}
									<div class="ad-row flex items-center gap-2 rounded-xl bg-white/5 border border-white/10 px-2.5 py-2">
										<!-- תמונת הכרטיס לכל פרסומת (ולא רק לטיוטה שלמעלה); בממתינה/נדחית אין נתיב תמונה - מציין מקום -->
										{#if myAdRow.thumb}
											<img src={myAdRow.thumb} alt="" loading="lazy" class="w-11 h-11 rounded-lg object-cover flex-shrink-0 border border-white/10 bg-[#0a0f1a]" />
										{:else}
											<div class="w-11 h-11 rounded-lg flex-shrink-0 border border-white/10 bg-white/5 flex items-center justify-center text-lg" aria-hidden="true">🖼</div>
										{/if}
										<span class="text-[10px] px-2 py-0.5 rounded-full font-bold flex-shrink-0
											{st === 'live' ? 'bg-green-500/20 text-green-300 border border-green-500/40'
											: st === 'paused' ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
											: st === 'expired' ? 'bg-gray-500/20 text-gray-300 border border-gray-500/40'
											: st === 'pending' ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40'
											: 'bg-red-500/20 text-red-300 border border-red-500/40'}">
											{st === 'live' ? tFn("profile.my_ad_status_live")
											: st === 'paused' ? tFn("profile.my_ad_status_paused")
											: st === 'expired' ? tFn("profile.my_ad_status_expired")
											: st === 'pending' ? tFn("profile.my_ad_status_pending")
											: tFn("profile.my_ad_status_rejected")}
										</span>
										<div class="flex-1 min-w-0">
											<p class="text-white text-xs font-bold truncate m-0">{myAdRow.title || tFn("profile.untitled")}</p>
											<p class="text-gray-400 text-[10px] m-0 truncate">
												{#if myAdRow.slot}{tFn("profile.my_ad_slot", { n: myAdRow.slot })}{/if}
												{#if myAdRow.slot && myAdRow.expiresAt}<span aria-hidden="true"> · </span>{/if}
												{#if myAdRow.expiresAt}{tFn("profile.my_ad_until", { date: new Date(myAdRow.expiresAt).toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit", year: "numeric" }) })}{/if}
											</p>
										</div>
										<span class="ad-actions">
											<!-- קיצורי הניהול לאדמין - הפעולות השכיחות ישר מכאן, בלי לעבור
											     למסך הניהול. המסלול = מה שנבחר בשליחה; שינוי מסלול, מקום
											     בטור וקציבה - במסך הניהול. -->
											{#if isUserAdmin}
												{@const busy = myAdsBusyId === myAdRow.id}
												{#if st === 'pending'}
													<form method="POST" action="?/approveMyAd" use:enhance={myAdsAction(myAdRow)}>
														<input type="hidden" name="id" value={myAdRow.id} />
														<button type="submit" class="ad-btn ok" disabled={busy} title="אישור ופרסום במסלול שנבחר בשליחה">✅ אשר</button>
													</form>
												{:else if st === 'expired'}
													<!-- פג התוקף: אישור מחדש = תקופה חדשה מהיום, באותו מקום בטור -->
													<form method="POST" action="?/approveMyAd" use:enhance={myAdsAction(myAdRow)}>
														<input type="hidden" name="id" value={myAdRow.id} />
														<button type="submit" class="ad-btn ok" disabled={busy} title="תקופה חדשה מהיום, באותו מקום בטור">🔄 חדש</button>
													</form>
												{:else if st === 'paused'}
													<form method="POST" action="?/resumeMyAd" use:enhance={myAdsAction(myAdRow)}>
														<input type="hidden" name="id" value={myAdRow.id} />
														<button type="submit" class="ad-btn ok" disabled={busy} title="הימים השמורים נספרים מהיום">▶ המשך</button>
													</form>
												{:else if st === 'live'}
													<form method="POST" action="?/pauseMyAd"
													      use:enhance={myAdsAction(myAdRow, { confirm: 'להשהות את הפרסומת? היא תרד מהאתר והימים שנותרו יישמרו לה.' })}>
														<input type="hidden" name="id" value={myAdRow.id} />
														<button type="submit" class="ad-btn ghost" disabled={busy} title="יורדת מהאתר, הימים שנותרו נשמרים לה">⏸ השהה</button>
													</form>
												{/if}
												{#if myAdRow.status === 'approved'}
													<form method="POST" action="?/unapproveMyAd"
													      use:enhance={myAdsAction(myAdRow, { confirm: 'להוריד את הפרסומת מהאתר ולהחזיר אותה לממתינות?' })}>
														<input type="hidden" name="id" value={myAdRow.id} />
														<button type="submit" class="ad-btn ghost" disabled={busy} title="חוזרת לממתינות בלי מחיקה">⬇ הורד</button>
													</form>
												{/if}
												{#if myAdRow.status !== 'rejected'}
													<form method="POST" action="?/rejectMyAd" use:enhance={myAdsAction(myAdRow, { promptReason: true })}>
														<input type="hidden" name="id" value={myAdRow.id} />
														<input type="hidden" name="reason" value="" />
														<button type="submit" class="ad-btn danger" disabled={busy} title="דחייה עם סיבה (לא חובה)">❌ דחה</button>
													</form>
												{/if}
											{/if}
											{#if myAdRow.live}
												<a class="ad-btn ghost" href={`/ads/${myAdRow.id}`} target="_blank" rel="noopener" title="דף הנחיתה באתר">👁 צפה</a>
											{/if}
											<a href={`/about/advertise/builder?edit=${myAdRow.id}`} onclick={() => setAdIntent('edit')}
											   title={tFn("profile.my_ad_edit_title")}
											   class="flex-shrink-0 px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-black font-black text-[11px] transition-colors">
												{tFn("profile.my_ad_edit")}
											</a>
											<button type="button" class="ad-btn gift"
											        onclick={() => openTransfer(myAdRow.id, myAdRow.title || tFn("profile.untitled"), "ad")}
											        title={tFn("profile.transfer_ad_title")}>
												{tFn("profile.transfer_ad")}
											</button>
										{#if isSuperAdmin && myAdRow.status === 'approved'}
											<!-- סופר-אדמין בלבד: סנדיקציה לכל אתרי הרשת בלי לעבור דרך עמוד האישורים -->
											{@const adSynced = Boolean(myAdRow.syndicatedAt) || syndicatedIds.includes(myAdRow.id)}
											{#if adSynced}
												<!-- חיווי מצב בולט: הפרסומת כבר חיה בכל אתרי הרשת -->
												<span class="text-[10px] px-2 py-0.5 rounded-full font-bold flex-shrink-0 whitespace-nowrap bg-green-500/15 text-green-300 border border-green-500/40"
												      title={myAdRow.syndicatedAt
												          ? `פורסמה בכל האתרים ב-${new Date(myAdRow.syndicatedAt).toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit", year: "numeric" })}`
												          : 'פורסמה בכל האתרים'}>
													✅ מפורסם בכל האתרים
												</span>
											{/if}
											<form method="POST" action="/admin/ads-review?/publishEverywhere"
											      use:enhance={syndicateFromProfile(myAdRow)} class="flex-shrink-0">
												<input type="hidden" name="id" value={myAdRow.id} />
												<button type="submit" disabled={syndicatingAdId === myAdRow.id}
												        title={adSynced
												            ? 'עדכן בכל האתרים - לחיצה מעדכנת את העותקים לפי הגרסה הנוכחית'
												            : 'פרסם בכל האתרים - אינדקס העסקים, קבוצות רכישה והגמח הארצי'}
												        class="px-2.5 py-1.5 rounded-lg bg-sky-500/20 border border-sky-500/40 text-sky-200 font-black text-[11px] hover:bg-sky-500/30 transition-colors disabled:opacity-60 disabled:cursor-wait">
													{syndicatingAdId === myAdRow.id ? '⏳' : '🌐'}
												</button>
											</form>
										{/if}
										</span>
									</div>
								{/each}
							</div>
						</div>
					{/if}

					{#if giveawayDrafts.length > 0}
						<a
							href="/giveaways/my?tab=drafts"
							class="flex items-center gap-3 mb-4 rounded-2xl bg-gradient-to-r from-yellow-900/30 to-amber-900/20 border border-yellow-500/30 hover:border-yellow-400/60 px-4 py-3 transition-all group"
						>
							<span class="text-3xl flex-shrink-0">📝</span>
							<div class="flex-1 min-w-0">
								<p class="text-yellow-200 font-bold text-sm">
									{giveawayDrafts.length === 1
										? tFn("profile.draft_one_waiting")
										: tFn("profile.drafts_waiting", { n: giveawayDrafts.length })}
								</p>
								<p class="text-yellow-300/70 text-xs mt-0.5">
									{tFn("profile.drafts_hint")}
								</p>
							</div>
							<span
								class="text-yellow-300 text-lg flex-shrink-0 group-hover:translate-x-[-3px] transition-transform"
								aria-hidden="true">←</span
							>
						</a>
					{/if}
					{#if data.items.length === 0}
						<div class="text-center py-8">
							<span class="text-5xl block mb-3">📭</span>
							<p class="text-gray-400 mb-4 text-sm">{tFn("no_items")}</p>
							<a
								href="/"
								class="inline-block bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500
							       text-white font-bold px-6 py-3 rounded-xl shadow-lg transition-all hover:-translate-y-0.5"
							>
								{tFn("publish_first")}
							</a>
						</div>
					{:else}
						<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
							{#each data.items.filter(i => i.category !== 'singles' && !deletedItemIds.includes(i.id) && !transferredItemIds.includes(i.id)) as item}
								{@render itemCard(item)}
							{/each}
						</div>
					{/if}
				</div>

				<!-- ===== סאב-מקטע: האהבתי - כאן רק כשאין כרטיס פנויים (אחרת הוא לצד הכרטיס, למעלה) ===== -->
				{#if mySinglesCards.length === 0}
					{@render likedSection()}
				{/if}
			</div>
		{/if}
	</div>

	<!-- ===== קומה 4: דרגה והרשאות ===== -->
	<div
		id="sec-levels"
		class="relative bg-[#0f172a] rounded-3xl border border-white/10 p-4 md:p-6 shadow-xl mb-2 overflow-hidden
	            before:absolute before:inset-x-0 before:top-0 before:h-24 before:rounded-t-3xl
	            before:bg-gradient-to-b before:from-white/8 before:to-transparent
	            before:transition-all before:duration-300 before:pointer-events-none
	            hover:before:from-white/18 group/sec3 {mobileTab !== 'levels'
			? 'hidden md:block'
			: ''}"
	>
		<div
			class="relative flex items-center justify-between cursor-pointer select-none transition-all
			       -mx-4 px-4 -mt-4 pt-3 md:-mx-6 md:px-6 md:-mt-6 md:pt-4 pb-4 min-h-14
			       {showLevels ? 'mb-5' : ''}"
			onclick={() => {
				showLevels = !showLevels;
			}}
			onmouseenter={() => {
				secTipShow = true;
				secTipIsOpen = showLevels;
			}}
			onmouseleave={() => (secTipShow = false)}
			onmousemove={(e) => handleSecMouseMove(e, showLevels)}
			role="button"
			tabindex={0}
			onkeydown={(e) => {
				if (e.key === "Enter" || e.key === " ")
					showLevels = !showLevels;
			}}
		>
			<h2
				class="relative text-xl font-black text-white flex items-center gap-2"
			>
				{tFn("profile.levels_title")}
			</h2>
			<!-- סיכום דרגה נוכחית -->
			<div class="flex items-center gap-2">
				{#if isSuperAdmin}
					<span
						class="text-sm bg-red-500/20 text-red-300 border border-red-500/30 px-3 py-1.5 rounded-full font-bold"
						>{tFn("profile.current_level_prefix")} {tFn("profile.role_super")}</span
					>
				{:else if (data.user as any)?.role === "neighborhood_admin"}
					<span
						class="text-sm bg-amber-500/20 text-amber-300 border border-amber-500/30 px-3 py-1.5 rounded-full font-bold"
						>{tFn("profile.current_level_prefix")} {tFn("profile.role_nbh_admin")}</span
					>
				{:else if ((data.user as any)?.coordinator_of?.length ?? 0) > 0}
					<span
						class="text-sm bg-blue-500/20 text-blue-300 border border-blue-500/30 px-3 py-1.5 rounded-full font-bold"
						>{tFn("profile.current_level_prefix")} {tFn("profile.role_coordinator")}</span
					>
				{:else if userLevel >= 2}
					<span
						class="text-sm bg-purple-500/20 text-purple-300 border border-purple-500/30 px-3 py-1.5 rounded-full font-bold"
						>{tFn("profile.current_level_prefix")} {tFn("profile.role_user")}</span
					>
				{:else}
					<span
						class="text-sm bg-gray-500/20 text-gray-300 border border-gray-500/30 px-3 py-1.5 rounded-full font-bold"
						>{tFn("profile.current_level_prefix")} {tFn("profile.role_viewer")}</span
					>
				{/if}
				<svg
					class="w-4 h-4 text-yellow-400 transition-transform duration-300 flex-shrink-0 {showLevels
						? 'rotate-180'
						: ''}"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2.5"
					stroke-linecap="round"
					stroke-linejoin="round"
					><polyline points="6 9 12 15 18 9" /></svg
				>
			</div>
		</div>

		{#if showLevels}
			<div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
				<!-- דרגה 1: צופה -->
				<div
					class="relative rounded-2xl border-2 p-5 flex flex-col gap-3 transition-all
			            {effectiveLevel >= 1
						? 'border-emerald-500 bg-emerald-500/10 shadow-lg shadow-emerald-500/10'
						: 'border-white/10 bg-white/3 opacity-60'}"
				>
					{#if effectiveLevel >= 1}
						<div
							class="absolute -top-4 -right-4 w-9 h-9 rounded-full bg-emerald-500 border-[3px] border-[#0f172a] flex items-center justify-center shadow-lg shadow-emerald-500/50 z-10"
						>
							<span
								class="text-white font-black text-lg leading-none"
								>✓</span
							>
						</div>
					{/if}
					<div class="flex items-center gap-2">
						<span
							class="w-7 h-7 rounded-full flex items-center justify-center text-sm font-black flex-shrink-0
					             {effectiveLevel >= 1
								? 'bg-emerald-500 text-white'
								: 'bg-white/10 text-gray-400'}">1</span
						>
						<span class="font-black text-white text-base">{tFn("profile.role_viewer")}</span
						>
						{#if effectiveLevel === 1}
							<span
								class="mr-auto text-[10px] bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded-full font-bold"
								>{tFn("profile.your_level")}</span
							>
						{/if}
					</div>
					<div class="flex flex-col gap-1.5">
						<div class="flex items-center gap-1.5">
							<span class="text-emerald-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_view")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-red-400 text-sm">✕</span>
							<span class="text-gray-200 text-xs"
								>{tFn("profile.perm_referendum")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-red-400 text-sm">✕</span>
							<span class="text-gray-200 text-xs">{tFn("profile.perm_upload")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-red-400 text-sm">✕</span>
							<span class="text-gray-200 text-xs">{tFn("profile.perm_manage")}</span
							>
						</div>
					</div>
				</div>

				<!-- דרגה 2: משתמש -->
				<div
					class="relative rounded-2xl border-2 p-5 flex flex-col gap-3 transition-all
			            {effectiveLevel >= 2
						? 'border-purple-500 bg-purple-500/10 shadow-lg shadow-purple-500/10'
						: 'border-white/10 bg-white/3 opacity-60'}"
				>
					{#if effectiveLevel >= 2}
						<div
							class="absolute -top-4 -right-4 w-9 h-9 rounded-full bg-purple-500 border-[3px] border-[#0f172a] flex items-center justify-center shadow-lg shadow-purple-500/50 z-10"
						>
							<span
								class="text-white font-black text-lg leading-none"
								>✓</span
							>
						</div>
					{/if}
					<div class="flex items-center gap-2">
						<span
							class="w-7 h-7 rounded-full flex items-center justify-center text-sm font-black flex-shrink-0
					             {effectiveLevel >= 2
								? 'bg-purple-500 text-white'
								: 'bg-white/10 text-gray-400'}">2</span
						>
						<span class="font-black text-white text-base"
							>{tFn("profile.role_user")}</span
						>
						{#if effectiveLevel === 2}
							<span
								class="mr-auto text-[10px] bg-purple-500/20 text-purple-400 border border-purple-500/30 px-2 py-0.5 rounded-full font-bold"
								>{tFn("profile.your_level")}</span
							>
						{/if}
					</div>
					<div class="flex flex-col gap-1.5">
						<div class="flex items-center gap-1.5">
							<span class="text-purple-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_view")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-purple-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_upload")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-purple-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_referendum")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-red-400 text-sm">✕</span>
							<span class="text-gray-200 text-xs">{tFn("profile.perm_manage")}</span
							>
						</div>
					</div>
					{#if effectiveLevel < 2}
						<p class="text-yellow-500/70 text-[11px]">
							{tFn("profile.level2_req")}
						</p>
					{/if}
				</div>

				<!-- דרגה 3: רכז שכונה (לא כולל סופר־אדמין) -->
				<a
					href={effectiveLevel >= 3 ? "/admin" : undefined}
					class="relative rounded-2xl border-2 p-5 flex flex-col gap-3 transition-all no-underline
		       {effectiveLevel >= 3
							? 'border-blue-500 bg-blue-500/10 shadow-lg shadow-blue-500/10 hover:bg-blue-500/20 cursor-pointer'
							: 'border-white/10 bg-white/3 opacity-60 pointer-events-none'}"
					title={effectiveLevel >= 3 ? tFn("profile.coord_manage_title") : ""}
				>
					{#if effectiveLevel >= 3}
						<div
							class="absolute -top-4 -right-4 w-9 h-9 rounded-full bg-blue-500 border-[3px] border-[#0f172a] flex items-center justify-center shadow-lg shadow-blue-500/50 z-10"
						>
							<span
								class="text-white font-black text-lg leading-none"
								>✓</span
							>
						</div>
					{/if}
					<div class="flex items-center gap-2">
						<span
							class="w-7 h-7 rounded-full flex items-center justify-center text-sm font-black flex-shrink-0
			             {effectiveLevel >= 3
									? 'bg-blue-500 text-white'
									: 'bg-white/10 text-gray-400'}">3</span
						>
						<span class="font-black text-white text-base"
							>{tFn("profile.role_coordinator")}</span
						>
						{#if effectiveLevel === 3}
							<span
								class="mr-auto text-[10px] bg-blue-500/20 text-blue-400 border border-blue-500/30 px-2 py-0.5 rounded-full font-bold"
								>{tFn("profile.your_level")}</span
							>
						{/if}
					</div>
					<div class="flex flex-col gap-1.5">
						<div class="flex items-center gap-1.5">
							<span class="text-blue-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_view")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-blue-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_upload")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-blue-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_referendum")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-blue-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_manage_own")}</span
							>
						</div>
					</div>
				</a>

				<!-- דרגה 4: מנהל ראשי (סופר־אדמין) -->
				<a
					href={isSuperAdmin ? "/admin" : undefined}
					class="relative rounded-2xl border-2 p-5 flex flex-col gap-3 transition-all no-underline
		       {isSuperAdmin
							? 'border-red-500 bg-gradient-to-br from-red-500/15 to-amber-500/10 shadow-lg shadow-red-500/20 hover:from-red-500/25 hover:to-amber-500/20 cursor-pointer'
							: 'border-white/10 bg-white/3 opacity-60 pointer-events-none'}"
					title={isSuperAdmin ? tFn("profile.super_panel_title") : tFn("profile.super_only_title")}
				>
					{#if isSuperAdmin}
						<div
							class="absolute -top-4 -right-4 w-9 h-9 rounded-full bg-red-500 border-[3px] border-[#0f172a] flex items-center justify-center shadow-lg shadow-red-500/50 z-10"
						>
							<span class="text-white font-black text-lg leading-none">✓</span>
						</div>
					{/if}
					<div class="flex items-center gap-2 flex-wrap">
						<span
							class="w-7 h-7 rounded-full flex items-center justify-center text-sm font-black flex-shrink-0
			             {isSuperAdmin
									? 'bg-red-500 text-white'
									: 'bg-white/10 text-gray-400'}">4</span
						>
						<span class="font-black text-white text-base"
							>{tFn("profile.role_super")}</span
						>
						{#if isSuperAdmin}
							<span
								class="mr-auto text-[10px] bg-red-500/20 text-red-300 border border-red-500/40 px-2 py-0.5 rounded-full font-bold whitespace-nowrap"
								>{tFn("profile.your_level")}</span
							>
						{/if}
					</div>
					<div class="flex flex-col gap-1.5">
						<div class="flex items-center gap-1.5">
							<span class="text-red-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_all_coord")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-red-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_approve_ads")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-red-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_users")}</span
							>
						</div>
						<div class="flex items-center gap-1.5">
							<span class="text-red-400 text-sm">✓</span>
							<span class="text-gray-300 text-xs font-bold"
								>{tFn("profile.perm_site_content")}</span
							>
						</div>
					</div>
				</a>
			</div>
		{/if}
	</div>

	<!-- ===== קומה 5: פרטי פרופיל ===== -->
	<div
		id="sec-edit-profile"
		class="relative bg-[#0f172a] rounded-3xl border border-white/10 p-4 md:p-6 mb-2 shadow-xl overflow-hidden
	            before:absolute before:inset-x-0 before:top-0 before:h-24 before:rounded-t-3xl
	            before:bg-gradient-to-b before:from-white/8 before:to-transparent
	            before:transition-all before:duration-300 before:pointer-events-none
	            hover:before:from-white/18 {mobileTab !== 'profile'
			? 'hidden md:block'
			: ''}"
	>
		<div
			class="relative flex items-center justify-between cursor-pointer select-none -mx-4 px-4 -mt-4 pt-3 md:-mx-6 md:px-6 md:-mt-6 md:pt-4 {isEditing
				? 'pb-4 mb-4'
				: 'pb-4'}"
			onclick={() => {
				if (isEditing) {
					isEditing = false;
					saveSuccess = false;
				} else {
					isEditing = true;
				}
			}}
			onmouseenter={() => {
				secTipShow = true;
				secTipIsOpen = isEditing;
			}}
			onmouseleave={() => (secTipShow = false)}
			onmousemove={(e) => handleSecMouseMove(e, isEditing)}
			role="button"
			tabindex={0}
			onkeydown={(e) => {
				if (e.key === "Enter" || e.key === " ") {
					if (isEditing) {
						isEditing = false;
						saveSuccess = false;
					} else {
						isEditing = true;
					}
				}
			}}
		>
			<h2 class="text-xl font-black text-white flex items-center gap-2">
				{tFn("section_profile_details")}
			</h2>
			<div class="flex items-center gap-2">
				<span
					class="text-sm bg-purple-500/20 text-purple-300 border border-purple-500/30 px-3 py-1.5 rounded-full font-bold"
					>{tFn("profile.pct_done", { n: profileCompletion })}</span
				>
				<svg
					class="w-4 h-4 text-yellow-400 transition-transform duration-300 flex-shrink-0 {isEditing
						? 'rotate-180'
						: ''}"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2.5"
					stroke-linecap="round"
					stroke-linejoin="round"
					><polyline points="6 9 12 15 18 9" /></svg
				>
			</div>
		</div>

		<!-- מצבי pending/resolved - באנר מתמשך שנשאר עד שהמשתמש סוגר, כדי שיבין את המצב
		     (מצב "ok" מוצג כטוסט צף וחולף - בתחתית הקובץ, מחוץ למקטע) -->
		{#if locationNotice && locationNotice.kind !== "ok"}
			<div class="relative bg-emerald-500/10 border border-emerald-500/40 rounded-2xl p-4 mb-4 flex items-start gap-3">
				<span class="text-xl leading-none flex-shrink-0">📍</span>
				<div class="flex-1 text-sm">
					<p class="text-emerald-300 font-black mb-1">
						{locationNotice.kind === "pending"
							? tFn("profile.loc_pending_title")
							: tFn("profile.loc_resolved_title")}
					</p>
					<p class="text-emerald-100/90 leading-relaxed">
						{locationNotice.kind === "pending"
							? tFn("profile.loc_pending_body", { name: locationNotice.text })
							: tFn("profile.loc_resolved_body", { name: locationNotice.text })}
					</p>
				</div>
				<button
					type="button"
					onclick={() => (locationNotice = null)}
					class="flex-shrink-0 text-emerald-300/70 hover:text-emerald-200 text-lg leading-none"
					aria-label={tFn("profile.close")}
				>×</button>
			</div>
		{/if}

		{#if isEditing}
			<form
				method="POST"
				action="?/updateProfile"
				enctype="multipart/form-data"
				bind:this={profileFormEl}
				novalidate
				use:enhance={forgiving(() => {
					profileSaving = true;
					saveFeedback = "";
					saveFormErrorHidden = false;
					return async ({ result, update }) => {
						// הכפתור לעולם לא נתקע: מתאפס לפני כל טיפול בתוצאה
						profileSaving = false;
						if (result.type === "success") {
							saveFormErrorHidden = true;
							isEditing = false;
							saveSuccess = true;
							const sent     = (result.data as any)?.locationRequestSent;
							const pending  = (result.data as any)?.locationAlreadyPending;
							const resolved = (result.data as any)?.locationResolved;
							clearTimeout(locationNoticeTimer);
							if (sent) {
								// בקשה נקלטה - טוסט קטן שנעלם לבד, בלי הודעה בתיבת ההודעות
								locationNotice = { text: sent, kind: "ok" };
								locationNoticeTimer = setTimeout(() => {
									if (locationNotice?.kind === "ok") locationNotice = null;
								}, 4000);
							} else if (pending) {
								locationNotice = { text: pending, kind: "pending" };
							} else if (resolved) {
								// המשתמש בחר שכונה קיימת - הבקשה הפתוחה שלו נסגרה מעצמה.
								// מנקים גם את הפין המקומי הישן כדי שלא יירשם מחדש בטעינה הבאה.
								locationNotice = { text: resolved, kind: "resolved" };
								try { localStorage.removeItem(MY_PIN_LS_KEY); } catch {}
							}
							// אם המשתמש סימן פין לשכונה החדשה - תקן את המפה שלו *מיד* (מקומית),
							// עוד לפני אישור האדמין, בדיוק כמו saveCityPin. אחרי אישור זה ממילא
							// יגיע לכולם מ-approvedNeighborhoods.
							if (
								(sent || pending) &&
								customLocation.trim() &&
								city &&
								typeof customLat === "number" &&
								typeof customLng === "number" &&
								Number.isFinite(customLat) &&
								Number.isFinite(customLng)
							) {
								const pin = { name: customLocation.trim(), city, lat: customLat, lng: customLng };
								registerDynamicNeighborhoods([pin]);
								try { localStorage.setItem(MY_PIN_LS_KEY, JSON.stringify(pin)); } catch {}
								neighborhoodState.select(pin.name, city);
							}
							clearDraft();
							// עדכן snapshot כדי שעריכה הבאה תתחיל "נקי"
							initialSnapshot.name              = name;
							initialSnapshot.email             = email;
							initialSnapshot.nickname          = nickname;
							initialSnapshot.phone             = phone;
							initialSnapshot.city              = city;
							initialSnapshot.neighborhood      = neighborhood;
							initialSnapshot.business          = business;
							initialSnapshot.family_status     = family_status;
							initialSnapshot.gender            = gender;
							initialSnapshot.birth_date        = composedBirth;
							initialSnapshot.notifications     = notifications;
							initialSnapshot.security_question   = security_question;
							initialSnapshot.security_answer     = security_answer;
							initialSnapshot.security_question_2 = security_question_2;
							initialSnapshot.security_answer_2   = security_answer_2;
							initialSnapshot.status              = status;
							avatarBase64 = "";
							avatarRemove = false;
							// עדכן ערכי תצוגה בלוח המכוונים
							savedCity         = city;
							savedNeighborhood = neighborhood;
							// סנכרן שכונה ועיר לstate המשותף → מעדכן דף הבית + מפה
							if (neighborhood && city) {
								neighborhoodState.select(neighborhood, city);
							}
							setTimeout(() => (saveSuccess = false), 4000);
							// גלול למעלה לאט כדי שהמשתמש יראה את עדכון האחוזים במעגל
							setTimeout(() => slowScrollTo(0, 1400), 150);
						} else {
							await update();
							if (form?.error) {
								await tick();
								// השרת מצביע על השדה הבעייתי (שם / אימייל) - מתמקדים בו
								const badField = (form as { field?: string } | null)?.field;
								const badId = badField === "email" ? "email" : badField === "name" ? "p-name" : null;
								revealFeedback(saveFeedbackEl, badId ? document.getElementById(badId) : null);
							}
						}
					};
				}, { onError: (msg) => showSaveHint(msg) })}
			>
				<!-- שדה נסתר לתמונה -->
				<input
					type="hidden"
					name="avatar_base64"
					value={avatarBase64}
				/>
				<!-- דגל למחיקת התמונה המותאמת (חזרה אוטומטית לברירת המחדל מגוגל) -->
				<input
					type="hidden"
					name="avatar_remove"
					value={avatarRemove ? "1" : ""}
				/>

				<div class="grid grid-cols-1 md:grid-cols-2 gap-5">
					<!-- שם מלא -->
					<div>
						<label
							for="p-name"
							class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
							>{tFn("full_name_label")}</label
						>
						{#if isEditing}
							<input
								id="p-name"
								name="name"
								type="text"
								bind:value={name}
								placeholder={tFn("full_name_placeholder")}
								required
								minlength="2"
								maxlength="255"
								class="w-full bg-white/5 border border-white/10 focus:border-purple-500/50 rounded-xl
							       px-4 py-3 text-white text-sm transition-colors outline-none"
							/>
						{:else}
							<p class="text-white font-medium py-3 px-1">
								{name || "-"}
							</p>
						{/if}
					</div>

					<!-- אימייל -->
					<div>
						<label
							for="email"
							class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
							>{tFn("email")}</label
						>
						{#if isEditing}
							<input
								id="email"
								name="email"
								type="email"
								bind:value={email}
								autocomplete="email"
								maxlength="254"
								inputmode="email"
								autocapitalize="none"
								class="w-full bg-white/5 border border-white/10 focus:border-purple-500/50 rounded-xl
							       px-4 py-3 text-white text-sm transition-colors outline-none"
							/>
						{:else}
							<p class="text-white font-medium py-3 px-1">
								{email || "-"}
							</p>
						{/if}
					</div>

					<!-- תמונת פרופיל -->
					{#if isEditing}
						<div id="p-avatar" class="md:col-span-2 flex items-center gap-5">
							<div class="relative flex-shrink-0">
								{#if avatarPreview}
									<img
										src={avatarPreview}
										alt={tFn("profile_photo")}
										class="w-20 h-20 rounded-full object-cover border-4 border-purple-500/40"
									/>
								{:else}
									<div
										class="w-20 h-20 rounded-full bg-gray-700
							            flex items-center justify-center border-4 border-gray-600"
									>
										<svg
											viewBox="0 0 24 24"
											class="w-12 h-12 text-gray-400"
											fill="currentColor"
											xmlns="http://www.w3.org/2000/svg"
										>
											<circle cx="12" cy="8" r="4" />
											<path
												d="M4 20c0-4 3.6-7 8-7s8 3 8 7"
											/>
										</svg>
									</div>
								{/if}
							</div>
							<div>
								<p class="text-xs text-gray-400 font-bold mb-2">
									{tFn("profile_photo")}
								</p>
								{#if saveSuccess}
									<p
										class="text-green-400 text-xs font-bold mb-2 flex items-center gap-1"
									>
										<span>✓</span>
										{tFn("profile_updated")}
									</p>
								{/if}
								<div class="flex flex-wrap gap-2">
									<label
										use:imageDrop={processProfileImage}
										class="cursor-pointer bg-white/5 hover:bg-white/10 border border-white/10
							              hover:border-purple-500/40 rounded-xl px-4 py-2 text-sm text-gray-300
							              transition-all inline-block"
									>
										{tFn("choose_photo")}
										<input
											type="file"
											accept="image/*"
											class="hidden"
											aria-label={tFn("choose_photo")}
											onchange={handleImageChange}
										/>
									</label>
									<CameraCapture
										onfiles={processProfileImage}
										class="cursor-pointer bg-white/5 hover:bg-white/10 border border-white/10 hover:border-purple-500/40 rounded-xl px-4 py-2 text-sm text-gray-300 transition-all inline-flex items-center gap-2"
									/>
									<!-- כפתור פייסבוק - תמיד פעיל -->
									<button
										type="button"
										onclick={(e) => {
											e.stopPropagation();
											showSocialPhotoModal = "facebook";
											socialPhotoInput = "";
											socialPhotoError = "";
										}}
										class="cursor-pointer bg-white/5 hover:bg-white/10 border border-white/15 hover:border-blue-400/50 rounded-xl px-3 py-2 text-sm text-gray-200 transition-all inline-flex items-center gap-2"
									>
										<img
											src="https://www.facebook.com/favicon.ico"
											class="w-4 h-4"
											alt="Facebook"
										/>
										{tFn("profile.copy_facebook")}
									</button>
									<!-- הסרת תמונה מותאמת → חזרה אוטומטית לתמונת ברירת המחדל מגוגל -->
									{#if canRemoveAvatar}
										<button
											type="button"
											onclick={(e) => {
												e.stopPropagation();
												avatarPreview = googleImage;
												avatarBase64 = "";
												avatarRemove = true;
											}}
											class="cursor-pointer bg-white/5 hover:bg-white/10 border border-white/15 hover:border-red-400/50 rounded-xl px-3 py-2 text-sm text-gray-300 hover:text-white transition-all inline-flex items-center gap-1.5"
										>
											<span class="text-base leading-none">🗑️</span>
											{tFn("profile.remove_photo")}
										</button>
									{/if}
								</div>
							</div>
						</div>
					{/if}

					<!-- כינוי -->
					<div>
						<label
							for="p-nickname"
							class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
							>{tFn("nickname_label")}</label
						>
						{#if isEditing}
							<input
								id="p-nickname"
								name="nickname"
								type="text"
								maxlength="255"
								bind:value={nickname}
								placeholder={tFn("nickname_placeholder")}
								class="w-full bg-white/5 border border-white/10 focus:border-purple-500/50 rounded-xl
							       px-4 py-3 text-white text-sm transition-colors outline-none"
							/>
						{:else}
							<p class="text-white font-medium py-3 px-1">
								{nickname || "-"}
							</p>
						{/if}
					</div>

					<!-- מגדר -->
					<div id="p-gender">
						<p
							id="gender-label"
							class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
						>
							{tFn("gender_label")}
						</p>
						{#if isEditing}
							<div
								class="flex gap-3"
								role="group"
								aria-labelledby="gender-label"
							>
								<button
									type="button"
									onclick={() => (gender = "male")}
									aria-pressed={gender === "male"}
									class="flex-1 py-3 rounded-xl border font-bold text-sm transition-all cursor-pointer
								       {gender === 'male'
										? 'bg-blue-600/30 border-blue-500/60 text-blue-300'
										: 'bg-white/5 border-white/10 text-gray-400 hover:border-blue-500/30 hover:text-blue-300'}"
								>
									{tFn("male")}
								</button>
								<button
									type="button"
									onclick={() => (gender = "female")}
									aria-pressed={gender === "female"}
									class="flex-1 py-3 rounded-xl border font-bold text-sm transition-all cursor-pointer
								       {gender === 'female'
										? 'bg-pink-600/30 border-pink-500/60 text-pink-300'
										: 'bg-white/5 border-white/10 text-gray-400 hover:border-pink-500/30 hover:text-pink-300'}"
								>
									{tFn("female")}
								</button>
							</div>
							<input type="hidden" name="gender" value={gender} />
						{:else}
							<p class="text-white font-medium py-3 px-1">
								{gender === "male"
									? tFn("male")
									: gender === "female"
										? tFn("female")
										: "-"}
							</p>
						{/if}
					</div>

					<!-- טלפון -->
					<div>
						<label
							for="p-phone"
							class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
							>{tFn("phone_label")}</label
						>
						{#if isEditing}
							<input
								id="p-phone"
								name="phone"
								type="tel"
								inputmode="tel"
								dir="ltr"
								maxlength="20"
								bind:value={phone}
								onblur={normalizePhoneInput}
								placeholder="050-0000000"
								class="w-full bg-white/5 border border-white/10 focus:border-purple-500/50 rounded-xl
							       px-4 py-3 text-white text-sm transition-colors outline-none text-right"
							/>
							<p class="text-xs text-gray-500 mt-1.5">{tFn("phone_hint")}</p>
						{:else}
							<p class="text-white font-medium py-3 px-1">
								{phone || "-"}
							</p>
						{/if}
					</div>

					<!-- עיר + שכונה - תמיד ביחד -->
					<div
						class="md:col-span-2 grid grid-cols-2 gap-3 rounded-2xl border border-purple-500/20 bg-purple-500/5 p-3"
					>
						<!-- עיר -->
						<div>
							<label
								for="p-city"
								class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
							>
								{tFn("city_label")}
								<span class="text-red-400">*</span>
							</label>
							{#if isEditing}
								<div class="relative">
									<input
										id="p-city"
										type="text"
										autocomplete="off"
										bind:value={cityQuery}
										oninput={() => {
											showCitySuggestions = true;
											cityHighlightIdx = -1;
											locationInteracted = true;
											cityUnresolved = false;
											if (cityQuery !== city) city = "";
											// הוקלד שם עיר מלא ומדויק? נבחר אותה מיד - בלי לחייב לחיצה על הרשימה
											if (!city) resolveTypedCity(false);
										}}
										onfocus={() => {
											showCitySuggestions = true;
											cityUnresolved = false;
											locationInteracted = true;
										}}
										onblur={() =>
											setTimeout(() => {
												showCitySuggestions = false;
												// יצאו מהשדה עם טקסט שלא נבחר? ננסה לזהות את העיר בעצמנו,
												// ואם אין התאמה - נסביר מה לעשות במקום להשאיר שדה אדום סתום
												if (!resolveTypedCity() && cityQuery.trim()) cityUnresolved = true;
											}, 150)}
										onkeydown={onCityInputKey}
										placeholder={tFn("choose_city") + tFn("profile.city_search_suffix")}
										class="w-full bg-[#070b14] border {!city
											? 'border-red-500/50'
											: 'border-white/10'} focus:border-purple-500/50 rounded-xl
									       px-4 py-3 text-white text-sm transition-colors outline-none placeholder-white/30"
									/>
									<input type="hidden" name="city" value={city} />
									{#if showCitySuggestions}
										{@const list = citySuggestions()}
										<ul
											class="absolute z-50 right-0 left-0 mt-1 max-h-64 overflow-y-auto rounded-xl
											       bg-[#0f172a] border border-purple-500/30 shadow-2xl"
											role="listbox"
										>
											{#if list.length === 0}
												<li class="px-4 py-3 text-gray-400 text-xs">
													{tFn("profile.no_cities_found")}
												</li>
											{:else}
												{#each list as c, i}
													<li
														role="option"
														aria-selected={cityHighlightIdx === i}
														onmousedown={() => pickCity(c)}
														onmouseenter={() => (cityHighlightIdx = i)}
														class="px-4 py-2 text-sm text-white cursor-pointer transition-colors
														       {cityHighlightIdx === i ? 'bg-purple-600/30' : 'hover:bg-white/5'}
														       {c === city ? 'font-bold text-purple-300' : ''}"
													>
														{c}
													</li>
												{/each}
											{/if}
										</ul>
									{/if}
								</div>
								<!-- הוקלד טקסט שלא זוהה כעיר → הסבר ברור + הצעות בלחיצה אחת,
								     כדי שלא יישאר רק שדה אדום בלי שום הכוונה -->
								{#if cityUnresolved && !city}
									<p class="text-xs text-red-300 font-bold mt-1.5 leading-relaxed">
										{tFn("profile.city_typed_not_picked")}
									</p>
									{@const nearCities = citySuggestions().slice(0, 3)}
									{#if nearCities.length > 0}
										<div class="flex flex-wrap items-center gap-1.5 mt-1.5">
											<span class="text-xs text-gray-400">{tFn("profile.city_did_you_mean")}</span>
											{#each nearCities as c}
												<button
													type="button"
													onclick={() => pickCity(c)}
													class="text-xs font-bold text-purple-200 bg-purple-500/15 border border-purple-500/40
													       hover:bg-purple-500/30 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
												>
													{c}
												</button>
											{/each}
										</div>
									{/if}
								{/if}
							{:else}
								<p class="text-white font-medium py-3 px-1">
									{city || "-"}
								</p>
							{/if}
						</div>
						<!-- שכונה -->
						<div>
							<label
								for="p-neighborhood"
								class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
							>
								{tFn("neighborhood_label")}
								{#if !cityWithoutNeighborhoods}
									<span class="text-red-400">*</span>
								{/if}
							</label>
							{#if isEditing}
								{#if cityWithoutNeighborhoods}
									<!-- אין שכונות אמיתיות בעיר זו - רק "מרכז", מסומן אוטומטית -->
									<input type="hidden" name="neighborhood" value="מרכז" />
									<button
										type="button"
										onclick={() => pickNeighborhood("מרכז")}
										class="w-full text-right bg-[#070b14] border border-white/10 rounded-xl
									       px-4 py-3 text-white text-sm transition-colors outline-none flex items-center justify-between gap-2"
									>
										<span>מרכז</span>
										{#if !nbNotFound}
											<span class="text-green-400 text-xs">{tFn("profile.selected")}</span>
										{/if}
									</button>
									<p class="text-gray-400 text-xs leading-relaxed mt-1.5">
										{tFn("profile.city_no_nb_note")}
									</p>
									<!-- גם ביישוב חד-שכונתי אפשר לבקש הוספת שכונה אמיתית שלא ברשימה -->
									{#if !nbNotFound}
										<button
											type="button"
											onclick={() => pickNeighborhoodNotFound()}
											class="mt-1.5 text-xs text-yellow-300/90 hover:text-yellow-200 font-bold transition-colors"
										>
											{tFn("profile.nb_not_found")}
										</button>
									{/if}
								{:else}
									<!-- svelte-ignore a11y_no_static_element_interactions -->
									<div
										class="relative"
										onfocusout={(e) => {
											// סוגר רק כשהפוקוס עוזב את כל האזור - מעבר לשדה החיפוש הפנימי לא סוגר
											const next = e.relatedTarget as Node | null;
											if (!next || !e.currentTarget.contains(next)) {
												// הוקלד שם שכונה מלא בלי בחירה מהרשימה? נאמץ אותו אוטומטית
												resolveTypedNeighborhood();
												setTimeout(() => (showNbSuggestions = false), 150);
											}
										}}
									>
										<input type="hidden" name="neighborhood" value={neighborhood} />
										<button
											id="p-neighborhood"
											type="button"
											onclick={() => { if (city) { showNbSuggestions = !showNbSuggestions; nbQuery = ""; } locationInteracted = true; }}
											disabled={!city}
											class="w-full text-right bg-[#070b14] border {!neighborhood
												? 'border-red-500/50'
												: 'border-white/10'} focus:border-purple-500/50 rounded-xl
										       px-4 py-3 text-sm transition-colors outline-none flex items-center justify-between gap-2
										       disabled:opacity-40 disabled:cursor-not-allowed {neighborhood ? 'text-white' : 'text-white/40'}"
										>
											<span>{neighborhood || tFn("choose_neighborhood")}</span>
											<span class="text-white/40 text-xs">▾</span>
										</button>
										{#if showNbSuggestions}
											<ul
												class="absolute z-50 right-0 left-0 mt-1 max-h-64 overflow-y-auto rounded-xl
												       bg-[#0f172a] border border-purple-500/30 shadow-2xl"
												role="listbox"
											>
												{#if nbSearchable}
													<!-- רשימה ארוכה (ירושלים ~140) → חיפוש בהקלדה במקום גלילה של דקות -->
													<li role="presentation" class="sticky top-0 bg-[#0f172a] p-2 border-b border-white/10">
														<input
															type="text"
															use:focusOnMount
															bind:value={nbQuery}
															placeholder={tFn("profile.nb_search_placeholder")}
															onkeydown={(e) => {
																if (e.key === "Enter") {
																	e.preventDefault();
																	if (filteredNeighborhoods.length > 0) pickNeighborhood(filteredNeighborhoods[0]);
																} else if (e.key === "Escape") {
																	showNbSuggestions = false;
																}
															}}
															class="w-full bg-[#070b14] border border-white/10 focus:border-purple-500/50 rounded-lg
															       px-3 py-2 text-sm text-white placeholder-white/30 outline-none transition-colors"
														/>
													</li>
												{/if}
												{#if nbSearchable && nbQuery.trim() && filteredNeighborhoods.length === 0}
													<li role="presentation" class="px-4 py-2 text-sm text-white/40">
														{tFn("profile.nb_search_no_results")}
													</li>
												{/if}
												{#each filteredNeighborhoods as n}
													<li
														role="option"
														aria-selected={n === neighborhood}
														onmousedown={() => pickNeighborhood(n)}
														class="px-4 py-2 text-sm text-white cursor-pointer transition-colors
														       hover:bg-white/5 {n === neighborhood ? 'font-bold text-purple-300' : ''}"
													>
														{n}
													</li>
												{/each}
												<li
													role="option"
													aria-selected={false}
													onmousedown={() => pickNeighborhoodNotFound()}
													class="px-4 py-2.5 text-sm text-yellow-300 cursor-pointer transition-colors
													       hover:bg-yellow-500/10 border-t border-white/10 font-bold"
												>
													{tFn("profile.nb_not_found")}
												</li>
											</ul>
										{/if}
									</div>
								{/if}
							{:else}
								<p class="text-white font-medium py-3 px-1">
									{neighborhood || "-"}
								</p>
							{/if}
						</div>

						<!-- מיקום שאינו מופיע ברשימה - בתוך אותה מסגרת.
						     מוצג רק לפני בחירת עיר (מסלול "לא מצאתי עיר"), או כשהמשתמש לחץ
						     במפורש "לא מצאתי את השכונה שלי". ברגע שנבחרה עיר הוא נעלם -
						     כדי לא להציג שוב "לא מצאת את העיר שלך". -->
						{#if isEditing}
							{#if !city || nbNotFound}
							<div
								class="col-span-2 border-t border-purple-500/15 pt-3 mt-1 transition-all duration-500"
							>
								<label
									for="p-custom-location"
									class="flex items-center gap-2 font-bold mb-1.5 transition-colors duration-500
									       {locationInteracted ? 'text-sm text-yellow-300' : 'text-xs text-gray-400 uppercase tracking-wider'}"
								>
									{#if locationInteracted}
										<span class="relative flex h-2.5 w-2.5">
											<span
												class="animate-ping absolute inline-flex h-full w-full rounded-full bg-yellow-400 opacity-75"
											></span>
											<span
												class="relative inline-flex rounded-full h-2.5 w-2.5 bg-yellow-400"
											></span>
										</span>
									{/if}
									📍 {nbNotFound
										? tFn('profile.nb_custom_q')
										: (locationInteracted ? tFn('profile.custom_loc_q') : tFn('profile.custom_loc_label'))}
								</label>
								<p class="text-gray-500 text-xs mb-2 leading-relaxed">
									{nbNotFound ? tFn('profile.nb_custom_hint') : tFn('profile.custom_loc_hint')}
								</p>

								<!-- במסלול "לא מצאתי שכונה" המפה באה ראשונה: המשתמש מסמן את ביתו ולוחץ
								     "אישור המיקום", ורק אז נחשפת תיבת השם - ממולאת משם השכונה שחזר מהמפה
								     (reverse geocoding), לאישור או תיקון. הקלדה לפני המפה גרמה למשתמשים
								     לכתוב את כתובת הרחוב שלהם במקום שם שכונה. -->
								{#if nbNotFound}
									<div class="mb-3">
										<p class="text-yellow-300 text-xs font-bold mb-1.5">
											{tFn("profile.pin_mark_title")}
										</p>
										<p class="text-gray-500 text-xs mb-2 leading-relaxed">
											{tFn("profile.pin_mark_hint")}
										</p>
										<NeighborhoodPicker {city} fallbackCenter={nbMapCenter} onConfirm={handleNbConfirm} bind:lat={customLat} bind:lng={customLng} />
									</div>
								{/if}

								{#if !nbNotFound || nbPinConfirmed}
									{#if nbNotFound}
										<p class="text-yellow-300 text-xs font-bold mb-1.5">
											{tFn("profile.nb_custom_name_label")}
										</p>
									{/if}
									<input
										id="p-custom-location"
										name="custom_location"
										type="text"
										maxlength="255"
										bind:value={customLocation}
										placeholder={nbNotFound ? tFn('profile.nb_custom_placeholder') : tFn('profile.custom_loc_placeholder')}
										class="w-full bg-[#070b14] border rounded-xl px-4 py-3 text-white text-sm
								       transition-all duration-500 outline-none placeholder:text-white/20
								       focus:border-yellow-500/70 focus:shadow-[0_0_18px_2px_rgba(250,204,21,0.25)]
								       {locationInteracted ? 'border-yellow-500/40 custom-loc-glow' : 'border-white/10'}"
									/>
									<!-- הוקלדה כתובת רחוב (מספר בית / "רחוב") במקום שם שכונה - הערה, לא חסימה -->
									{#if looksLikeAddress}
										<p class="mt-1.5 text-orange-300 text-xs leading-relaxed" role="status">
											⚠️ {tFn("profile.nb_custom_looks_address")}
										</p>
									{/if}
								{/if}

								<!-- מסלול "לא מצאתי עיר": המפה נפתחת אחרי שהוקלד טקסט (אין עיר למרכז עליה קודם) -->
								{#if !nbNotFound && customLocation.trim()}
									<div class="mt-3">
										<p class="text-yellow-300 text-xs font-bold mb-1.5">
											{tFn("profile.pin_mark_title")}
										</p>
										<p class="text-gray-500 text-xs mb-2 leading-relaxed">
											{tFn("profile.pin_mark_hint")}
										</p>
										<NeighborhoodPicker {city} fallbackCenter={nbMapCenter} onConfirm={handleNbConfirm} bind:lat={customLat} bind:lng={customLng} />
									</div>
								{/if}

								<!-- שדות נסתרים שנשלחים עם הטופס -->
								<input type="hidden" name="custom_lat" value={customLat ?? ''} />
								<input type="hidden" name="custom_lng" value={customLng ?? ''} />
							</div>
							{/if}

							<!-- סימון עצמי של מיקום הישוב על המפה (כשהמפה לא מדויקת) -->
							{#if city}
								<div class="col-span-2 border-t border-emerald-500/15 pt-3 mt-1">
									<button
										type="button"
										onclick={() => (showCityPin = !showCityPin)}
										class="w-full flex items-center justify-between gap-2 text-right rounded-xl px-4 py-3 transition-colors
										       {cityHasCoords
											? 'bg-[#070b14] border border-white/10 text-gray-300'
											: 'bg-emerald-500/10 border border-emerald-500/40 text-emerald-200'}"
									>
										<span class="flex items-center gap-2 text-sm font-bold">
											🗺️ {cityHasCoords ? tFn('profile.map_fix_q') : tFn('profile.map_fix_city', { city })}
										</span>
										<span class="text-xs opacity-70">{showCityPin ? '▴' : '▾'}</span>
									</button>

									{#if showCityPin}
										<div class="mt-3 space-y-2">
											<p class="text-gray-400 text-xs leading-relaxed">
												{tFn("profile.pin_help_1")} <span class="text-emerald-300 font-bold">{tFn("profile.pin_help_now")}</span>{tFn("profile.pin_help_2", { city })}
											</p>
											<NeighborhoodPicker {city} fallbackCenter={nbMapCenter} bind:lat={cityPinLat} bind:lng={cityPinLng} />

											{#if cityPinError}
												<p class="text-red-400 text-sm">{cityPinError}</p>
											{/if}

											{#if cityPinSaved}
												<p class="text-emerald-400 text-sm font-bold bg-emerald-900/20 border border-emerald-500/30 rounded-lg py-2 px-3">
													{#if cityPinAlreadyApproved}
														{tFn("profile.pin_already_approved", { city })}
													{:else if cityPinAlreadyPending}
														{tFn("profile.pin_already_pending")}
													{:else}
														{tFn("profile.pin_saved", { city })}
													{/if}
												</p>
											{:else}
												<button
													type="button"
													onclick={saveCityPin}
													disabled={savingCityPin || cityPinLat == null}
													class="w-full bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500
													       text-white font-black py-3 rounded-xl transition-all
													       disabled:opacity-50 disabled:cursor-not-allowed"
												>
													{savingCityPin ? tFn('profile.pin_saving') : tFn('profile.pin_save_btn')}
												</button>
											{/if}
										</div>
									{/if}
								</div>
							{/if}
						{/if}
					</div>
					<!-- סגירת מסגרת עיר+שכונה -->

					<!-- עסק + סטטוס משפחתי + תאריך לידה - שורה אחת בדסקטופ -->
					<div
						class="md:col-span-2 grid grid-cols-1 md:grid-cols-3 gap-5"
					>
						<div>
							<label
								for="p-business-type"
								class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
								>{tFn("profile.business_q")}</label
							>
							{#if isEditing}
								<select
									id="p-business-type"
									bind:value={businessType}
									class="w-full bg-[#070b14] border border-white/10 focus:border-purple-500/50 rounded-xl px-4 py-3 text-white text-sm outline-none mb-2"
								>
									<option value="">{tFn("profile.choose_opt")}</option>
										<option value="none">{tFn("profile.biz_none")}</option>
									<option value="business_owner">{tFn("profile.biz_owner")}</option>
									<option value="service_provider">{tFn("profile.biz_service")}</option>
								</select>
								{#if businessType === 'business_owner' || businessType === 'service_provider'}
									<input
										id="p-business"
										name="business"
										type="text"
										maxlength="255"
										bind:value={business}
										placeholder={businessType === 'service_provider' ? tFn('profile.biz_service_placeholder') : tFn("business_placeholder")}
										class="w-full bg-white/5 border border-white/10 focus:border-purple-500/50 rounded-xl px-4 py-3 text-white text-sm transition-colors outline-none placeholder:text-white/15 hover:placeholder:text-transparent focus:placeholder:text-transparent placeholder:transition-colors placeholder:duration-200"
									/>
								{:else}
									<input type="hidden" name="business" value={business} />
								{/if}
							{:else}
								<p class="text-white font-medium py-3 px-1">
									{businessType === 'business_owner' ? `🏪 ${business || tFn('profile.biz_owner')}` : businessType === 'service_provider' ? `🛠️ ${business || tFn('profile.biz_service')}` : (business === NO_BUSINESS ? tFn('profile.biz_none_short') : business || '-')}
								</p>
							{/if}
						</div>

						<!-- סטטוס משפחתי -->
						<div>
							<label
								for="p-family-status"
								class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
								>{tFn("family_status_label")}</label
							>
							{#if isEditing}
								<select
									id="p-family-status"
									name="family_status"
									bind:value={family_status}
									class="w-full bg-[#070b14] border border-white/10 focus:border-purple-500/50 rounded-xl
							       px-4 py-3 {family_status ? 'text-white' : 'text-gray-500'} text-sm transition-colors outline-none appearance-none"
								>
									<!-- אפשרות ריקה כברירת מחדל - אחרת הדפדפן מציג את "פנוי" (single_m)
									     כאילו נבחר, ויוצר תחושה שגויה של סטטוס+מגדר שהמשתמש לא בחר -->
									<option value="" disabled selected hidden
										>{tFn("choose_status")}</option
									>
									<option value="single_m"
										>{tFn("status_single_m")}</option
									>
									<option value="single_f"
										>{tFn("status_single_f")}</option
									>
									<option value="family"
										>{tFn("status_family")}</option
									>
								</select>
							{:else}
								<p class="text-white font-medium py-3 px-1">
									{family_status === "single_m"
										? tFn("status_single_m")
										: family_status === "single_f"
											? tFn("status_single_f")
											: family_status === "family"
												? tFn("status_family")
												: "-"}
								</p>
							{/if}
							<p class="text-gray-600 text-xs mt-1 px-1">
								{tFn("not_shown_public")}
							</p>
						</div>

						<!-- תאריך לידה - באותה שורה עם עסק וסטטוס -->
						<div>
							<label
								for="p-birth-day"
								class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
								>{tFn("birth_date_label")}</label
							>
							{#if isEditing}
								<div class="flex gap-1.5">
									<label for="p-birth-day" class="sr-only"
										>{tFn("profile.birth_day_sr")}</label
									>
									<select
										id="p-birth-day"
										name="birth_day"
										bind:value={birthDay}
										class="flex-1 bg-[#070b14] border border-white/10 focus:border-purple-500/50 rounded-xl px-2 py-3 text-white text-sm outline-none appearance-none text-center"
									>
										<option value=""
											>{tFn("birth_day")}</option
										>
										{#each Array.from({ length: 31 }, (_, i) => i + 1) as d}
											<option value={String(d)}
												>{d}</option
											>
										{/each}
									</select>
									<label for="p-birth-month" class="sr-only"
										>{tFn("profile.birth_month_sr")}</label
									>
									<select
										id="p-birth-month"
										name="birth_month"
										bind:value={birthMonth}
										class="flex-[1.5] bg-[#070b14] border border-white/10 focus:border-purple-500/50 rounded-xl px-2 py-3 text-white text-sm outline-none appearance-none text-center"
									>
										<option value=""
											>{tFn("birth_month")}</option
										>
										{#each tFn("months_list").split(",") as month, i}
											<option value={String(i + 1)}
												>{month}</option
											>
										{/each}
									</select>
									<label for="p-birth-year" class="sr-only"
										>{tFn("profile.birth_year_sr")}</label
									>
									<select
										id="p-birth-year"
										name="birth_year"
										bind:value={birthYear}
										class="flex-1 bg-[#070b14] border border-white/10 focus:border-purple-500/50 rounded-xl px-2 py-3 text-white text-sm outline-none appearance-none text-center"
									>
										<option value=""
											>{tFn("birth_year")}</option
										>
										{#each Array.from({ length: 100 }, (_, i) => new Date().getFullYear() - i) as y}
											<option value={String(y)}
												>{y}</option
											>
										{/each}
									</select>
								</div>
							{:else}
								<p class="text-white font-medium py-3 px-1">
									{birthDay && birthMonth && birthYear
										? `${birthDay} / ${tFn("months_list").split(",")[parseInt(birthMonth) - 1]} / ${birthYear}`
										: "-"}
								</p>
							{/if}
							<p class="text-gray-600 text-xs mt-1 px-1">
								{tFn("not_shown_public")}
							</p>
						</div>
					</div>

					<!-- סטטוס - מוצג לקהילה -->
					<div class="md:col-span-2">
						<!-- כותרת לקבוצת כפתורי סטטוס, לא לשדה יחיד - ולכן span -->
						<span
							class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
						>
							🟢 {tFn("profile.status")} <span
								class="text-purple-400 text-xs font-normal normal-case"
								>{tFn("profile.status_public_note")}</span
							>
						</span>
						{#if isEditing}
							<div class="flex flex-wrap gap-2">
								{#each statusOptions() as opt}
									<button
										type="button"
										onclick={() => (status = opt.value)}
										class="px-3 py-2 rounded-xl border text-sm font-bold transition-all cursor-pointer
										{status === opt.value
											? 'bg-purple-600/30 border-purple-500 text-white'
											: 'bg-white/5 border-white/10 text-gray-400 hover:border-purple-500/40 hover:text-white'}"
									>
										{opt.emoji}
										{opt.label}
									</button>
								{/each}
							</div>
							<input type="hidden" name="status" value={status} />
						{:else}
							<p class="text-white font-medium py-3 px-1">
								{statusOptions().find((o) => o.value === status)
									?.emoji ?? "🟢"}
								{statusOptions().find((o) => o.value === status)
									?.label ?? tFn("profile.st_default")}
							</p>
						{/if}
					</div>

					<!-- שאלת ביטחון + התראות - שורה אחת -->
					<div
						class="md:col-span-2 grid md:grid-cols-2 gap-4 items-start"
					>
						<!-- שאלת ביטחון - אופציונלי -->
						<div id="p-security">
							<label
								for="profile-security-q"
								class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
							>
								🛡️ {tFn("profile.security_q_label")} <span
									class="text-purple-400 text-xs font-normal normal-case"
									>{tFn("profile.security_q_note")}</span
								>
							</label>
							{#if isEditing}
								<select
									id="profile-security-q"
									name="security_question"
									bind:value={security_question}
									class="w-full bg-[#070b14] border border-white/10 focus:border-purple-500/50 rounded-xl px-4 py-3 text-white text-sm outline-none mb-2"
								>
									<option value="">{tFn("profile.choose_question")}</option>
									<option value="שם הרחוב שגדלת בו"
										>שם הרחוב שגדלת בו</option
									>
									<option value="שם החיה הראשונה שלך"
										>שם החיה הראשונה שלך</option
									>
									<option value="שם בית הספר היסודי שלך"
										>שם בית הספר היסודי שלך</option
									>
									<option value="עיר הולדתך"
										>עיר הולדתך</option
									>
									<option
										value="שם משפחה של אמא לפני הנישואים"
										>שם משפחה של אמא לפני הנישואים</option
									>
								</select>
								{#if security_question}
									<div class="flex gap-2">
										<input
											type="text"
											name="security_answer"
											maxlength="255"
											bind:value={security_answer}
											oninput={() => (securityAnswerConfirmed = false)}
											onkeydown={(e) => {
												if (e.key === "Enter") {
													e.preventDefault();
													confirmSecurityAnswer();
												}
											}}
											placeholder={tFn("profile.answer_placeholder")}
											class="flex-1 bg-[#070b14] border border-white/10 focus:border-purple-500/50 rounded-xl px-4 py-3 text-white text-sm outline-none placeholder-white/20"
										/>
										<button
											type="button"
											onclick={confirmSecurityAnswer}
											disabled={!security_answer.trim() || securityAnswerConfirmed}
											class="px-4 py-3 rounded-xl bg-gradient-to-r from-purple-600 to-blue-600
											       hover:from-purple-500 hover:to-blue-500 text-white text-sm font-bold
											       shadow-md transition-all whitespace-nowrap
											       disabled:opacity-40 disabled:cursor-not-allowed"
										>
											{securityAnswerConfirmed ? tFn("profile.received") : tFn("profile.confirm")}
										</button>
									</div>
									{#if securityAnswerConfirmed}
										<div class="mt-2 rounded-xl bg-green-500/10 border border-green-500/30 px-3 py-2">
											<p class="text-green-400 text-xs font-bold">
												{tFn("profile.answer_saved")}
											</p>
											<p class="text-gray-300 text-[11px] mt-1 leading-relaxed">
												{tFn("profile.second_q_tip")}
											</p>
										</div>

										<!-- שאלת ביטחון שנייה (אבטחה כפולה) -->
										<div class="mt-3">
											<label
												for="profile-security-q2"
												class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-2"
											>
												🛡️ {tFn("profile.security_q2_label")} <span
													class="text-purple-400 text-xs font-normal normal-case"
													>{tFn("profile.security_q2_note")}</span
												>
											</label>
											<select
												id="profile-security-q2"
												name="security_question_2"
												bind:value={security_question_2}
												class="w-full bg-[#070b14] border border-white/10 focus:border-purple-500/50 rounded-xl px-4 py-3 text-white text-sm outline-none mb-2"
											>
												<option value="">{tFn("profile.choose_question2")}</option>
												{#each [
													"שם הרחוב שגדלת בו",
													"שם החיה הראשונה שלך",
													"שם בית הספר היסודי שלך",
													"עיר הולדתך",
													"שם משפחה של אמא לפני הנישואים",
												].filter((q) => q !== security_question) as q}
													<option value={q}>{q}</option>
												{/each}
											</select>
											{#if security_question_2}
												<div class="flex gap-2">
													<input
														type="text"
														name="security_answer_2"
														maxlength="255"
														bind:value={security_answer_2}
														oninput={() => (securityAnswer2Confirmed = false)}
														onkeydown={(e) => {
															if (e.key === "Enter") {
																e.preventDefault();
																confirmSecurityAnswer2();
															}
														}}
														placeholder={tFn("profile.answer_placeholder")}
														class="flex-1 bg-[#070b14] border border-white/10 focus:border-purple-500/50 rounded-xl px-4 py-3 text-white text-sm outline-none placeholder-white/20"
													/>
													<button
														type="button"
														onclick={confirmSecurityAnswer2}
														disabled={!security_answer_2.trim() || securityAnswer2Confirmed}
														class="px-4 py-3 rounded-xl bg-gradient-to-r from-purple-600 to-blue-600
														       hover:from-purple-500 hover:to-blue-500 text-white text-sm font-bold
														       shadow-md transition-all whitespace-nowrap
														       disabled:opacity-40 disabled:cursor-not-allowed"
													>
														{securityAnswer2Confirmed ? tFn("profile.received") : tFn("profile.confirm")}
													</button>
												</div>
												{#if securityAnswer2Confirmed}
													<div class="mt-2 rounded-xl bg-green-500/10 border border-green-500/30 px-3 py-2">
														<p class="text-green-400 text-xs font-bold">
															{tFn("profile.answer2_saved")}
														</p>
													</div>
												{/if}
											{/if}
										</div>
									{/if}
								{/if}
							{:else}
								<p class="text-white font-medium py-3 px-1">
									{security_question || "-"}
								</p>
								{#if security_question_2}
									<p class="text-white/80 font-medium py-1 px-1 text-sm">
										+ {security_question_2}
									</p>
								{/if}
							{/if}
							<p class="text-gray-400 text-sm mt-1 px-1">
								{tFn("profile.security_use_note")}
							</p>
						</div>

						<!-- התראות -->
						<div>
							<p
								class="block text-xs text-gray-400 font-bold uppercase tracking-wider mb-3"
							>
								{tFn("notifications_label")}
							</p>
							{#if isEditing}
								<label
									class="flex items-center gap-3 cursor-pointer group"
								>
									<div class="relative" dir="ltr">
										<input
											type="checkbox"
											bind:checked={notifications}
											id="notifications-toggle"
											role="switch"
											aria-checked={notifications}
											class="sr-only peer"
											onchange={(e) =>
												handleNotificationsToggle(
													(
														e.target as HTMLInputElement
													).checked,
												)}
										/>
										<div
											class="w-12 h-7 bg-gray-700 rounded-full peer-checked:bg-green-500
								            transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5
								            after:bg-white after:rounded-full after:h-6 after:w-6 after:transition-all
								            peer-checked:after:translate-x-5 shadow-inner"
										></div>
									</div>
									<span
										class="text-sm transition-colors {notifications
											? 'text-green-400 font-bold'
											: 'text-gray-500'}"
									>
										{notifications ? tFn("profile.notif_agree") : tFn("profile.notif_disagree")}
									</span>
								</label>
								<input
									type="hidden"
									name="notifications"
									value={notifications ? "true" : "false"}
								/>
							{:else}
								<p
									class="text-white font-medium py-1 px-1 flex items-center gap-2"
								>
									{#if notifications}
										<span class="text-green-400">✅</span>
										{tFn("notifications_yes")}
									{:else}
										<span class="text-gray-500">❌</span>
										{tFn("notifications_no")}
									{/if}
								</p>
							{/if}
						</div>
					</div>
					<!-- סוף grid שאלת ביטחון + התראות -->
				</div>

				{#if isEditing}
					<div class="mt-2 flex flex-col gap-3 items-end">
						<label
							bind:this={termsLabelEl}
							class="flex items-center gap-3 cursor-pointer {termsAttention
								? 'terms-attention'
								: ''}"
						>
							<input
								type="checkbox"
								bind:checked={termsAccepted}
								onchange={() => {
									if (termsAccepted) {
										showTermsError = false;
										try {
											localStorage.setItem(
												"terms_accepted",
												"1",
											);
										} catch {}
									}
								}}
								class="w-4 h-4 accent-purple-500 cursor-pointer flex-shrink-0"
							/>
							<span class="text-sm text-gray-300">
								{tFn("terms_agree_prefix")}
								<a
									href="/about/legal"
									target="_blank"
									class="text-purple-400 hover:underline"
									>{tFn("profile.terms_link")}</a
								>
								{tFn("terms_agree_suffix")}
							</span>
						</label>
						{#if showTermsError}
							<p class="text-red-400 text-sm font-bold">
								{tFn("profile.terms_error")}
							</p>
						{/if}
						{#if saveFeedback || (form?.error && !saveFormErrorHidden)}
							<p bind:this={saveFeedbackEl} role="alert" class="text-red-400 text-sm font-bold">
								{saveFeedback || form?.error}
							</p>
						{/if}
						<button
							type="submit"
							disabled={profileSaving}
							onclick={(e) => {
								if (!termsAccepted) {
									e.preventDefault();
									showTermsError = true;
									flashTermsAttention();
									return;
								}
								// בדיקת שדות משלנו (הטופס novalidate): שם חסר, אימייל לא תקין וכו'
								const fieldCheck = checkForm(profileFormEl);
								if (fieldCheck.problems.length) {
									e.preventDefault();
									showSaveHint(fieldCheck.summary, null, fieldCheck.first);
									return;
								}
								if (!city) {
									e.preventDefault();
									showSaveHint(tFn("profile.alert_city"), "p-city");
									return;
								}
								// שכונה נדרשת רק אם קיימות שכונות ברשימה לעיר זו -
								// אלא אם המשתמש דיווח על מיקום שאינו ברשימה (אז מותר לשמור והבקשה תישלח למנהל)
								if (!cityWithoutNeighborhoods && !neighborhood && !customLocation.trim()) {
									e.preventDefault();
									showSaveHint(tFn("profile.alert_neighborhood"), "p-neighborhood");
									return;
								}
							}}
							class="bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500
						       text-white font-black px-8 py-3 rounded-2xl shadow-xl text-sm transition-all hover:-translate-y-0.5
						       cursor-pointer"
						>
							{tFn("save_changes")}
						</button>
					</div>
				{/if}
			</form>
		{/if}

		<!-- הסטטוס שלי בלוח פנויים - מוצג רק למי שכבר פרסם כרטיס פנוי/פנויה -->
		{#if hasSinglesCard}
			<div class="mt-4">
				{@render singlesStatusCard('profile')}
			</div>
		{/if}

		<!-- התראות SMS לנייד - רק למנהלים ולרכזי שכונות (רק להם הבאקאנד שולח) -->
		{#if isUserAdmin || isCoordinatorUser}
			<div
				class="mt-4 rounded-2xl border border-white/10 bg-white/[0.03] p-4 md:p-5"
				dir="rtl"
			>
				<div class="flex items-center justify-between gap-3 flex-wrap">
					<h3 class="text-base font-black text-white">
						{tFn("profile.sms_title")}
					</h3>
					<label class="flex items-center gap-3 cursor-pointer">
						<div class="relative" dir="ltr">
							<input
								type="checkbox"
								role="switch"
								class="sr-only peer"
								aria-checked={smsEnabled}
								checked={smsEnabled}
								onchange={(e) => {
									smsEnabled = (e.target as HTMLInputElement).checked;
									saveSmsPrefs();
								}}
							/>
							<div
								class="w-12 h-7 bg-gray-700 rounded-full peer-checked:bg-green-500
								transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5
								after:bg-white after:rounded-full after:h-6 after:w-6 after:transition-all
								peer-checked:after:translate-x-5 shadow-inner"
							></div>
						</div>
						<span
							class="text-sm {smsEnabled
								? 'text-green-400 font-bold'
								: 'text-gray-500'}"
						>
							{smsEnabled ? tFn("profile.sms_master_on") : tFn("profile.sms_master_off")}
						</span>
					</label>
				</div>

				<p class="text-gray-400 text-sm mt-2">{tFn("profile.sms_intro")}</p>

				{#if !hasMobileForSms}
					<p class="text-amber-300 text-sm mt-2 font-bold">
						{tFn("profile.sms_no_phone")}
					</p>
				{/if}

				{#if smsEnabled}
					<p class="text-xs text-gray-400 font-bold uppercase tracking-wider mt-4 mb-2">
						{tFn("profile.sms_groups_label")}
					</p>
					<div class="grid grid-cols-1 md:grid-cols-2 gap-2">
						{#each SMS_GROUPS as g (g)}
							<label
								class="flex items-center gap-2 cursor-pointer rounded-xl px-3 py-2 border transition-colors {smsGroups.includes(g)
									? 'border-green-500/40 bg-green-500/10 text-white'
									: 'border-white/10 text-gray-400 hover:bg-white/5'}"
							>
								<input
									type="checkbox"
									class="accent-green-500 w-4 h-4 flex-shrink-0"
									checked={smsGroups.includes(g)}
									onchange={(e) =>
										toggleSmsGroup(g, (e.target as HTMLInputElement).checked)}
								/>
								<span class="text-sm">{tFn(`profile.sms_group_${g}`)}</span>
							</label>
						{/each}
					</div>
					{#if smsGroups.length === 0}
						<p class="text-amber-300 text-sm mt-2">
							{tFn("profile.sms_none_selected")}
						</p>
					{/if}
				{/if}

				<div class="min-h-6 mt-3 text-sm font-bold" aria-live="polite">
					{#if smsSaveState === "saving"}
						<span class="text-gray-400">…</span>
					{:else if smsSaveState === "saved"}
						<span class="text-emerald-400">{tFn("profile.sms_saved")}</span>
					{:else if smsSaveState === "error"}
						<span class="text-red-400">{tFn("profile.sms_save_error")}</span>
					{/if}
				</div>
			</div>
		{/if}
	</div>

	<!-- ===== קומה 6: כתוב למערכת ===== -->
	<div
		id="sec-feedback"
		class="relative bg-[#0f172a] rounded-3xl border border-white/10 p-4 md:p-6 shadow-xl mb-2 overflow-hidden
	            before:absolute before:inset-x-0 before:top-0 before:h-24 before:rounded-t-3xl
	            before:bg-gradient-to-b before:from-white/8 before:to-transparent
	            before:transition-all before:duration-300 before:pointer-events-none
	            hover:before:from-white/18 {mobileTab !== 'feedback'
			? 'hidden md:block'
			: ''}"
	>
		<div
			class="relative flex items-center justify-between cursor-pointer select-none -mx-4 px-4 -mt-4 pt-3 md:-mx-6 md:px-6 md:-mt-6 md:pt-4 min-h-14 {showFeedback
				? 'pb-4 mb-4'
				: 'pb-4'}"
			onclick={() => {
				showFeedback = !showFeedback;
			}}
			onmouseenter={() => {
				secTipShow = true;
				secTipIsOpen = showFeedback;
			}}
			onmouseleave={() => (secTipShow = false)}
			onmousemove={(e) => handleSecMouseMove(e, showFeedback)}
			role="button"
			tabindex={0}
			onkeydown={(e) => {
				if (e.key === "Enter" || e.key === " ")
					showFeedback = !showFeedback;
			}}
		>
			<h2 class="text-xl font-black text-white flex items-center gap-2">
				{tFn("profile.tab_feedback")}
			</h2>
			<svg
				class="w-4 h-4 text-yellow-400 transition-transform duration-300 flex-shrink-0 {showFeedback
					? 'rotate-180'
					: ''}"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2.5"
				stroke-linecap="round"
				stroke-linejoin="round"
				><polyline points="6 9 12 15 18 9" /></svg
			>
		</div>

		{#if showFeedback}
			<p class="relative text-gray-400 text-sm mb-5">
				{tFn("profile.feedback_intro")}
			</p>

			{#if form?.feedbackSuccess}
				<div
					class="relative bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-4 text-emerald-400 text-sm font-bold text-center"
				>
					{tFn("profile.feedback_success")}
				</div>
			{:else}
				<form
					method="POST"
					action="?/sendFeedback"
					novalidate
					use:enhance={forgiving(({ formData, cancel }) => {
						feedbackLocalError = "";
						if (String(formData.get("feedback_text") ?? "").trim().length < 5) {
							feedbackLocalError = "אנא כתוב הודעה של לפחות 5 תווים";
							cancel();
							void tick().then(() => revealFeedback(feedbackErrorEl, document.querySelector<HTMLElement>('textarea[name="feedback_text"]')));
							return;
						}
						feedbackSending = true;
						return async ({ update }) => {
							feedbackSending = false;
							await update();
							if (form?.feedbackError) {
								await tick();
								revealFeedback(feedbackErrorEl, null);
							}
						};
					}, { onError: (msg) => { feedbackLocalError = msg; feedbackSending = false; void tick().then(() => revealFeedback(feedbackErrorEl, null)); } })}
					class="relative flex flex-col gap-4"
				>
					<textarea
						name="feedback_text"
						rows="5"
						placeholder={tFn("profile.feedback_placeholder")}
						class="w-full bg-[#1e293b] border border-white/10 rounded-2xl px-4 py-3 text-white text-sm
					       placeholder:text-gray-600 focus:outline-none focus:border-purple-500/50 resize-none
					       transition-colors"
						required
						minlength="5"
					></textarea>
					{#if feedbackLocalError || form?.feedbackError}
						<p bind:this={feedbackErrorEl} role="alert" class="text-red-400 text-xs">{feedbackLocalError || form?.feedbackError}</p>
					{/if}
					<button
						type="submit"
						disabled={feedbackSending}
						class="self-end bg-gradient-to-l from-purple-600 to-blue-600 hover:from-purple-500 hover:to-blue-500
					       text-white font-bold text-sm px-6 py-2.5 rounded-full transition-all shadow-lg"
					>
						{tFn("profile.feedback_send")}
					</button>
				</form>
			{/if}
		{/if}
	</div>


</div>

<!-- חזרה לראש העמוד -->
<div class="dense-zone px-4 pb-8 text-right">
	<button
		type="button"
		onclick={() => typeof window !== 'undefined' && window.scrollTo({ top: 0, behavior: 'smooth' })}
		class="text-sm text-gray-500 hover:text-white transition-colors cursor-pointer"
	>
		{tFn("profile.back_to_top")}
	</button>
</div>

{#if showRingTooltip}
	<div
		class="fixed z-[9999] pointer-events-none"
		style="left: {ringTipX}px; top: {ringTipY}px;"
	>
		<div
			class="bg-[#1e293b]/95 backdrop-blur-sm border border-white/10 shadow-2xl
		            rounded-xl px-3 py-2 text-center max-w-[200px]"
		>
			<div class="text-xs font-black mb-1" style="color: {ringColor}">
				{tFn("profile.pct_done", { n: profileCompletion })}
			</div>
			<div class="text-white text-xs leading-snug">
				{#if profileCompletion >= 100}
					{tFn("profile.edit_profile")}
				{:else if profileCompletion === 0}
					{tFn("profile.signup_tip")}
				{:else if nextTipKey === "tip_security"}
					{tFn("profile.tip_security_full")}
					{#if securityFieldsRemaining > 0}
						<div class="text-orange-300 text-[10px] mt-0.5">
							{tFn("profile.security_fields_left", { n: securityFieldsRemaining })}
						</div>
					{/if}
				{:else}
					{tFn(nextTipKey)}
				{/if}
			</div>
		</div>
	</div>
{/if}

<!-- מודל שליפת תמונה מפייסבוק -->
{#if showSocialPhotoModal}
	<div
		class="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-sm"
		onclick={() => (showSocialPhotoModal = null)}
		role="presentation"
	>
		<div
			class="bg-[#0f172a] border border-white/10 rounded-2xl p-6 w-full max-w-sm mx-4 shadow-2xl"
			onclick={(e) => e.stopPropagation()}
			role="presentation"
		>
			<div class="flex items-center gap-3 mb-4">
				<img
					src="https://www.facebook.com/favicon.ico"
					class="w-6 h-6"
					alt="Facebook"
				/>
				<h3 class="text-white font-bold text-lg">
					{tFn("profile.fb_photo_title")}
				</h3>
			</div>

			<p class="text-gray-400 text-sm mb-4">
				{tFn("profile.fb_photo_hint")}
			</p>

			<input
				type="text"
				bind:value={socialPhotoInput}
				placeholder={tFn("profile.fb_photo_placeholder")}
				class="w-full bg-white/5 border border-white/10 focus:border-purple-500/50 rounded-xl
				       px-4 py-3 text-white text-sm placeholder-gray-500 outline-none transition-colors mb-3"
				onkeydown={(e) => e.key === "Enter" && fetchSocialPhoto()}
			/>

			{#if socialPhotoError}
				<p class="text-red-400 text-xs mb-3">{socialPhotoError}</p>
			{/if}

			<div class="flex gap-2">
				<button
					type="button"
					onclick={fetchSocialPhoto}
					disabled={!socialPhotoInput.trim() || socialPhotoLoading}
					class="flex-1 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-purple-600
					       hover:from-blue-500 hover:to-purple-500 text-white text-sm font-bold
					       transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
				>
					{#if socialPhotoLoading}
						<span
							class="inline-block w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"
						></span>
					{:else}
						{tFn("profile.load_photo")}
					{/if}
				</button>
				<button
					type="button"
					onclick={() => (showSocialPhotoModal = null)}
					class="px-4 py-2.5 rounded-xl border border-white/10 text-gray-400 hover:text-white
					       hover:border-white/20 text-sm transition-all cursor-pointer"
				>
					{tFn("profile.cancel")}
				</button>
			</div>
		</div>
	</div>
{/if}

<!-- ===== מודל חיתוך תמונה ===== -->
{#if showCrop}
	<div
		class="fixed inset-0 z-[10000] flex items-center justify-center bg-black/75 backdrop-blur-sm"
		role="presentation"
	>
		<div
			class="bg-[#0f172a] border border-white/10 rounded-2xl p-6 w-full max-w-sm mx-4 shadow-2xl flex flex-col items-center gap-4"
		>
			<h3 class="text-white font-black text-lg">{tFn("profile.crop_title")}</h3>
			<p class="text-gray-400 text-xs text-center">
				{tFn("profile.crop_hint")}
			</p>

			<!-- אזור חיתוך -->
			<div
				class="relative overflow-hidden rounded-full border-2 border-purple-500/50 cursor-grab active:cursor-grabbing select-none touch-none"
				style="width: {CROP_VP}px; height: {CROP_VP}px;"
				use:cropInteraction
			>
				{#if cropSrc}
					<img
						src={cropSrc}
						alt={tFn("profile.crop_alt")}
						onload={onCropLoad}
						draggable="false"
						style="
							position: absolute;
							width: {cropNatW * cropScale}px;
							height: {cropNatH * cropScale}px;
							left: {CROP_VP / 2 + cropOffsetX - (cropNatW * cropScale) / 2}px;
							top:  {CROP_VP / 2 + cropOffsetY - (cropNatH * cropScale) / 2}px;
							pointer-events: none;
							user-select: none;
						"
					/>
				{/if}
				<!-- עיגול הנחיה -->
				<div
					class="absolute inset-0 rounded-full ring-2 ring-purple-500/30 pointer-events-none"
				></div>
			</div>

			<div class="flex gap-3 w-full">
				<button
					type="button"
					onclick={confirmCrop}
					class="flex-1 py-3 rounded-xl bg-gradient-to-r from-purple-600 to-blue-600
					       hover:from-purple-500 hover:to-blue-500 text-white font-bold transition-all cursor-pointer"
				>
					{tFn("profile.crop_confirm")}
				</button>
				<button
					type="button"
					onclick={() => {
						showCrop = false;
						cropSrc = "";
					}}
					class="px-5 py-3 rounded-xl border border-white/10 text-gray-400 hover:text-white
					       hover:border-white/20 transition-all cursor-pointer"
				>
					{tFn("profile.cancel")}
				</button>
			</div>
		</div>
	</div>
{/if}

{#if secTipShow}
	<div
		class="fixed z-[9999] pointer-events-none"
		style="left: {secTipX + 14}px; top: {secTipY + 14}px;"
	>
		<div
			class="bg-gray-900/95 backdrop-blur-sm
		            text-white text-xs font-bold px-3 py-1.5 rounded-lg shadow-xl
		            border border-white/10 whitespace-nowrap"
		>
			{secTipIsOpen ? tFn("profile.scroll_up") : tFn("profile.scroll_down")}
		</div>
	</div>
{/if}

<!-- מודל מחיקה לצמיתות: שער דו-שלבי עם שאלת האבטחה שהוגדרה בפרופיל -->
{#if permDeleteTarget}
	<div class="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
		role="button" tabindex="-1" onclick={closePermDelete} onkeydown={(e) => e.key === 'Escape' && closePermDelete()}>
		<div class="w-full max-w-sm bg-[#0f172a] border border-red-500/30 rounded-2xl shadow-2xl p-5"
			role="dialog" aria-modal="true" tabindex="-1"
			onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
			<h3 class="text-white font-black text-lg mb-1 flex items-center gap-2">{tFn("profile.pd_title")}</h3>
			<p class="text-gray-300 text-sm mb-1">
				{tFn("profile.pd_body_prefix")} <span class="font-bold text-white">"{permDeleteTarget.label}"</span> {tFn("profile.pd_body_suffix")}
			</p>
			<p class="text-amber-300/80 text-xs mb-3">
				{tFn("profile.pd_keep_hint")}
			</p>

			{#if security_question}
				<label class="block text-xs font-bold text-gray-300 mb-1" for="permDelAnswer">
					{tFn("profile.pd_answer_label")}
				</label>
				<p class="text-sky-200 text-sm font-bold mb-1.5">{security_question}</p>
				<input
					id="permDelAnswer"
					type="text"
					bind:value={permDeleteAnswer}
					autocomplete="off"
					placeholder={tFn("profile.pd_answer_ph")}
					class="w-full bg-[#0a0f1a] border border-white/15 focus:border-red-500/60 rounded-lg text-white text-sm px-3 py-2 mb-2 outline-none"
				/>
			{:else}
				<p class="text-gray-400 text-xs mb-3">{tFn("profile.pd_no_question")}</p>
			{/if}

			{#if permDeleteError}
				<p class="text-red-400 text-xs font-bold mb-2">⚠️ {permDeleteError}</p>
			{/if}

			<div class="flex items-center justify-end gap-2 mt-1">
				<button type="button" onclick={closePermDelete} disabled={permDeleteBusy}
					class="text-sm font-bold text-gray-300 hover:text-white px-3 py-2 disabled:opacity-50">{tFn("profile.pd_cancel")}</button>
				<button type="button" onclick={confirmPermDelete} disabled={permDeleteBusy}
					class="text-sm font-bold text-white bg-red-600 hover:bg-red-500 disabled:opacity-50 rounded-lg px-4 py-2 transition-all">
					{permDeleteBusy ? tFn('profile.pd_deleting') : tFn('profile.pd_confirm')}
				</button>
			</div>
		</div>
	</div>
{/if}

<!-- מודל העברת נכס במתנה למשתמש אחר (לפי אימייל/טלפון של משתמש רשום) -->
{#if transferTarget}
	<div class="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
		role="button" tabindex="-1" onclick={closeTransfer} onkeydown={(e) => e.key === 'Escape' && closeTransfer()}>
		<div class="w-full max-w-sm bg-[#0f172a] border border-purple-500/30 rounded-2xl shadow-2xl p-5"
			role="dialog" aria-modal="true" tabindex="-1"
			onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
			{#if transferSuccessName}
				<h3 class="text-white font-black text-lg mb-2 flex items-center gap-2">🎁 {tFn(isAdTransfer ? "profile.transfer_ad_done_title" : "profile.transfer_done_title")}</h3>
				<p class="text-gray-300 text-sm mb-4">
					{tFn(isAdTransfer ? "profile.transfer_ad_body_prefix" : "profile.transfer_done_prefix")} <span class="font-bold text-white">"{transferTarget.label}"</span> {tFn(isAdTransfer ? "profile.transfer_ad_done_to" : "profile.transfer_done_to")} <span class="font-bold text-purple-300">{transferSuccessName}</span>.
				</p>
				<div class="flex justify-end">
					<button type="button" onclick={() => (transferTarget = null)}
						class="text-sm font-bold text-white bg-purple-600 hover:bg-purple-500 rounded-lg px-4 py-2 transition-all">{tFn("profile.transfer_close")}</button>
				</div>
			{:else}
				<h3 class="text-white font-black text-lg mb-1 flex items-center gap-2">🎁 {tFn(isAdTransfer ? "profile.transfer_ad_heading" : "profile.transfer_title")}</h3>
				<p class="text-gray-300 text-sm mb-1">
					{tFn(isAdTransfer ? "profile.transfer_ad_body_prefix" : "profile.transfer_body_prefix")} <span class="font-bold text-white">"{transferTarget.label}"</span> {tFn(isAdTransfer ? "profile.transfer_ad_body_suffix" : "profile.transfer_body_suffix")}
				</p>
				<p class="text-amber-300/80 text-xs mb-3">{tFn(isAdTransfer ? "profile.transfer_ad_hint" : "profile.transfer_hint")}</p>

				<label class="block text-xs font-bold text-gray-300 mb-1" for="transferRecipient">
					{tFn("profile.transfer_recipient_label")}
				</label>
				<input
					id="transferRecipient"
					type="text"
					bind:value={transferRecipient}
					autocomplete="off"
					placeholder={tFn("profile.transfer_recipient_ph")}
					class="w-full bg-[#0a0f1a] border border-white/15 focus:border-purple-500/60 rounded-lg text-white text-sm px-3 py-2 mb-2 outline-none"
					onkeydown={(e) => e.key === 'Enter' && confirmTransfer()}
				/>

				{#if transferError}
					<p class="text-red-400 text-xs font-bold mb-2">⚠️ {transferError}</p>
				{/if}

				<div class="flex items-center justify-end gap-2 mt-1">
					<button type="button" onclick={closeTransfer} disabled={transferBusy}
						class="text-sm font-bold text-gray-300 hover:text-white px-3 py-2 disabled:opacity-50">{tFn("profile.transfer_cancel")}</button>
					<button type="button" onclick={confirmTransfer} disabled={transferBusy}
						class="text-sm font-bold text-white bg-purple-600 hover:bg-purple-500 disabled:opacity-50 rounded-lg px-4 py-2 transition-all">
						{transferBusy ? tFn('profile.transfer_sending') : tFn('profile.transfer_confirm')}
					</button>
				</div>
			{/if}
		</div>
	</div>
{/if}

<!-- שגיאת שמירת סטטוס זמינות - כשל בשמירה לא נשאר בלתי-נראה -->
{#if statusSaveError}
	<div class="fixed bottom-6 left-1/2 z-[100] w-max max-w-xs md:max-w-sm loc-toast" role="status" aria-live="polite">
		<div class="rounded-2xl bg-gray-900 border border-red-500/50 shadow-2xl px-5 py-3.5 flex items-center gap-3">
			<span class="text-xl leading-none flex-shrink-0">⚠️</span>
			<p class="flex-1 min-w-0 text-sm text-red-200 font-bold leading-snug">{tFn("profile.status_save_error")}</p>
		</div>
	</div>
{/if}

<!-- בקשת מיקום נקלטה - טוסט קטן שנעלם לבד אחרי 4 שניות (במקום הודעה בתיבת ההודעות) -->
{#if locationNotice?.kind === "ok"}
	<div
		class="fixed bottom-6 left-1/2 z-[100] w-max max-w-xs md:max-w-sm loc-toast"
		role="status"
		aria-live="polite"
	>
		<div class="rounded-2xl bg-gray-900 border border-emerald-500/50 shadow-2xl px-5 py-3.5 flex items-start gap-3">
			<span class="text-xl leading-none flex-shrink-0">📍</span>
			<div class="flex-1 min-w-0 text-sm">
				<p class="text-emerald-300 font-black leading-snug">{tFn("profile.loc_ok_title")}</p>
				<p class="text-gray-300 text-xs mt-0.5 leading-relaxed">
					{tFn("profile.loc_ok_body", { name: locationNotice.text })}
				</p>
			</div>
		</div>
	</div>
{/if}

<!-- אישור שמירת פרופיל - טוסט צף, כי ההודעה שבתוך הטופס נעלמת יחד איתו כשהעריכה נסגרת -->
{#if saveSuccess}
	<div
		class="fixed bottom-6 left-1/2 z-[100] w-max max-w-xs md:max-w-sm loc-toast"
		role="status"
		aria-live="polite"
	>
		<div class="rounded-2xl bg-gray-900 border border-emerald-500/50 shadow-2xl px-5 py-3.5 flex items-center gap-3">
			<span class="text-xl leading-none flex-shrink-0">✅</span>
			<p class="text-emerald-300 font-black leading-snug text-sm">
				{tFn("profile_updated")}
			</p>
		</div>
	</div>
{/if}

<style>
	/* קיצורי הניהול ב"הפרסומות שלי" - כפתורים קטנים זה לצד זה, נשברים לשורה בנייד */
	.ad-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 0.35rem;
		flex-shrink: 0;
	}
	.ad-actions form {
		display: contents;
	}
	.ad-btn {
		font: inherit;
		font-weight: 800;
		font-size: 0.7rem;
		line-height: 1.2;
		border-radius: 0.5rem;
		padding: 0.35rem 0.55rem;
		cursor: pointer;
		text-decoration: none;
		white-space: nowrap;
		border: 1px solid transparent;
		transition: background 0.2s;
	}
	.ad-btn:disabled {
		opacity: 0.6;
		cursor: wait;
	}
	.ad-btn.ok {
		background: rgba(34, 197, 94, 0.18);
		border-color: rgba(34, 197, 94, 0.45);
		color: #86efac;
	}
	.ad-btn.ok:hover {
		background: rgba(34, 197, 94, 0.32);
	}
	.ad-btn.gift {
		background: rgba(168, 85, 247, 0.16);
		border-color: rgba(168, 85, 247, 0.45);
		color: #d8b4fe;
	}
	.ad-btn.gift:hover {
		background: rgba(168, 85, 247, 0.3);
	}
	.ad-btn.ghost {
		background: rgba(255, 255, 255, 0.06);
		border-color: rgba(255, 255, 255, 0.15);
		color: #e2e8f0;
	}
	.ad-btn.ghost:hover {
		background: rgba(255, 255, 255, 0.14);
	}
	.ad-btn.danger {
		background: rgba(239, 68, 68, 0.12);
		border-color: rgba(239, 68, 68, 0.4);
		color: #fca5a5;
	}
	.ad-btn.danger:hover {
		background: rgba(239, 68, 68, 0.26);
	}
	/* השורה עוטפת תמיד: סטטוס + כותרת למעלה, כל הכפתורים (כולל 🌐) בשורה משלהם */
	.ad-row {
		flex-wrap: wrap;
	}
	.ad-actions {
		width: 100%;
		justify-content: flex-start;
	}

	/* טוסט "בקשתך נקלטה" - עולה מלמטה, ונמוג לקראת ההיעלמות האוטומטית (4 שניות) */
	@keyframes locToastInOut {
		0% {
			opacity: 0;
			transform: translate(-50%, 12px);
		}
		8%, 88% {
			opacity: 1;
			transform: translate(-50%, 0);
		}
		100% {
			opacity: 0;
			transform: translate(-50%, 6px);
		}
	}
	.loc-toast {
		animation: locToastInOut 4s ease-out forwards;
	}

	@keyframes customLocGlow {
		0%, 100% {
			box-shadow: 0 0 0 0 rgba(250, 204, 21, 0.0);
		}
		50% {
			box-shadow: 0 0 14px 1px rgba(250, 204, 21, 0.22);
		}
	}
	.custom-loc-glow:not(:focus) {
		animation: customLocGlow 2.8s ease-in-out infinite;
	}

	/* הדגשת שורת תנאי השימוש כשמנסים לשמור בלי לסמן - גדלה הלוך ושוב פעמיים (2 שניות) */
	@keyframes termsAttentionScale {
		0%,
		100% {
			transform: scale(1);
		}
		25%,
		75% {
			transform: scale(1.14);
		}
		50% {
			transform: scale(1.03);
		}
	}
	/* זוהר צהוב על הכיתוב - text-shadow עובר בירושה גם לקישור שבפנים */
	@keyframes termsTextGlow {
		0%,
		100% {
			text-shadow: 0 0 0 rgba(253, 224, 71, 0);
		}
		25%,
		75% {
			text-shadow:
				0 0 14px rgba(253, 224, 71, 0.95),
				0 0 4px rgba(253, 224, 71, 0.7);
		}
	}
	.terms-attention {
		animation: termsAttentionScale 1s ease-in-out 2;
		transform-origin: center;
	}
	.terms-attention span {
		animation: termsTextGlow 1s ease-in-out 2;
		color: #fde047;
	}

	/* היבהוב קצר לשדה שצריך השלמה - מופעל כשהמשתמש לוחץ על מעגל הפרופיל */
	@keyframes fieldFlash {
		0% {
			box-shadow: 0 0 0 0 rgba(168, 85, 247, 0);
			background-color: transparent;
		}
		25% {
			box-shadow:
				0 0 0 4px rgba(168, 85, 247, 0.5),
				0 0 26px 8px rgba(168, 85, 247, 0.45);
			background-color: rgba(168, 85, 247, 0.14);
		}
		60% {
			box-shadow:
				0 0 0 3px rgba(168, 85, 247, 0.35),
				0 0 18px 6px rgba(168, 85, 247, 0.3);
			background-color: rgba(168, 85, 247, 0.08);
		}
		100% {
			box-shadow: 0 0 0 0 rgba(168, 85, 247, 0);
			background-color: transparent;
		}
	}
	:global(.field-flash) {
		animation: fieldFlash 1.2s ease-out;
		border-radius: 14px;
	}

	/* הבהוב קצר על מקטע שלם שגללנו אליו דרך קיצור דרך */
	@keyframes sectionFlash {
		0% {
			box-shadow: 0 0 0 0 rgba(139, 92, 246, 0);
		}
		30% {
			box-shadow:
				0 0 0 3px rgba(139, 92, 246, 0.55),
				0 0 34px 8px rgba(139, 92, 246, 0.4);
		}
		100% {
			box-shadow: 0 0 0 0 rgba(139, 92, 246, 0);
		}
	}
	:global(.section-flash) {
		animation: sectionFlash 1.5s ease-out;
	}

	/* כפתור "הירשם" — זוהר קצר למשיכת עין בפעם הראשונה, ואז נרגע */
	@keyframes registerGlow {
		0%, 100% {
			box-shadow: 0 0 0 0 rgba(168, 85, 247, 0);
			border-color: rgba(255, 255, 255, 0.15);
		}
		50% {
			box-shadow:
				0 0 0 3px rgba(168, 85, 247, 0.45),
				0 0 24px 6px rgba(168, 85, 247, 0.6);
			border-color: rgba(168, 85, 247, 0.9);
		}
	}
	.register-glow:not(:hover) {
		animation: registerGlow 1.5s ease-in-out 3;
	}
	/* מדבקת "שדרג את כרטיסך" - מוטה, ומנענעת קלות כל כמה שניות כדי למשוך את העין */
	.upgrade-sticker {
		transform: rotate(-6deg);
		animation: sticker-wiggle 4s ease-in-out infinite;
		transition: transform 0.15s;
	}
	.upgrade-sticker:hover { animation: none; transform: rotate(0deg) scale(1.05); }
	@keyframes sticker-wiggle {
		0%, 88%, 100% { transform: rotate(-6deg); }
		92% { transform: rotate(-1deg) scale(1.06); }
		96% { transform: rotate(-10deg) scale(1.06); }
	}
	@media (prefers-reduced-motion: reduce) {
		.upgrade-sticker { animation: none; }
	}
</style>
