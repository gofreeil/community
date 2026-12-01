<script lang="ts">
    import { enhance } from '$app/forms';
    import type { PageData, ActionData } from './$types';
    import { citiesAndNeighborhoods, effectiveNeighborhoods, canonicalCity } from '$lib/neighborhoodsData';
    import { chatEntryUrl, resolveChatNeighborhood } from '$lib/neighborhoodChat';

    let { data, form }: { data: PageData; form: ActionData } = $props();

    const isSuper = $derived(data.role === 'super_admin');
    const approved = $derived((data.approvedNeighborhoods ?? []) as Array<{ name: string; city: string }>);

    // ---- פתיחת צ'אט חדש ----
    let city = $state('');
    let neighborhood = $state('');
    let title = $state('');
    let newImage = $state('');
    let imageError = $state('');
    let busy = $state(false);

    const cityOptions = Object.keys(citiesAndNeighborhoods).sort((a, b) => a.localeCompare(b, 'he'));
    const neighborhoodOptions = $derived(city ? effectiveNeighborhoods(canonicalCity(city), approved) : []);
    // אדמין שכונתי פותח רק לשכונה שלו
    const targetCity = $derived(isSuper ? city : (data.mine?.city ?? ''));
    const targetNeighborhood = $derived(isSuper ? neighborhood : (data.mine?.neighborhood ?? ''));
    const defaultTitle = $derived(resolveChatNeighborhood(targetCity, targetNeighborhood, approved)?.title ?? '');

    // ---- עריכה ----
    let editingId = $state<string | null>(null);
    let editTitle = $state('');
    let editImage = $state('');
    let editRemove = $state(false);
    let logOpenId = $state<string | null>(null);

    const err = $derived((form as { error?: string } | null)?.error ?? '');
    const okMessage = $derived(
        (form as { ok?: boolean; message?: string } | null)?.ok ? ((form as { message?: string }).message ?? '') : ''
    );

    /** תמונה → ריבוע 256 על 256 קטן (PNG, ואם גדול מדי JPEG על רקע לבן). נשמרת כתמונה מוטבעת. */
    async function toSquareDataUri(file: File): Promise<string> {
        const side = 256;
        const bitmap = await createImageBitmap(file);
        const s = Math.min(bitmap.width, bitmap.height);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = side;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas');
        ctx.drawImage(bitmap, (bitmap.width - s) / 2, (bitmap.height - s) / 2, s, s, 0, 0, side, side);
        let uri = canvas.toDataURL('image/png');
        if (uri.length > 150_000) {
            ctx.globalCompositeOperation = 'destination-over';
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, side, side);
            uri = canvas.toDataURL('image/jpeg', 0.85);
        }
        return uri;
    }

    async function pick(e: Event, set: (uri: string) => void) {
        const input = e.currentTarget as HTMLInputElement;
        const file = input.files?.[0];
        imageError = '';
        if (!file) return;
        try {
            set(await toSquareDataUri(file));
        } catch {
            imageError = 'לא הצלחנו לקרוא את התמונה. נסו קובץ PNG, JPG או WEBP.';
            input.value = '';
        }
    }

    function startEdit(r: { id: string; title: string }) {
        editingId = r.id;
        editTitle = r.title;
        editImage = '';
        editRemove = false;
        imageError = '';
    }

    function fmt(iso: string): string {
        if (!iso) return '';
        const d = new Date(iso);
        return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' });
    }

    const ACTION_LABEL: Record<string, string> = { open: 'נפתח', edit: 'נערך', close: 'נסגר', reopen: 'נפתח מחדש' };

    const submit = () => {
        busy = true;
        return async ({ result, update }: { result: { type: string }; update: () => Promise<void> }) => {
            await update();
            busy = false;
            if (result.type === 'success') {
                city = neighborhood = title = newImage = '';
                editingId = null;
            }
        };
    };
</script>

<svelte:head>
    <title>צ'אטים שכונתיים - ניהול</title>
</svelte:head>

<div class="max-w-5xl mx-auto px-3 md:px-4 py-4 md:py-8" dir="rtl">
    <header class="mb-3 flex flex-wrap items-start gap-2 justify-between">
        <div class="min-w-0">
            <h1 class="text-xl md:text-2xl font-black text-white">💬 צ'אטים שכונתיים</h1>
            <p class="text-xs md:text-sm text-gray-400">
                רק מנהל פותח צ'אט לשכונה ומגדיר לו כותרת ותמונה. תושב שנכנס לא יוצר חדר.
                שינוי כותרת או תמונה מגיע לחדר בטלוויזיה בכניסה הבאה אליו.
            </p>
        </div>
        {#if isSuper}
            <a href="/admin" class="px-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-gray-300 text-xs font-bold hover:bg-white/10">← ניהול</a>
        {/if}
    </header>

    {#if err}
        <div role="alert" class="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">{err}</div>
    {/if}
    {#if okMessage}
        <div role="status" class="mb-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">{okMessage}</div>
    {/if}
    {#if !data.available}
        <div class="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            סוג התוכן של הצ'אטים עוד לא קיים בבאקאנד, ולכן אי אפשר לפתוח צ'אט חדש. מוצגים רק צ'אטים שנפתחו לפני מסך הניהול.
        </div>
    {/if}

    <!-- פתיחת צ'אט חדש -->
    <section class="mb-4 rounded-xl bg-white/5 border border-white/10 p-3">
        <h2 class="text-sm font-black text-white mb-2">פתיחת צ'אט חדש</h2>
        {#if !isSuper && !data.mine}
            <p class="text-xs text-gray-400">לא מוגדרת לך שכונה בפרופיל, ולכן אי אפשר לפתוח צ'אט. הגדירו עיר ושכונה בפרופיל.</p>
        {:else}
            <form method="POST" action="?/open" use:enhance={submit} class="grid gap-2 md:grid-cols-3">
                {#if isSuper}
                    <label class="text-xs text-gray-300">עיר
                        <input name="city" list="chat-cities" bind:value={city} required autocomplete="off"
                               oninput={() => { neighborhood = ''; }}
                               class="mt-0.5 w-full rounded-lg bg-black/30 border border-white/15 px-2 py-1.5 text-sm text-white" />
                    </label>
                    <label class="text-xs text-gray-300">שכונה
                        <select name="neighborhood" bind:value={neighborhood} required
                                class="mt-0.5 w-full rounded-lg bg-white text-gray-900 border border-white/15 px-2 py-1.5 text-sm">
                            <option value="">בחרו שכונה</option>
                            {#each neighborhoodOptions as n (n)}<option value={n}>{n}</option>{/each}
                        </select>
                    </label>
                {:else}
                    <input type="hidden" name="city" value={data.mine?.city ?? ''} />
                    <input type="hidden" name="neighborhood" value={data.mine?.neighborhood ?? ''} />
                    <p class="md:col-span-2 text-sm text-gray-200 self-end pb-1.5">השכונה שלך: <b>{data.mine?.title}</b></p>
                {/if}
                <label class="text-xs text-gray-300">כותרת הצ'אט (עד 45 תווים)
                    <input name="title" bind:value={title} maxlength="45" placeholder={defaultTitle}
                           class="mt-0.5 w-full rounded-lg bg-black/30 border border-white/15 px-2 py-1.5 text-sm text-white" />
                </label>
                <div class="md:col-span-3 flex flex-wrap items-center gap-3">
                    <label class="text-xs text-gray-300">תמונה (אופציונלי)
                        <input type="file" accept="image/png,image/jpeg,image/webp"
                               onchange={(e) => pick(e, (u) => (newImage = u))}
                               class="mt-0.5 block text-xs text-gray-300 file:ml-2 file:rounded-md file:border-0 file:bg-white/10 file:px-2 file:py-1 file:text-xs file:text-white" />
                    </label>
                    {#if newImage}
                        <img src={newImage} alt="תצוגה מקדימה" class="w-12 h-12 rounded-full object-cover border border-white/15" />
                        <button type="button" onclick={() => (newImage = '')} class="text-xs text-gray-400 underline">הסר</button>
                    {/if}
                    <input type="hidden" name="image" value={newImage} />
                    <button type="submit" disabled={busy || !data.available || !targetCity || !targetNeighborhood}
                            class="mr-auto px-4 py-1.5 rounded-lg bg-emerald-500/80 hover:bg-emerald-500 disabled:opacity-40 text-white text-sm font-black">
                        פתיחת צ'אט
                    </button>
                </div>
                {#if imageError}<p class="md:col-span-3 text-xs text-red-300">{imageError}</p>{/if}
            </form>
            <datalist id="chat-cities">
                {#each cityOptions as c (c)}<option value={c}></option>{/each}
            </datalist>
        {/if}
    </section>

    <!-- הרשימה -->
    <section>
        <h2 class="text-sm font-black text-white mb-2">הצ'אטים ({data.rows.length})</h2>
        {#if data.rows.length === 0}
            <p class="text-sm text-gray-400">עוד לא נפתחו צ'אטים.</p>
        {/if}
        <div class="grid gap-2 md:grid-cols-2">
            {#each data.rows as r (r.key)}
                <article class="rounded-xl bg-white/5 border border-white/10 p-3 {r.status === 'closed' ? 'opacity-70' : ''}">
                    <div class="flex items-start gap-3">
                        {#if r.hasImage}
                            <img src="/api/chat/image/{r.id}?v={encodeURIComponent(r.updatedAt)}" alt="" loading="lazy"
                                 class="w-12 h-12 rounded-full object-cover border border-white/15 shrink-0" />
                        {:else}
                            <div class="w-12 h-12 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-xl shrink-0">💬</div>
                        {/if}
                        <div class="min-w-0 flex-1">
                            <div class="flex flex-wrap items-center gap-2">
                                <h3 class="font-black text-white truncate">{r.title}</h3>
                                {#if r.legacy}
                                    <span class="text-[11px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 font-bold">פתוח, בלי הגדרות</span>
                                {:else if r.status === 'open'}
                                    <span class="text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 font-bold">פתוח</span>
                                {:else}
                                    <span class="text-[11px] px-1.5 py-0.5 rounded bg-gray-500/30 text-gray-300 font-bold">סגור</span>
                                {/if}
                            </div>
                            <p class="text-xs text-gray-400">
                                {r.city} · {r.neighborhood}
                                {#if r.openedBy} · נפתח ע"י {r.openedBy}{#if r.openedAt}, {fmt(r.openedAt)}{/if}{/if}
                            </p>
                            {#if r.legacy}
                                <p class="text-xs text-amber-200/80">נפתח לפני מסך הניהול. שמרו אותו כאן כדי לערוך כותרת ותמונה ולסגור אותו.</p>
                            {/if}
                        </div>
                    </div>

                    <div class="flex flex-wrap items-center gap-2 mt-2">
                        {#if r.status === 'open'}
                            <a href={chatEntryUrl(r, 'he')} target="_blank" rel="noopener noreferrer"
                               class="px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 text-gray-200 text-xs font-bold hover:bg-white/10">לחדר ↗</a>
                        {/if}
                        {#if r.legacy}
                            <form method="POST" action="?/open" use:enhance={submit}>
                                <input type="hidden" name="city" value={r.city} />
                                <input type="hidden" name="neighborhood" value={r.neighborhood} />
                                <input type="hidden" name="title" value={r.title} />
                                <button type="submit" disabled={busy || !data.available}
                                        class="px-2.5 py-1 rounded-lg bg-amber-500/80 hover:bg-amber-500 disabled:opacity-40 text-black text-xs font-black">שמירה בניהול</button>
                            </form>
                        {:else}
                            <button type="button" onclick={() => (editingId === r.id ? (editingId = null) : startEdit(r))}
                                    class="px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 text-gray-200 text-xs font-bold hover:bg-white/10">✏️ עריכה</button>
                            <form method="POST" action={r.status === 'open' ? '?/close' : '?/reopen'} use:enhance={submit}>
                                <input type="hidden" name="id" value={r.id} />
                                <button type="submit" disabled={busy}
                                        class="px-2.5 py-1 rounded-lg border text-xs font-bold disabled:opacity-40 {r.status === 'open'
                                            ? 'bg-red-500/10 border-red-500/40 text-red-200 hover:bg-red-500/20'
                                            : 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/20'}">
                                    {r.status === 'open' ? 'סגירה' : 'פתיחה מחדש'}
                                </button>
                            </form>
                            {#if r.log.length}
                                <button type="button" onclick={() => (logOpenId = logOpenId === r.id ? null : r.id)}
                                        class="px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 text-gray-300 text-xs font-bold hover:bg-white/10">
                                    יומן ({r.log.length})
                                </button>
                            {/if}
                        {/if}
                    </div>

                    {#if editingId === r.id}
                        <form method="POST" action="?/save" use:enhance={submit} class="mt-2 grid gap-2 rounded-lg bg-black/20 border border-white/10 p-2">
                            <input type="hidden" name="id" value={r.id} />
                            <label class="text-xs text-gray-300">כותרת (עד 45 תווים)
                                <input name="title" bind:value={editTitle} maxlength="45" required
                                       class="mt-0.5 w-full rounded-lg bg-black/30 border border-white/15 px-2 py-1.5 text-sm text-white" />
                            </label>
                            <div class="flex flex-wrap items-center gap-3">
                                <label class="text-xs text-gray-300">תמונה חדשה
                                    <input type="file" accept="image/png,image/jpeg,image/webp"
                                           onchange={(e) => pick(e, (u) => { editImage = u; editRemove = false; })}
                                           class="mt-0.5 block text-xs text-gray-300 file:ml-2 file:rounded-md file:border-0 file:bg-white/10 file:px-2 file:py-1 file:text-xs file:text-white" />
                                </label>
                                {#if editImage}
                                    <img src={editImage} alt="תצוגה מקדימה" class="w-12 h-12 rounded-full object-cover border border-white/15" />
                                {/if}
                                {#if r.hasImage && !editImage}
                                    <label class="text-xs text-gray-300 flex items-center gap-1">
                                        <input type="checkbox" bind:checked={editRemove} /> הסרת התמונה הנוכחית
                                    </label>
                                {/if}
                                <input type="hidden" name="image" value={editImage} />
                                <input type="hidden" name="removeImage" value={editRemove ? '1' : ''} />
                            </div>
                            {#if imageError}<p class="text-xs text-red-300">{imageError}</p>{/if}
                            <div class="flex gap-2">
                                <button type="submit" disabled={busy}
                                        class="px-3 py-1 rounded-lg bg-emerald-500/80 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-black">שמירה</button>
                                <button type="button" onclick={() => (editingId = null)}
                                        class="px-3 py-1 rounded-lg bg-white/5 border border-white/10 text-gray-300 text-xs font-bold">ביטול</button>
                            </div>
                        </form>
                    {/if}

                    {#if logOpenId === r.id}
                        <ul class="mt-2 space-y-0.5 text-xs text-gray-300 rounded-lg bg-black/20 border border-white/10 p-2">
                            {#each [...r.log].reverse() as l, i (i)}
                                <li><span class="text-gray-500">{fmt(l.at)}</span> · <b>{l.by || 'מנהל'}</b> · {ACTION_LABEL[l.action] ?? l.action}{#if l.note} · {l.note}{/if}</li>
                            {/each}
                        </ul>
                    {/if}
                </article>
            {/each}
        </div>
    </section>
</div>
