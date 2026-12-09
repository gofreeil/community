<script lang="ts">
    import { enhance } from '$app/forms';
    import { forgiving } from '$lib/forgivingEnhance';
    import CameraCapture from '$lib/components/CameraCapture.svelte';
    import { _ } from 'svelte-i18n';
    import type { PageData } from './$types';
    import JsonLd from "$lib/components/JsonLd.svelte";
    import { breadcrumbSchema, collectionSchema, canonical } from "$lib/seo";
    import { imageDrop } from '$lib/imageDrop';

    let { data }: { data: PageData } = $props();

    let today = new Date();
    let currentMonth = $state(today.getMonth());
    let currentYear  = $state(today.getFullYear());

    const monthIdx = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const dayIdx   = [0, 1, 2, 3, 4, 5, 6];
    let months = $derived(monthIdx.map((i) => $_(`community.month_${i}`)));
    let days   = $derived(dayIdx.map((i) => $_(`community.day_${i}`)));

    function getDaysInMonth(month: number, year: number) {
        return new Date(year, month + 1, 0).getDate();
    }
    function getFirstDayOfMonth(month: number, year: number) {
        return new Date(year, month, 1).getDay();
    }

    let calendarDays = $derived.by(() => {
        const daysInMonth = getDaysInMonth(currentMonth, currentYear);
        const firstDay    = getFirstDayOfMonth(currentMonth, currentYear);
        const days: (number | null)[] = [];
        for (let i = 0; i < firstDay; i++) days.push(null);
        for (let d = 1; d <= daysInMonth; d++) days.push(d);
        return days;
    });

    // אירועי דוגמה - מוצגים כל עוד אין אירוע אמיתי (ללוגיקה זהה ללוח האבדות)
    function isoPlusDays(days: number): string {
        const d = new Date();
        d.setDate(d.getDate() + days);
        return d.toISOString().split('T')[0];
    }
    let mockEvents = $derived<any[]>([
        { id: 'mev1', title: $_('community.mock_ev1_title'), date: isoPlusDays(2),  time: '20:00', location: $_('community.mock_ev1_loc'), icon: '🎤', color: 'green',  description: $_('community.mock_ev1_desc'), price: 0,  status: 'approved' },
        { id: 'mev2', title: $_('community.mock_ev2_title'), date: isoPlusDays(5),  time: '07:30', location: $_('community.mock_ev2_loc'), icon: '🏃', color: 'blue',   description: $_('community.mock_ev2_desc'), price: 0,  status: 'approved' },
        { id: 'mev3', title: $_('community.mock_ev3_title'), date: isoPlusDays(8),  time: '19:30', location: $_('community.mock_ev3_loc'), icon: '🎉', color: 'purple', description: $_('community.mock_ev3_desc'), price: 25, status: 'approved' },
        { id: 'mev4', title: $_('community.mock_ev4_title'), date: isoPlusDays(14), time: '09:00', location: $_('community.mock_ev4_loc'), icon: '🌱', color: 'orange', description: $_('community.mock_ev4_desc'), price: 0,  status: 'approved' },
    ]);

    let isMockEvents = $derived((data.events as any[]).length === 0);
    let displayEvents = $derived<any[]>(isMockEvents ? mockEvents : (data.events as any[]));

    function getEventsForDay(day: number) {
        const dateStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        return displayEvents.filter((e: any) => e.date === dateStr);
    }

    function isToday(day: number) {
        return day === today.getDate() && currentMonth === today.getMonth() && currentYear === today.getFullYear();
    }

    function isPast(day: number) {
        const d = new Date(currentYear, currentMonth, day);
        const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        return d < t;
    }

    function prevMonth() {
        if (currentMonth === 0) { currentMonth = 11; currentYear--; }
        else currentMonth--;
    }
    function nextMonth() {
        if (currentMonth === 11) { currentMonth = 0; currentYear++; }
        else currentMonth++;
    }

    let selectedEvent = $state<any | null>(null);

    let upcomingEvents = $derived(
        [...displayEvents]
            .filter((e: any) => new Date(e.date) >= new Date(today.toDateString()))
            .sort((a: any, b: any) => a.date.localeCompare(b.date))
    );

    const colorMap: Record<string, string> = {
        green:  'bg-green-600/20 border-green-500/30 text-green-400',
        blue:   'bg-blue-600/20 border-blue-500/30 text-blue-400',
        purple: 'bg-purple-600/20 border-purple-500/30 text-purple-400',
        orange: 'bg-orange-600/20 border-orange-500/30 text-orange-400',
        teal:   'bg-teal-600/20 border-teal-500/30 text-teal-400',
        pink:   'bg-pink-600/20 border-pink-500/30 text-pink-400',
        yellow: 'bg-yellow-600/20 border-yellow-500/30 text-yellow-400',
    };

    function formatEventDate(dateStr: string) {
        const d = new Date(dateStr);
        return `${d.getDate()} ${months[d.getMonth()]}`;
    }

    // ── Forms state ──
    let showSuggestForm   = $state(false);
    let showAddForm       = $state(false);
    let submitting        = $state(false);
    let successMsg        = $state('');
    let errorMsg          = $state('');
    let approvePrice: Record<string, number>  = $state({});
    let approveDesc:  Record<string, string>  = $state({});

    // ── טוסט צף - פידבק הצלחה/כשל שנראה בכל מיקום גלילה (עותק מקומי של דפוס loc-toast מדף הפרופיל) ──
    let toast = $state<{ kind: 'success' | 'error'; text: string } | null>(null);
    let toastTimer: ReturnType<typeof setTimeout> | undefined;
    function showToast(kind: 'success' | 'error', text: string) {
        clearTimeout(toastTimer);
        toast = { kind, text };
        toastTimer = setTimeout(() => toast = null, 4300);
    }

    // icon picker
    const iconOptions = ['📅','🎤','🎉','🏃','🌱','🧹','🛍️','🎓','🍕','🏋️','🎨','🎵','👨‍👩‍👧','📚','🙏'];
    let addIcon    = $state('📅');
    let suggestIcon = $state('📅');

    // ── העלאת תמונה כחלופה לאימוג'י ──
    let addImage     = $state('');
    let suggestImage = $state('');

    function compressEventImage(file: File): Promise<string> {
        return new Promise((resolve, reject) => {
            const MAX = 900;
            const reader = new FileReader();
            reader.onload = (ev) => {
                const img = new Image();
                img.onload = () => {
                    let w = img.naturalWidth, h = img.naturalHeight;
                    if (w > MAX || h > MAX) {
                        const r = Math.min(MAX / w, MAX / h);
                        w = Math.round(w * r); h = Math.round(h * r);
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = w; canvas.height = h;
                    canvas.getContext('2d')!.drawImage(img, 0, 0, w, h);
                    resolve(canvas.toDataURL('image/jpeg', 0.8));
                };
                img.onerror = reject;
                img.src = ev.target?.result as string;
            };
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    }
    async function processImageFile(file: File, set: (v: string) => void) {
        if (file && file.type.startsWith('image/')) set(await compressEventImage(file));
    }
    async function pickImage(e: Event, set: (v: string) => void) {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        if (file) await processImageFile(file, set);
        input.value = '';
    }
    async function dropImage(files: File[], set: (v: string) => void) {
        if (!files.length) return;
        await processImageFile(files[0], set);
    }

    // coordinator neighborhoods - $derived כדי שהרשימה תתעדכן אם data מתרענן
    const coordNeighborhoods: string[] = $derived((data.user as any)?.coordinator_of ?? []);
</script>

<svelte:head>
    <title>אירועים קהילתיים בשכונה | קהילה בשכונה | יוצאים לחירות</title>
    <meta name="description" content="לוח אירועים קהילתיים בשכונה — הרצאות, חוגים, מפגשים, אירועי ילדים ועוד. גלו מה קורה בשכונה שלכם, בקהילה בשכונה." />
    <link rel="canonical" href={canonical('/events')} />
    <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1" />
</svelte:head>
<JsonLd schema={[breadcrumbSchema([{ name: 'בית', path: '/' }, { name: 'אירועים', path: '/events' }]), collectionSchema({ name: 'אירועים קהילתיים', description: 'לוח אירועים קהילתיים בשכונה — הרצאות, חוגים, מפגשים, אירועי ילדים ועוד. גלו מה קורה בשכונה שלכם, בקהילה בשכונה.', path: '/events' })]} />

<!-- ויזואל אירוע: תמונה שהועלתה אם קיימת, אחרת אימוג'י -->
{#snippet eventVisual(ev: any, imgCls: string)}
    {#if ev.image}
        <img src={ev.image} alt="" class="{imgCls} rounded-lg object-cover inline-block align-middle shrink-0" />
    {:else}
        <span>{ev.icon ?? '📅'}</span>
    {/if}
{/snippet}

<div class="min-h-screen bg-[#070b14] py-6 md:py-12 px-4" dir="rtl">
    <div class="max-w-6xl mx-auto">

        <!-- Header -->
        <div class="text-center mb-8">
            <a href="/" class="text-blue-400 hover:text-blue-300 text-sm mb-4 inline-block transition-colors">{$_('community.back_to_main')}</a>
            <h1 class="text-3xl md:text-5xl font-black bg-gradient-to-r from-green-400 via-teal-400 to-blue-400 bg-clip-text text-transparent">
                {$_('community.ev_heading')}
            </h1>
            <p class="text-gray-400 mt-2 text-sm md:text-base">
                {$_('community.ev_sub_all')}{#if (data.user as any)?.city}{$_('community.in_prefix')}<span class="text-teal-300 font-bold">{(data.user as any).city}</span>{/if} {$_('community.ev_sub_one_place')}
            </p>
        </div>

        <!-- ── באנר ערבי מפגש / סעודות ── -->
        <a href="/gatherings" class="block mb-6 rounded-2xl bg-gradient-to-r from-amber-500/15 to-rose-500/10 border border-amber-500/30 p-4 md:p-5 hover:border-amber-500/60 transition">
            <div class="flex items-center gap-4">
                <div class="text-3xl">🍽️</div>
                <div class="flex-1">
                    <p class="text-white font-bold">{$_('community.ev_banner_title')}</p>
                    <p class="text-amber-200/80 text-sm mt-0.5">{$_('community.ev_banner_sub')}</p>
                </div>
            </div>
        </a>

        <!-- ── Pending queue (coordinator / admin only) ── -->
        {#if (data.isCoordinator || data.isAdmin) && (data.pendingEvents as any[]).length > 0}
            <div class="mb-6 rounded-2xl bg-amber-500/10 border border-amber-500/40 p-4 md:p-6">
                <h2 class="text-amber-300 font-black text-lg mb-4 flex items-center gap-2">
                    {$_('community.ev_pending_title')}
                    <span class="bg-amber-500/30 text-amber-200 text-xs font-bold px-2 py-0.5 rounded-full">
                        {(data.pendingEvents as any[]).length}
                    </span>
                </h2>
                <div class="flex flex-col gap-3">
                    {#each (data.pendingEvents as any[]) as pev}
                        <div class="bg-[#0f172a] rounded-xl border border-amber-500/20 p-4">
                            <div class="flex flex-wrap items-start gap-3 justify-between">
                                <div class="flex-1 min-w-0">
                                    <p class="text-white font-bold flex items-center gap-1.5">{@render eventVisual(pev, 'w-5 h-5')} {pev.title}</p>
                                    <p class="text-gray-400 text-sm mt-1">📅 {formatEventDate(pev.date)}{pev.time ? ' · ' + pev.time : ''}</p>
                                    {#if pev.location}<p class="text-gray-500 text-xs">📍 {pev.location}</p>{/if}
                                    {#if pev.description}<p class="text-gray-400 text-xs mt-1 line-clamp-2">{pev.description}</p>{/if}
                                    <p class="text-amber-400/70 text-xs mt-1">{$_('community.ev_pending_neighborhood', { values: { name: pev.neighborhood ?? '-' } })}</p>
                                </div>
                                <div class="flex flex-col gap-2 min-w-[180px]">
                                    <!-- Price on approve -->
                                    <div class="flex gap-2">
                                        <input
                                            type="number"
                                            min="0"
                                            placeholder={$_('community.ev_price_ph')}
                                            bind:value={approvePrice[pev.id]}
                                            class="w-24 bg-white/10 border border-white/20 rounded-lg px-2 py-1.5 text-white text-sm placeholder-gray-500 text-center"
                                        />
                                        <input
                                            type="text"
                                            placeholder={$_('community.ev_price_desc_ph')}
                                            bind:value={approveDesc[pev.id]}
                                            class="flex-1 bg-white/10 border border-white/20 rounded-lg px-2 py-1.5 text-white text-sm placeholder-gray-500"
                                        />
                                    </div>
                                    <div class="flex gap-2">
                                        <!-- Approve -->
                                        <form method="POST" action="?/approveEvent" use:enhance={() => {
                                            submitting = true;
                                            errorMsg = '';
                                            return async ({ result, update }) => {
                                                await update();
                                                submitting = false;
                                                if (result.type === 'success') {
                                                    successMsg = $_('community.ev_approved_msg');
                                                    setTimeout(() => successMsg = '', 3000);
                                                    showToast('success', $_('community.ev_approved_msg'));
                                                } else if (result.type === 'failure') {
                                                    errorMsg = (result.data as any)?.error ?? $_('community.ev_generic_error');
                                                    showToast('error', errorMsg);
                                                } else if (result.type === 'error') {
                                                    errorMsg = $_('community.ev_generic_error');
                                                    showToast('error', errorMsg);
                                                }
                                            };
                                        }}>
                                            <input type="hidden" name="id" value={pev.id} />
                                            <input type="hidden" name="price" value={approvePrice[pev.id] ?? 0} />
                                            <input type="hidden" name="price_description" value={approveDesc[pev.id] ?? ''} />
                                            <button type="submit" class="bg-green-600 hover:bg-green-500 text-white font-bold px-4 py-1.5 rounded-lg text-sm transition-all">
                                                {$_('community.ev_approve')}
                                            </button>
                                        </form>
                                        <!-- Reject -->
                                        <form method="POST" action="?/rejectEvent" use:enhance={() => {
                                            submitting = true;
                                            errorMsg = '';
                                            return async ({ result, update }) => {
                                                await update();
                                                submitting = false;
                                                if (result.type === 'success') {
                                                    successMsg = $_('community.ev_rejected_msg');
                                                    setTimeout(() => successMsg = '', 3000);
                                                    showToast('success', $_('community.ev_rejected_msg'));
                                                } else if (result.type === 'failure') {
                                                    errorMsg = (result.data as any)?.error ?? $_('community.ev_generic_error');
                                                    showToast('error', errorMsg);
                                                } else if (result.type === 'error') {
                                                    errorMsg = $_('community.ev_generic_error');
                                                    showToast('error', errorMsg);
                                                }
                                            };
                                        }}>
                                            <input type="hidden" name="id" value={pev.id} />
                                            <button type="submit" class="bg-red-700 hover:bg-red-600 text-white font-bold px-4 py-1.5 rounded-lg text-sm transition-all">
                                                {$_('community.ev_reject')}
                                            </button>
                                        </form>
                                    </div>
                                </div>
                            </div>
                        </div>
                    {/each}
                </div>
            </div>
        {/if}

        <!-- ── Success message ── -->
        {#if successMsg}
            <div class="mb-4 bg-green-600/20 border border-green-500/40 text-green-300 rounded-xl px-4 py-3 text-center font-bold">
                {successMsg}
            </div>
        {/if}

        <!-- ── Error message (כשטופס פתוח - השגיאה מוצגת בתוכו, ליד כפתור השליחה) ── -->
        {#if errorMsg && !showAddForm && !showSuggestForm}
            <div class="mb-4 bg-red-600/20 border border-red-500/40 text-red-300 rounded-xl px-4 py-3 text-center font-bold">
                {errorMsg}
            </div>
        {/if}

        <div class="flex flex-col lg:flex-row gap-6">

            <!-- Calendar Grid -->
            <div class="lg:w-2/3">
                <div class="rounded-2xl md:rounded-3xl bg-[#0f172a] border md:border-2 border-green-500/30 overflow-hidden shadow-2xl">
                    <!-- Month Navigation -->
                    <div class="bg-gradient-to-r from-green-600 to-teal-600 p-4 flex items-center justify-between">
                        <button onclick={nextMonth} aria-label={$_('community.ev_next_month')} class="text-white hover:bg-white/20 rounded-lg px-3 py-1.5 transition-colors font-bold text-lg">←</button>
                        <h2 id="calendar-title" class="text-xl md:text-2xl font-bold text-white">
                            {months[currentMonth]} {currentYear}
                        </h2>
                        <button onclick={prevMonth} aria-label={$_('community.ev_prev_month')} class="text-white hover:bg-white/20 rounded-lg px-3 py-1.5 transition-colors font-bold text-lg">→</button>
                    </div>

                    <div class="p-3 md:p-5">
                        <!-- Day Headers -->
                        <div class="grid grid-cols-7 gap-1 mb-2">
                            {#each days as day}
                                <div class="text-center text-xs md:text-sm font-bold text-gray-400 py-2">{day}</div>
                            {/each}
                        </div>

                        <!-- Calendar Grid -->
                        <div class="grid grid-cols-7 gap-1" role="grid" aria-labelledby="calendar-title">
                            {#each calendarDays as day}
                                {#if day === null}
                                    <div class="aspect-square" role="gridcell" aria-label=" "></div>
                                {:else}
                                    {@const dayEvents = getEventsForDay(day)}
                                    {@const past = isPast(day)}
                                    <button
                                        role="gridcell"
                                        disabled={past}
                                        aria-label="{day} {months[currentMonth]}{dayEvents.length > 0 ? $_('community.ev_aria_events_count', { values: { n: dayEvents.length } }) : ''}{isToday(day) ? $_('community.ev_aria_today') : ''}{past ? $_('community.ev_aria_past') : ''}"
                                        class="aspect-square rounded-xl border transition-all flex flex-col items-center justify-center gap-0.5 relative
                                            {isToday(day) ? 'bg-green-600/30 border-green-500/50 ring-2 ring-green-400/50' : past ? 'border-white/5 opacity-40' : 'border-white/5 hover:border-white/20 hover:bg-white/5'}
                                            {past ? 'cursor-not-allowed' : dayEvents.length > 0 ? 'cursor-pointer' : 'cursor-default'}"
                                        onclick={() => { if (!past && dayEvents.length > 0) selectedEvent = dayEvents[0]; }}
                                    >
                                        <span class="text-sm md:text-base font-bold {isToday(day) ? 'text-green-300' : past ? 'text-white/40' : 'text-white/80'}" aria-hidden="true">{day}</span>
                                        {#if dayEvents.length > 0}
                                            <div class="flex gap-0.5" aria-hidden="true">
                                                {#each dayEvents as _ev}
                                                    <span class="w-1.5 h-1.5 md:w-2 md:h-2 rounded-full bg-green-400"></span>
                                                {/each}
                                            </div>
                                            <span class="hidden md:block text-[9px] text-green-300/70 leading-tight text-center truncate w-full px-1" aria-hidden="true">
                                                {@render eventVisual(dayEvents[0], 'w-3 h-3')} {dayEvents[0].title.slice(0, 12)}
                                            </span>
                                        {/if}
                                    </button>
                                {/if}
                            {/each}
                        </div>
                    </div>
                </div>
            </div>

            <!-- Sidebar -->
            <div class="lg:w-1/3 flex flex-col gap-4">

                <!-- Upcoming Events -->
                <div class="rounded-2xl md:rounded-3xl bg-[#0f172a] border md:border-2 border-green-500/30 overflow-hidden shadow-2xl">
                    <div class="bg-gradient-to-r from-teal-600 to-green-600 p-4">
                        <h3 class="text-lg font-bold text-white flex items-center gap-2">{$_('community.ev_upcoming')}</h3>
                    </div>
                    <div class="p-4 flex flex-col gap-3 max-h-[420px] overflow-y-auto">
                        {#each upcomingEvents as ev}
                            <button
                                class="flex gap-3 items-start rounded-xl p-3 border transition-all text-right w-full
                                    {colorMap[ev.color ?? 'green'] ?? colorMap.green}
                                    {selectedEvent === ev ? 'ring-2 ring-white/30 scale-[1.02]' : 'hover:scale-[1.01]'}"
                                onclick={() => selectedEvent = ev}
                            >
                                <div class="text-2xl flex-shrink-0">{@render eventVisual(ev, 'w-8 h-8')}</div>
                                <div class="min-w-0 flex-1">
                                    <div class="flex items-start justify-between gap-1">
                                        <p class="text-white text-sm font-bold leading-tight">{ev.title}</p>
                                        {#if ev.price > 0}
                                            <span class="bg-yellow-500/20 border border-yellow-500/40 text-yellow-300 text-[10px] font-bold px-1.5 py-0.5 rounded-full flex-shrink-0">
                                                ₪{ev.price}
                                            </span>
                                        {/if}
                                    </div>
                                    <p class="text-gray-400 text-xs mt-1">📅 {formatEventDate(ev.date)}{ev.time ? ' · ' + ev.time : ''}</p>
                                    {#if ev.location}<p class="text-gray-500 text-xs mt-0.5">📍 {ev.location}</p>{/if}
                                </div>
                            </button>
                        {/each}
                        {#if upcomingEvents.length === 0}
                            <p class="text-center text-gray-500 py-8">{$_('community.ev_no_upcoming')}</p>
                        {/if}
                    </div>
                </div>

                <!-- CTA card -->
                <div class="rounded-2xl bg-gradient-to-r from-green-600/20 to-teal-600/20 border border-green-500/30 p-4 text-center">
                    {#if data.isCoordinator || data.isAdmin}
                        <p class="text-white font-bold text-sm mb-1">{$_('community.ev_coord_role')}</p>
                        <p class="text-gray-400 text-xs mb-3">{$_('community.ev_coord_hint')}</p>
                        <button
                            onclick={() => { showAddForm = !showAddForm; showSuggestForm = false; errorMsg = ''; }}
                            class="bg-gradient-to-r from-green-600 to-teal-600 hover:from-green-500 hover:to-teal-500 text-white font-bold px-6 py-2 rounded-full text-sm transition-all hover:scale-105 shadow-lg"
                        >
                            {showAddForm ? $_('community.ev_close') : $_('community.ev_publish')}
                        </button>
                    {:else if data.user}
                        <p class="text-white font-bold text-sm mb-1">{$_('community.ev_want_add')}</p>
                        <p class="text-gray-400 text-xs mb-3">{$_('community.ev_suggest_hint')}</p>
                        <button
                            onclick={() => { showSuggestForm = !showSuggestForm; showAddForm = false; errorMsg = ''; }}
                            class="bg-gradient-to-r from-green-600 to-teal-600 hover:from-green-500 hover:to-teal-500 text-white font-bold px-6 py-2 rounded-full text-sm transition-all hover:scale-105 shadow-lg"
                        >
                            {showSuggestForm ? $_('community.ev_close') : $_('community.ev_suggest')}
                        </button>
                    {:else}
                        <p class="text-white font-bold text-sm mb-1">{$_('community.ev_want_suggest')}</p>
                        <p class="text-gray-400 text-xs mb-3">{$_('community.ev_login_hint')}</p>
                        <a href="/login" class="inline-block bg-gradient-to-r from-green-600 to-teal-600 text-white font-bold px-6 py-2 rounded-full text-sm transition-all hover:scale-105 shadow-lg">
                            {$_('community.ev_login')}
                        </a>
                    {/if}
                </div>
            </div>
        </div>

        <!-- ── Coordinator: Add Event Form ── -->
        {#if showAddForm && (data.isCoordinator || data.isAdmin)}
            <div class="mt-6 rounded-2xl bg-[#0f172a] border border-green-500/40 p-5 md:p-8">
                <h2 class="text-white font-black text-xl mb-5 flex items-center gap-2">{$_('community.ev_add_title')}</h2>
                <form method="POST" action="?/addEvent" use:enhance={forgiving(() => {
                    submitting = true;
                    errorMsg = '';
                    return async ({ result, update }) => {
                        await update();
                        submitting = false;
                        if (result.type === 'success') {
                            showAddForm = false;
                            successMsg = $_('community.ev_published_msg');
                            setTimeout(() => successMsg = '', 3000);
                            showToast('success', $_('community.ev_published_msg'));
                        } else if (result.type === 'failure') {
                            // הטופס נשאר פתוח עם הנתונים - השגיאה מהשרת מוצגת ליד כפתור השליחה ובטוסט
                            errorMsg = (result.data as any)?.error ?? $_('community.ev_generic_error');
                            showToast('error', errorMsg);
                        } else if (result.type === 'error') {
                            errorMsg = $_('community.ev_generic_error');
                            showToast('error', errorMsg);
                        }
                    };
                }, { banner: false })}>
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <!-- Title -->
                        <div class="md:col-span-2">
                            <label for="ev-add-title" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_title_label')}</label>
                            <input id="ev-add-title" type="text" name="title" required placeholder={$_('community.ev_form_title_ph')}
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-green-400/60" />
                        </div>
                        <!-- Date + Time -->
                        <div>
                            <label for="ev-add-date" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_date')}</label>
                            <input id="ev-add-date" type="date" name="date" required
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-green-400/60" />
                        </div>
                        <div>
                            <label for="ev-add-time" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_time')}</label>
                            <input id="ev-add-time" type="time" name="time"
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-green-400/60" />
                        </div>
                        <!-- Location -->
                        <div>
                            <label for="ev-add-location" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_location')}</label>
                            <input id="ev-add-location" type="text" name="location" placeholder={$_('community.ev_form_location_ph')}
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-green-400/60" />
                        </div>
                        <!-- Neighborhood (coordinator may manage multiple).
                             אותו id בכל הענפים - רק אחד מהם מרונדר בכל רגע -->
                        <div>
                            <label for="ev-add-neighborhood" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_neighborhood')}</label>
                            {#if data.isAdmin}
                                <input id="ev-add-neighborhood" type="text" name="neighborhood" placeholder={$_('community.ev_form_neighborhood')}
                                    value={(data.user as any)?.neighborhood ?? ''}
                                    class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-green-400/60" />
                            {:else if coordNeighborhoods.length > 1}
                                <select id="ev-add-neighborhood" name="neighborhood"
                                    class="w-full bg-[#0f172a] border border-white/20 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-green-400/60">
                                    {#each coordNeighborhoods as n}
                                        <option value={n}>{n}</option>
                                    {/each}
                                </select>
                            {:else}
                                <input id="ev-add-neighborhood" type="text" name="neighborhood" readonly
                                    value={coordNeighborhoods[0] ?? (data.user as any)?.neighborhood ?? ''}
                                    class="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-gray-400 cursor-not-allowed" />
                            {/if}
                        </div>
                        <!-- Price -->
                        <div>
                            <label for="ev-add-price" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_price')}</label>
                            <input id="ev-add-price" type="number" name="price" min="0" value="0"
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-green-400/60" />
                        </div>
                        <div>
                            <label for="ev-add-price-desc" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_price_desc')}</label>
                            <input id="ev-add-price-desc" type="text" name="price_description" placeholder={$_('community.ev_form_price_desc_ph')}
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-green-400/60" />
                        </div>
                        <!-- Icon / Image -->
                        <div class="md:col-span-2">
                            <!-- כותרת לקבוצת בחירה (תמונה או אימוג'י), לא לשדה יחיד -->
                            <span class="block text-gray-300 text-sm font-semibold mb-2">{$_('community.ev_form_icon')}</span>
                            <input type="hidden" name="icon" value={addImage ? '' : addIcon} />
                            <input type="hidden" name="image" value={addImage} />
                            <div class="flex flex-wrap items-center gap-2">
                                {#if addImage}
                                    <div class="relative">
                                        <img src={addImage} alt={$_('community.ev_preview_alt')} class="w-12 h-12 rounded-lg object-cover ring-2 ring-green-400/60" />
                                        <button type="button" onclick={() => addImage = ''}
                                            class="absolute -top-1.5 -right-1.5 bg-black/70 hover:bg-red-600 text-white w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold transition-colors"
                                            aria-label={$_('community.ev_remove_image')}>×</button>
                                    </div>
                                {:else}
                                    <label use:imageDrop={(files) => dropImage(files, (v) => addImage = v)} class="cursor-pointer flex items-center gap-1.5 px-3 py-2.5 rounded-lg bg-white/5 hover:bg-white/10 border border-dashed border-green-400/40 text-gray-200 text-sm font-semibold transition-all">
                                        📷 <span>{$_('community.ev_upload_image')}</span>
                                        <input type="file" accept="image/*" class="hidden" onchange={(e) => pickImage(e, (v) => addImage = v)} />
                                    </label>
                                    <CameraCapture onfiles={(files) => dropImage(files, (v) => addImage = v)} class="cursor-pointer flex items-center gap-1.5 px-3 py-2.5 rounded-lg bg-white/5 hover:bg-white/10 border border-dashed border-green-400/40 text-gray-200 text-sm font-semibold transition-all" />
                                {/if}
                                <span class="text-gray-500 text-xs px-1">{$_('community.ev_or_icon')}</span>
                                {#each iconOptions as ic}
                                    <button type="button" onclick={() => { addIcon = ic; addImage = ''; }}
                                        class="text-2xl p-1.5 rounded-lg transition-all {(!addImage && addIcon === ic) ? 'bg-green-600/40 ring-2 ring-green-400/60' : 'bg-white/5 hover:bg-white/10'}">
                                        {ic}
                                    </button>
                                {/each}
                            </div>
                            {#if addImage}
                                <p class="text-xs text-green-300/80 mt-1.5">{$_('community.ev_image_note')}</p>
                            {/if}
                        </div>
                        <!-- Color -->
                        <div>
                            <label for="ev-add-color" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_color')}</label>
                            <select id="ev-add-color" name="color"
                                class="w-full bg-[#0f172a] border border-white/20 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-green-400/60">
                                <option value="green">{$_('community.color_green')}</option>
                                <option value="blue">{$_('community.color_blue')}</option>
                                <option value="purple">{$_('community.color_purple')}</option>
                                <option value="orange">{$_('community.color_orange')}</option>
                                <option value="teal">{$_('community.color_teal')}</option>
                                <option value="pink">{$_('community.color_pink')}</option>
                                <option value="yellow">{$_('community.color_yellow')}</option>
                            </select>
                        </div>
                        <!-- Description -->
                        <div class="md:col-span-2">
                            <label for="ev-add-desc" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_desc')}</label>
                            <textarea id="ev-add-desc" name="description" rows="3" placeholder={$_('community.ev_form_desc_ph')}
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-green-400/60 resize-none"></textarea>
                        </div>
                    </div>
                    <!-- שגיאה מהשרת - מוצגת ליד כפתור השליחה, במקום שבו המשתמש מסתכל -->
                    {#if errorMsg}
                        <div class="mt-4 bg-red-600/20 border border-red-500/40 text-red-300 rounded-xl px-4 py-3 text-center font-bold text-sm">
                            {errorMsg}
                        </div>
                    {/if}
                    <div class="mt-5 flex gap-3">
                        <button type="submit" disabled={submitting}
                            class="bg-gradient-to-r from-green-600 to-teal-600 hover:from-green-500 hover:to-teal-500 text-white font-bold px-8 py-2.5 rounded-xl text-sm transition-all hover:scale-105 shadow-lg disabled:opacity-50">
                            {submitting ? $_('community.ev_publishing') : $_('community.ev_publish_submit')}
                        </button>
                        <button type="button" onclick={() => { showAddForm = false; errorMsg = ''; }}
                            class="bg-white/10 hover:bg-white/20 text-white font-bold px-6 py-2.5 rounded-xl text-sm transition-all border border-white/20">
                            {$_('community.ev_cancel')}
                        </button>
                    </div>
                </form>
            </div>
        {/if}

        <!-- ── Regular user: Suggest Event Form ── -->
        {#if showSuggestForm && data.user && !data.isCoordinator && !data.isAdmin}
            <div class="mt-6 rounded-2xl bg-[#0f172a] border border-teal-500/40 p-5 md:p-8">
                <h2 class="text-white font-black text-xl mb-2 flex items-center gap-2">{$_('community.ev_suggest_title')}</h2>
                <p class="text-gray-400 text-sm mb-5">{$_('community.ev_suggest_sub')}</p>
                <form method="POST" action="?/suggestEvent" use:enhance={forgiving(() => {
                    submitting = true;
                    errorMsg = '';
                    return async ({ result, update }) => {
                        await update();
                        submitting = false;
                        if (result.type === 'success') {
                            showSuggestForm = false;
                            successMsg = $_('community.ev_suggestion_sent');
                            setTimeout(() => successMsg = '', 4000);
                            showToast('success', $_('community.ev_suggestion_sent'));
                        } else if (result.type === 'failure') {
                            // הטופס נשאר פתוח עם הנתונים - השגיאה מהשרת מוצגת ליד כפתור השליחה ובטוסט
                            errorMsg = (result.data as any)?.error ?? $_('community.ev_generic_error');
                            showToast('error', errorMsg);
                        } else if (result.type === 'error') {
                            errorMsg = $_('community.ev_generic_error');
                            showToast('error', errorMsg);
                        }
                    };
                }, { banner: false })}>
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div class="md:col-span-2">
                            <label for="ev-sg-title" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_title_label')}</label>
                            <input id="ev-sg-title" type="text" name="title" required placeholder={$_('community.ev_form_title_ph')}
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-teal-400/60" />
                        </div>
                        <div>
                            <label for="ev-sg-date" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_date')}</label>
                            <input id="ev-sg-date" type="date" name="date" required
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-teal-400/60" />
                        </div>
                        <div>
                            <label for="ev-sg-time" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_time')}</label>
                            <input id="ev-sg-time" type="time" name="time"
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-teal-400/60" />
                        </div>
                        <div>
                            <label for="ev-sg-location" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_location')}</label>
                            <input id="ev-sg-location" type="text" name="location" placeholder={$_('community.ev_form_location_ph')}
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-teal-400/60" />
                        </div>
                        <!-- Icon / Image -->
                        <div>
                            <!-- כותרת לקבוצת בחירה (תמונה או אימוג'י), לא לשדה יחיד -->
                            <span class="block text-gray-300 text-sm font-semibold mb-2">{$_('community.ev_form_icon')}</span>
                            <input type="hidden" name="icon" value={suggestImage ? '' : suggestIcon} />
                            <input type="hidden" name="image" value={suggestImage} />
                            <div class="flex flex-wrap items-center gap-1.5">
                                {#if suggestImage}
                                    <div class="relative">
                                        <img src={suggestImage} alt={$_('community.ev_preview_alt')} class="w-11 h-11 rounded-lg object-cover ring-2 ring-teal-400/60" />
                                        <button type="button" onclick={() => suggestImage = ''}
                                            class="absolute -top-1.5 -right-1.5 bg-black/70 hover:bg-red-600 text-white w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold transition-colors"
                                            aria-label={$_('community.ev_remove_image')}>×</button>
                                    </div>
                                {:else}
                                    <label use:imageDrop={(files) => dropImage(files, (v) => suggestImage = v)} class="cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/5 hover:bg-white/10 border border-dashed border-teal-400/40 text-gray-200 text-sm font-semibold transition-all">
                                        📷 <span>{$_('community.ev_image_word')}</span>
                                        <input type="file" accept="image/*" class="hidden" onchange={(e) => pickImage(e, (v) => suggestImage = v)} />
                                    </label>
                                    <CameraCapture onfiles={(files) => dropImage(files, (v) => suggestImage = v)} class="cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/5 hover:bg-white/10 border border-dashed border-teal-400/40 text-gray-200 text-sm font-semibold transition-all" />
                                {/if}
                                {#each iconOptions as ic}
                                    <button type="button" onclick={() => { suggestIcon = ic; suggestImage = ''; }}
                                        class="text-xl p-1 rounded-lg transition-all {(!suggestImage && suggestIcon === ic) ? 'bg-teal-600/40 ring-2 ring-teal-400/60' : 'bg-white/5 hover:bg-white/10'}">
                                        {ic}
                                    </button>
                                {/each}
                            </div>
                        </div>
                        <div class="md:col-span-2">
                            <label for="ev-sg-desc" class="block text-gray-300 text-sm font-semibold mb-1">{$_('community.ev_form_desc')}</label>
                            <textarea id="ev-sg-desc" name="description" rows="3" placeholder={$_('community.ev_suggest_desc_ph')}
                                class="w-full bg-white/10 border border-white/20 rounded-xl px-4 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-teal-400/60 resize-none"></textarea>
                        </div>
                    </div>
                    <!-- שגיאה מהשרת - מוצגת ליד כפתור השליחה, במקום שבו המשתמש מסתכל -->
                    {#if errorMsg}
                        <div class="mt-4 bg-red-600/20 border border-red-500/40 text-red-300 rounded-xl px-4 py-3 text-center font-bold text-sm">
                            {errorMsg}
                        </div>
                    {/if}
                    <div class="mt-5 flex gap-3">
                        <button type="submit" disabled={submitting}
                            class="bg-gradient-to-r from-teal-600 to-green-600 hover:from-teal-500 hover:to-green-500 text-white font-bold px-8 py-2.5 rounded-xl text-sm transition-all hover:scale-105 shadow-lg disabled:opacity-50">
                            {submitting ? $_('community.ev_sending') : $_('community.ev_send_suggestion')}
                        </button>
                        <button type="button" onclick={() => { showSuggestForm = false; errorMsg = ''; }}
                            class="bg-white/10 hover:bg-white/20 text-white font-bold px-6 py-2.5 rounded-xl text-sm transition-all border border-white/20">
                            {$_('community.ev_cancel')}
                        </button>
                    </div>
                </form>
            </div>
        {/if}

        <!-- ── Selected Event Detail ── -->
        {#if selectedEvent}
            <div class="mt-6 rounded-2xl md:rounded-3xl bg-[#0f172a] border md:border-2 border-green-500/30 overflow-hidden shadow-2xl">
                <div class="bg-gradient-to-r from-green-600 to-teal-600 p-4 flex items-center justify-between">
                    <h3 class="text-lg font-bold text-white flex items-center gap-2">
                        {@render eventVisual(selectedEvent, 'w-6 h-6')} {selectedEvent.title}
                    </h3>
                    <div class="flex items-center gap-3">
                        {#if selectedEvent.price > 0}
                            <span class="bg-yellow-400/20 border border-yellow-400/40 text-yellow-300 text-sm font-bold px-3 py-1 rounded-full">
                                ₪{selectedEvent.price}{selectedEvent.price_description ? ' · ' + selectedEvent.price_description : ''}
                            </span>
                        {/if}
                        <button onclick={() => selectedEvent = null} class="text-white/70 hover:text-white text-xl font-bold transition-colors">✕</button>
                    </div>
                </div>
                {#if selectedEvent.image}
                    <img src={selectedEvent.image} alt={selectedEvent.title} class="w-full max-h-72 object-cover" />
                {/if}
                <div class="p-6 flex flex-col md:flex-row gap-6">
                    <div class="flex-1 space-y-3">
                        <div class="flex items-center gap-2 text-gray-300">
                            <span class="text-lg">📅</span>
                            <span class="font-bold">{formatEventDate(selectedEvent.date)}</span>
                        </div>
                        {#if selectedEvent.time}
                            <div class="flex items-center gap-2 text-gray-300">
                                <span class="text-lg">🕐</span>
                                <span>{selectedEvent.time}</span>
                            </div>
                        {/if}
                        {#if selectedEvent.location}
                            <div class="flex items-center gap-2 text-gray-300">
                                <span class="text-lg">📍</span>
                                <span>{selectedEvent.location}</span>
                            </div>
                        {/if}
                        {#if selectedEvent.description}
                            <p class="text-gray-400 text-sm leading-relaxed mt-2">{selectedEvent.description}</p>
                        {/if}
                    </div>
                    <div class="flex flex-col gap-3">
                        <div class="flex gap-3">
                            <button class="bg-green-600 hover:bg-green-500 text-white font-bold px-6 py-2.5 rounded-xl text-sm transition-all hover:scale-105">
                                {$_('community.ev_im_coming')}
                            </button>
                            <button class="bg-white/10 hover:bg-white/20 text-white font-bold px-6 py-2.5 rounded-xl text-sm transition-all border border-white/20">
                                {$_('community.ev_share')}
                            </button>
                        </div>
                        <!-- Delete button for coordinator / admin -->
                        {#if data.isCoordinator || data.isAdmin}
                            <form method="POST" action="?/deleteEvent" use:enhance={() => {
                                errorMsg = '';
                                return async ({ result, update }) => {
                                    await update();
                                    if (result.type === 'success') {
                                        selectedEvent = null;
                                        successMsg = $_('community.ev_deleted_msg');
                                        setTimeout(() => successMsg = '', 3000);
                                        showToast('success', $_('community.ev_deleted_msg'));
                                    } else if (result.type === 'failure') {
                                        errorMsg = (result.data as any)?.error ?? $_('community.ev_generic_error');
                                        showToast('error', errorMsg);
                                    } else if (result.type === 'error') {
                                        errorMsg = $_('community.ev_generic_error');
                                        showToast('error', errorMsg);
                                    }
                                };
                            }}>
                                <input type="hidden" name="id" value={selectedEvent.id} />
                                <button type="submit"
                                    class="w-full bg-red-700/30 hover:bg-red-700/50 border border-red-600/40 text-red-300 font-bold px-6 py-2 rounded-xl text-sm transition-all">
                                    {$_('community.ev_delete')}
                                </button>
                            </form>
                        {/if}
                    </div>
                </div>
            </div>
        {/if}

    </div>
</div>

<!-- ── טוסט צף - פידבק הצלחה/כשל שרואים בכל גלילה, גם כשהטופס בתחתית עמוד ארוך בנייד ── -->
{#if toast}
    {#key toast}
        <div class="fixed bottom-6 left-1/2 z-[100] w-max max-w-xs md:max-w-sm ev-toast" role="status" aria-live="polite" dir="rtl">
            <div class="rounded-2xl bg-gray-900 border {toast.kind === 'success' ? 'border-emerald-500/50' : 'border-red-500/50'} shadow-2xl px-5 py-3.5 flex items-center gap-3">
                <span class="text-xl leading-none flex-shrink-0">{toast.kind === 'success' ? '✅' : '⚠️'}</span>
                <p class="flex-1 min-w-0 text-sm font-bold leading-snug {toast.kind === 'success' ? 'text-emerald-300' : 'text-red-200'}">{toast.text}</p>
            </div>
        </div>
    {/key}
{/if}

<style>
    /* אנימציית הטוסט הצף - עותק מקומי של דפוס loc-toast מדף הפרופיל */
    @keyframes evToastInOut {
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
    .ev-toast {
        animation: evToastInOut 4.2s ease-out forwards;
    }
</style>
