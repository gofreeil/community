<script lang="ts">
	import { enhance } from '$app/forms';
	import { signIn } from '@auth/sveltekit/client';
	import { tick, untrack } from 'svelte';
	import { get } from 'svelte/store';
	import { t, locale } from 'svelte-i18n';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import InAppBrowserNotice from '$lib/components/InAppBrowserNotice.svelte';
	import MatchmakerJoinBanner from '$lib/components/MatchmakerJoinBanner.svelte';
	import { rememberReturn, peekReturn, safeReturnPath } from '$lib/postAuthReturn';
	import { forgiving } from '$lib/forgivingEnhance';
	import { checkForm, revealFeedback } from '$lib/formCheck';

	let { form } = $props();
	// השרת מוסיף ל-form גם "taken" (מה כבר תפוס) ו-"field" (איזה שדה לתקן); הטיפוס שנגזר מהפעולות לא כולל אותם
	const takenKind = $derived((form as { taken?: string } | null)?.taken);

	// שם משתמש ואימייל ב-bind:value ולא value={form?.…}: בדף שעובר SSR, שדה עם value={…} מאבד בהידרציה
	// את מטמון הערך, והרינדור הבא (isLoading בלחיצה, הודעת שגיאה) כותב את form?.… חזרה לשדה ומוחק את
	// מה שהוקלד - גם כשהשליחה נכשלה ברשת. (defaultValue לא מתאים כאן: ה-SSR של Svelte 5.51 משמיט אותו.)
	// ערך התחלתי מ-form (מוצג גם בלי JS אחרי כשל), ואחרי תשובת שרת - מה שהשרת החזיר (לפעמים מנוקה).
	let username = $state(untrack(() => form?.username ?? ''));
	let email = $state(untrack(() => form?.email ?? ''));
	$effect.pre(() => {
		const f = form as { username?: string; email?: string } | null;
		if (typeof f?.username === 'string') username = f.username;
		if (typeof f?.email === 'string') email = f.email;
	});

	// שמות קצרים לשדות בהודעת "חסר למלא" (התוויות בטופס מוצגות בשפת הממשק)
	const FIELD_LABELS: Record<string, string> = {
		username: 'שם משתמש',
		email: 'אימייל',
		password: 'סיסמה',
		confirmPassword: 'אימות סיסמה',
	};
	let formEl = $state<HTMLFormElement | null>(null);
	/** מציע שם פנוי: ממלא את שדה שם המשתמש ומתמקד בו */
	function suggestUsername(base: string) {
		username = `${base}2`;
		document.getElementById('username')?.focus();
	}

	// יעד חזרה (למשל "בקשה להיות שדכן"): נשמר בדפדפן כי טופס ההרשמה (?/register)
	// מחליף את ה-URL, ושאר התחנות בדרך (אשף, אימות מייל) לא רואות אותו. ראו postAuthReturn.ts
	onMount(() => {
		const r = safeReturnPath(page.url.searchParams.get('redirect'));
		if (r) rememberReturn(r);
	});
	// callbackUrl של OAuth/auto-login: welcome=1 שומר על מסך הפתיחה והאשף; redirect מחזיר
	// *משתמש קיים* ליעד (חדש עובר באשף, ושם takeReturn מחזיר אותו)
	function callbackUrl(): string {
		const r = peekReturn();
		return '/profile?welcome=1' + (r ? '&redirect=' + encodeURIComponent(r) : '');
	}
	let isLoading    = $state(false);
	let showPassword = $state(false);
	let showConfirm  = $state(false);
	let loadingProvider = $state<'google' | 'facebook' | null>(null);

	// בדיקת התאמת סיסמאות בצד לקוח + שגיאה צמודה לכפתור השליחה
	// (תיבת השגיאה העליונה נשארת - אבל בטופס נייד ארוך היא מחוץ למסך)
	let password        = $state('');
	let confirmPassword = $state('');
	let clientError     = $state('');
	let nearBtnErrorEl  = $state<HTMLElement | null>(null);

	// הרשמה דרך OAuth: בגוגל/פייסבוק הפעם הראשונה *היא* ההרשמה - אותה פעולה
	// כמו בלוגין. callbackUrl עם welcome=1 כדי להציג את מסך הפתיחה למשתמש חדש.
	// forceChooser: בורר חשבונות גוגל לפי דרישה בלבד (מחשב משותף).
	async function loginWith(provider: 'google' | 'facebook', forceChooser = false) {
		loadingProvider = provider;
		try {
			await signIn(
				provider,
				{ callbackUrl: callbackUrl() },
				forceChooser ? { prompt: 'select_account' } : undefined
			);
		} catch {
			loadingProvider = null;
		}
	}
	// tFn: תרגום reactive - $t אסור ב-Svelte 5
	let _loc = $state(get(locale));
	$effect(() => locale.subscribe(l => (_loc = l)));
	const tFn = (k: string) => { void _loc; return get(t)(k); };

	// חיבור אוטומטי אחרי הרשמה (כשאין צורך באישור מייל): עוגיית strapi_handoff
	// כבר נשתלה בשרת - signIn בלי פרטים מרים סשן ממנה (handoff)
	let autoLoginStarted = $state(false);
	let autoLoginFailed  = $state(false);
	$effect(() => {
		if (form?.autoLogin && !autoLoginStarted) {
			autoLoginStarted = true;
			// לא מאפסים את הדגל בכשל (היה יוצר לולאת signIn אינסופית כי הדגל
			// הוא dependency של ה-effect); במקום זה מציגים קישור ידני
			signIn('credentials', { callbackUrl: callbackUrl() }).catch(() => {
				autoLoginFailed = true;
			});
		}
	});
</script>

<svelte:head>
	<title>{tFn("register_title")} | יוצאים לחירות</title>
</svelte:head>

<div class="min-h-[80vh] flex items-center justify-center px-4 py-6" dir="rtl">
	<div class="w-full max-w-md">

		<MatchmakerJoinBanner />

		<!-- כרטיס -->
		<div class="bg-[#0f172a] rounded-3xl border border-white/10 shadow-2xl overflow-hidden">

			<!-- פס עליון גרדיאנט -->
			<div class="h-1.5 bg-gradient-to-r from-green-500 via-blue-600 to-purple-600"></div>

			<div class="p-6 md:p-8">

				<!-- לוגו + כותרת -->
				<div class="text-center mb-5">
					<div class="flex justify-center mb-3">
						<div class="h-14 w-14 rounded-2xl overflow-hidden bg-white shadow-xl flex items-center justify-center">
							<img
								src="/images/community-logo1.webp"
								alt="קהילה בשכונה"
								class="w-full h-full object-cover scale-[1.2]"
							/>
						</div>
					</div>
					<h1 class="text-3xl font-black text-white mb-1">{tFn("join_community")}</h1>
					<p class="text-gray-400 text-base">{tFn("create_account")}</p>
				</div>

				<!-- הרשמה הצליחה + חיבור אוטומטי (אין צורך באישור מייל) -->
				{#if form?.autoLogin}
					<div class="text-center py-8">
						<div class="text-5xl mb-4">🎉</div>
						<h2 class="text-xl font-bold text-white mb-3">{tFn('account.register_success_connecting')}</h2>
						{#if autoLoginFailed}
							<p class="text-white/60 text-sm mb-5">{tFn('account.err_signin_finalize')}</p>
							<a href="/login" class="px-6 py-3 rounded-xl bg-gradient-to-r from-purple-600 to-blue-600 text-white font-semibold hover:opacity-90 transition text-sm">
								{tFn('account.go_to_login')}
							</a>
						{:else}
							<span class="inline-block w-6 h-6 border-2 border-white/30 border-t-white rounded-full animate-spin"></span>
						{/if}
					</div>
				<!-- הרשמה הצליחה - נדרש אישור מייל: הדרכה צעד-אחר-צעד -->
				{:else if form?.needsConfirm}
					<div class="text-center py-4">
						<div class="text-5xl mb-4">📧</div>
						{#if form?.mailFailed}
							<!-- החשבון נוצר אבל המייל לא יצא: לא כותבים "נשלח אימייל" ולא מציגים את שלבי "פתח את המייל" -->
							<p class="text-purple-400 font-semibold mb-3">{form.email}</p>
							<p role="alert" class="text-amber-300 text-sm font-medium mb-4">החשבון נוצר, אבל שליחת מייל האישור נכשלה. לחצו על הכפתור כדי לשלוח אותו שוב.</p>
						{:else}
						<h2 class="text-xl font-bold text-white mb-2">{tFn('account.email_sent_title')}</h2>
						<p class="text-white/60 text-sm mb-1">{tFn('account.email_sent_to')}</p>
						<p class="text-purple-400 font-semibold mb-5">{form.email}</p>

						<!-- שלבים ברורים - במיוחד למשתמשים פחות טכניים -->
						<ol class="text-right mx-auto max-w-xs space-y-3 mb-6">
							<li class="flex items-start gap-3">
								<span class="flex-shrink-0 w-6 h-6 rounded-full bg-purple-600 text-white text-sm font-bold flex items-center justify-center">1</span>
								<span class="text-white/80 text-sm">{tFn('account.confirm_step_1')}</span>
							</li>
							<li class="flex items-start gap-3">
								<span class="flex-shrink-0 w-6 h-6 rounded-full bg-purple-600 text-white text-sm font-bold flex items-center justify-center">2</span>
								<span class="text-white/80 text-sm">{tFn('account.confirm_step_2')}</span>
							</li>
							<li class="flex items-start gap-3">
								<span class="flex-shrink-0 w-6 h-6 rounded-full bg-purple-600 text-white text-sm font-bold flex items-center justify-center">3</span>
								<span class="text-white/80 text-sm">{tFn('account.confirm_step_3')}</span>
							</li>
						</ol>
						<p class="text-white/50 text-xs mb-4">{tFn('account.confirm_spam_note')}</p>
						{/if}

						{#if form?.resent}
							<p class="text-green-400 text-sm font-medium mb-4">{tFn('account.resend_sent')}</p>
						{:else}
							{#if form?.resendFailed}
								<p class="text-red-400 text-sm font-medium mb-2">{tFn('account.resend_failed')}</p>
							{/if}
							<form method="POST" action="?/resendConfirmation" use:enhance={forgiving()} class="mb-2">
								<input type="hidden" name="email" value={form.email} />
								<button type="submit" class="px-5 py-2.5 rounded-xl bg-white/5 border border-white/15 text-white/80 text-sm font-semibold hover:bg-white/10 transition cursor-pointer">
									{tFn('account.resend_confirmation_btn')}
								</button>
							</form>
						{/if}
					</div>
				{:else}

				<!-- הודעת שגיאה -->
				{#if form?.error}
					<div role="alert" class="mb-6 rounded-xl bg-red-500/10 border border-red-500/30 px-4 py-3 text-center">
						<p class="text-red-400 text-sm font-medium">{form.error}</p>
					</div>
				{/if}

				<!-- אזהרה כשהדף נפתח בתוך אפליקציה (WebView) - גוגל חוסמת שם OAuth -->
				<InAppBrowserNotice />

				<!-- כפתור Google -->
				<button
					type="button"
					onclick={() => loginWith('google')}
					disabled={isLoading || loadingProvider !== null}
					class="w-full flex items-center justify-center gap-3 bg-white hover:bg-gray-50 active:bg-gray-100
					       text-gray-900 font-bold py-3.5 px-6 rounded-2xl shadow-lg transition-all duration-200
					       hover:-translate-y-0.5 hover:shadow-xl disabled:opacity-60 disabled:cursor-not-allowed mb-3
					       cursor-pointer"
				>
					{#if loadingProvider === 'google'}
						<span class="w-5 h-5 border-2 border-gray-300 border-t-gray-800 rounded-full animate-spin flex-shrink-0"></span>
					{:else}
						<svg class="w-5 h-5 flex-shrink-0" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
							<path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
							<path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
							<path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
							<path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
						</svg>
					{/if}
					<span>{tFn("continue_google")}</span>
				</button>

				<!-- מחשב משותף? בורר החשבונות של גוגל - רק למי שמבקש -->
				<button
					type="button"
					onclick={() => loginWith('google', true)}
					disabled={isLoading || loadingProvider !== null}
					class="block w-full text-center text-xs text-gray-500 hover:text-gray-300 transition-colors
					       -mt-1 mb-3 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
				>
					{tFn('account.google_other_account')}
				</button>

				<!-- כפתור Facebook -->
				<button
					type="button"
					onclick={() => loginWith('facebook')}
					disabled={isLoading || loadingProvider !== null}
					class="w-full flex items-center justify-center gap-3 bg-[#1877F2] hover:bg-[#166FE5] active:bg-[#1466D4]
					       text-white font-bold py-3.5 px-6 rounded-2xl shadow-lg transition-all duration-200
					       hover:-translate-y-0.5 hover:shadow-xl disabled:opacity-60 disabled:cursor-not-allowed
					       cursor-pointer"
				>
					{#if loadingProvider === 'facebook'}
						<span class="w-5 h-5 border-2 border-white/40 border-t-white rounded-full animate-spin flex-shrink-0"></span>
					{:else}
						<svg class="w-5 h-5 flex-shrink-0" fill="white" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
							<path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/>
						</svg>
					{/if}
					<span>{tFn("continue_facebook")}</span>
				</button>

				<!-- מפריד -->
				<div class="flex items-center gap-3 my-4">
					<div class="flex-1 h-px bg-white/10"></div>
					<span class="text-base text-gray-400 font-medium">{tFn("or")}</span>
					<div class="flex-1 h-px bg-white/10"></div>
				</div>

				<!-- טופס הרשמה -->
				<form
						method="POST"
						action="?/register"
						bind:this={formEl}
						novalidate
						use:enhance={forgiving(({ cancel }) => {
							clientError = '';
							// בדיקת שדות חובה/תקינות בצד לקוח - ההודעה ליד הכפתור, והפוקוס בשדה הראשון.
							// novalidate + בדיקה משלנו: בדפדפנים הפנימיים של וואטסאפ/טלגרם בועת ה-required
							// של הדפדפן לא מוצגת, והלחיצה נראתה כאילו "לא קרה כלום"
							const check = checkForm(formEl, FIELD_LABELS);
							if (check.problems.length) {
								clientError = check.summary;
								cancel();
								void tick().then(() => revealFeedback(nearBtnErrorEl, check.first));
								return;
							}
							// אימות התאמת סיסמאות בצד לקוח - בלי סיבוב שרת מיותר
							if (password !== confirmPassword) {
								clientError = tFn('passwords_no_match');
								cancel();
								void tick().then(() => revealFeedback(nearBtnErrorEl, document.getElementById('confirmPassword')));
								return;
							}
							isLoading = true;
							return async ({ update }) => {
								// הכפתור לא נתקע גם אם הרינדור נכשל
								try { await update(); } finally { isLoading = false; }
								// שגיאת שרת: לוודא שהשגיאה שליד הכפתור נראית (במקלדת פתוחה בנייד
								// היא עלולה להיות מחוץ למסך), ולמקד את השדה שצריך תיקון
								if (form?.error) {
									await tick();
									const badField = (form as { field?: string } | null)?.field;
									revealFeedback(nearBtnErrorEl, badField ? document.getElementById(badField) : null);
								}
							};
						}, { onError: (m) => (clientError = m) })}
					>
					<div class="mb-3 flex items-center gap-3">
						<label for="username" class="w-28 shrink-0 text-base font-medium text-gray-400">{tFn("username_label")}</label>
						<input
							id="username"
							name="username"
							type="text"
							required
							maxlength="255"
							autocomplete="username"
							bind:value={username}
							class="flex-1 min-w-0 bg-[#1e293b] border border-white/10 rounded-xl px-4 py-3
							       text-white placeholder-gray-500 focus:outline-none focus:border-purple-500
							       focus:ring-1 focus:ring-purple-500 transition-colors"
							placeholder={tFn("username_placeholder")}
						/>
					</div>

					<div class="mb-3 flex items-center gap-3">
						<label for="email" class="w-28 shrink-0 text-base font-medium text-gray-400">{tFn("email")}</label>
						<input
							id="email"
							name="email"
							type="email"
							inputmode="email"
							autocapitalize="none"
							spellcheck="false"
							required
							maxlength="255"
							autocomplete="email"
							bind:value={email}
							class="flex-1 min-w-0 bg-[#1e293b] border border-white/10 rounded-xl px-4 py-3
							       text-white placeholder-gray-500 focus:outline-none focus:border-purple-500
							       focus:ring-1 focus:ring-purple-500 transition-colors"
							placeholder="your@email.com"
						/>
					</div>

					<div class="mb-3 flex items-center gap-3">
						<label for="password" class="w-28 shrink-0 text-base font-medium text-gray-400">{tFn("password_label")}</label>
						<div class="relative flex-1 min-w-0">
							<input
								id="password"
								name="password"
								type={showPassword ? 'text' : 'password'}
								required
								autocomplete="new-password"
								bind:value={password}
								oninput={() => (clientError = '')}
								class="w-full bg-[#1e293b] border border-white/10 rounded-xl px-4 py-3 pl-11
								       text-white placeholder-gray-500 focus:outline-none focus:border-purple-500
								       focus:ring-1 focus:ring-purple-500 transition-colors"
								placeholder={tFn("password_min")}
								minlength="6"
								maxlength="72"
							/>
							<button
								type="button"
								onclick={() => (showPassword = !showPassword)}
								class="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white transition-colors"
								aria-label={showPassword ? tFn('hide_password') : tFn('show_password')}
							>
								{#if showPassword}
									<svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true" focusable="false">
										<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21"/>
									</svg>
								{:else}
									<svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true" focusable="false">
										<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
										<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/>
									</svg>
								{/if}
							</button>
						</div>
					</div>

					<div class="mb-4 flex items-center gap-3">
						<label for="confirmPassword" class="w-28 shrink-0 text-base font-medium text-gray-400">{tFn("confirm_password_label")}</label>
						<div class="relative flex-1 min-w-0">
							<input
								id="confirmPassword"
								name="confirmPassword"
								maxlength="72"
								type={showConfirm ? 'text' : 'password'}
								required
								autocomplete="new-password"
								bind:value={confirmPassword}
								oninput={() => (clientError = '')}
								class="w-full bg-[#1e293b] border border-white/10 rounded-xl px-4 py-3 pl-11
								       text-white placeholder-gray-500 focus:outline-none focus:border-purple-500
								       focus:ring-1 focus:ring-purple-500 transition-colors"
								placeholder={tFn("confirm_password_placeholder")}
							/>
							<button
								type="button"
								onclick={() => (showConfirm = !showConfirm)}
								class="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white transition-colors"
								aria-label={showConfirm ? tFn('account.hide_confirm_password') : tFn('account.show_confirm_password')}
							>
								{#if showConfirm}
									<svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true" focusable="false">
										<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21"/>
									</svg>
								{:else}
									<svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true" focusable="false">
										<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
										<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/>
									</svg>
								{/if}
							</button>
						</div>
					</div>

					<!-- שגיאה צמודה לכפתור: נראית גם כשראש הטופס מחוץ למסך (נייד) -->
					{#if clientError || form?.error}
							<div bind:this={nearBtnErrorEl} role="alert" class="mb-3 text-center">
								<p class="text-red-400 text-sm font-bold">{clientError || form?.error}</p>
								<!-- כשל בשרת: ההודעה מלווה בפעולה, לא רק בהסבר -->
								{#if !clientError && (takenKind === 'email' || takenKind === 'unknown')}
									<div class="mt-2 flex flex-wrap justify-center gap-2">
										<a href="/login?email={encodeURIComponent(form?.email ?? '')}"
										   class="px-4 py-2 rounded-xl bg-white/10 border border-white/20 text-white text-sm font-semibold hover:bg-white/15 transition no-underline">
											{tFn('login_here')}
										</a>
										<a href="/forgot-password"
										   class="px-4 py-2 rounded-xl bg-white/5 border border-white/15 text-white/80 text-sm font-semibold hover:bg-white/10 transition no-underline">
											{tFn('account.forgot_password_link')}
										</a>
									</div>
								{:else if !clientError && takenKind === 'username'}
									<button type="button"
									        onclick={() => suggestUsername(form?.username ?? '')}
									        class="mt-2 px-4 py-2 rounded-xl bg-white/10 border border-white/20 text-white text-sm font-semibold hover:bg-white/15 transition cursor-pointer">
										{form?.username}2
									</button>
								{/if}
							</div>
						{/if}

					<button
						type="submit"
						disabled={isLoading}
						class="w-full py-3.5 px-6 rounded-2xl bg-gradient-to-r from-green-600 to-blue-600
						       hover:from-green-500 hover:to-blue-500 text-white font-bold shadow-lg
						       transition-all duration-200 hover:-translate-y-0.5 disabled:opacity-60
						       disabled:cursor-not-allowed cursor-pointer"
					>
						{#if isLoading}
							<span class="inline-flex items-center gap-2">
								<span class="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>
								{tFn("registering")}
							</span>
						{:else}
							{tFn("register_btn")}
						{/if}
					</button>
				</form>

				<!-- לינק ללוגין -->
				<p class="mt-4 text-center text-base text-gray-500">
					{tFn("already_registered")}
					<a href="/login" class="text-purple-400 hover:text-purple-300 font-medium transition-colors">
						{tFn("login_here")}
					</a>
				</p>

					<!-- כבר רשום/ה ברשת "יוצאים לחירות"? — אחרון -->
					<div class="mt-4 pt-4 border-t border-white/10">
						<p class="text-center text-sm text-gray-400 mb-3 leading-relaxed">
							כבר נרשמת לאחד מאתרי <b class="text-amber-300">"יוצאים לחירות"</b>? רק לחץ כאן להמשך:
						</p>
						<a
							href="/login"
							class="w-full flex items-center justify-center gap-3 login-grad
							       hover:brightness-110 text-white font-bold py-3.5 px-6 rounded-2xl shadow-lg
							       transition-all duration-200 hover:-translate-y-0.5 hover:shadow-xl cursor-pointer no-underline"
						>
							<img src="/images/yotzim-lecherut.webp" alt="יוצאים לחירות" class="h-6 w-6 rounded-full object-cover bg-white flex-shrink-0" />
							<span>המשך דרך "יוצאים לחירות"</span>
						</a>
					</div>

				{/if}

			</div>
		</div>

		<!-- קישור חזרה -->
		<div class="text-center mt-4">
			<a href="/" class="text-gray-500 hover:text-gray-400 text-base transition-colors">
				{tFn("back_home_arrow")}
			</a>
		</div>

	</div>
</div>
