<script lang="ts">
    import { onDestroy, onMount, untrack } from 'svelte';
    import { _, locale } from 'svelte-i18n';
    import { chatEntryUrl, type ChatNeighborhood } from '$lib/neighborhoodChat';

    interface Props {
        /** השכונה שהצ'אט שלה מוצג; null = שכונה לא מוכרת, ומוצגת הדוגמה */
        room?: ChatNeighborhood | null;
        loggedIn?: boolean;
        /** חלון הצ'אט הוא הקדמי בערימת החלונות (StackedWindows) */
        front?: boolean;
    }
    let { room = null, loggedIn = false, front = false }: Props = $props();

    // הצ'אט החי כבד, ולכן בפעם הראשונה נטען רק בלחיצה. מי שכבר פתח אותו בדפדפן הזה מקבל אותו פתוח
    // לבד כשחלון הצ'אט מוצג על המסך. נשמר לפי כתובת החדר, כך שמעבר לשכונה אחרת סוגר אותו.
    let openedUrl = $state('');
    const entryUrl = $derived(room ? chatEntryUrl(room, $locale?.startsWith('en') ? 'en' : 'he') : '');
    const opened = $derived(entryUrl !== '' && openedUrl === entryUrl);

    // דפי הצ'אט באתר הטלוויזיה שולחים "נטענתי" לדף שמסביב. דף שגיאה של הדפדפן (למשל כשהרשת נפלה לרגע)
    // לא שולח כלום, ואי אפשר לראות אותו מבחוץ; לכן טעינה בלי ההודעה היא כישלון, והמסגרת נטענת שוב לבד.
    const RETRY_AFTER_MS = [1500, 5000];
    const SIGNAL_GRACE_MS = 2000;
    // הדף הגיע אבל אירוע הטעינה מתעכב (רשת איטית): לא משאירים את "טוען" מעליו
    const SHOW_ANYWAY_MS = 15000;
    // שום סימן חיים: הטעינה תקועה
    const STUCK_MS = 45000;

    let attempt = $state(0); // מפתח המסגרת: שינוי שלו טוען אותה מחדש
    let status = $state<'loading' | 'shown' | 'failed'>('loading');
    let frame = $state<HTMLIFrameElement>();
    let signalled = false; // הגיעה הודעה מהדף שבטעינה
    let chatReached = false; // הצ'אט עצמו הגיע: מעברים בתוכו אחר כך כבר לא נבדקים
    let retries = 0;
    type Timer = ReturnType<typeof setTimeout> | undefined;
    let stuckTimer: Timer, graceTimer: Timer, showTimer: Timer, retryTimer: Timer;

    function clearTimers() {
        for (const timer of [stuckTimer, graceTimer, showTimer, retryTimer]) clearTimeout(timer);
        stuckTimer = graceTimer = showTimer = retryTimer = undefined;
    }

    function startLoading() {
        clearTimers();
        signalled = false;
        chatReached = false;
        status = 'loading';
        stuckTimer = setTimeout(loadFailed, STUCK_MS);
    }

    function reload() {
        attempt += 1;
        startLoading();
    }

    function show() {
        clearTimers();
        status = 'shown';
    }

    function loadFailed() {
        clearTimers();
        if (retries < RETRY_AFTER_MS.length) {
            status = 'loading';
            retryTimer = setTimeout(reload, RETRY_AFTER_MS[retries++]);
        } else {
            status = 'failed';
        }
    }

    // לחיצה על "נסה שוב", או שהרשת או הדף חזרו
    function retryNow() {
        retries = 0;
        reload();
    }

    function onMessage(event: MessageEvent) {
        if (!opened || !frame || event.source !== frame.contentWindow || event.origin !== new URL(entryUrl).origin) return;
        if (event.data?.source !== 'yl-chat' || event.data.type !== 'ready') return;
        signalled = true;
        if (event.data.page === 'chat') {
            chatReached = true;
            retries = 0;
        }
        if (status === 'shown') return;
        // הטעינה כבר הסתיימה וחיכינו רק להודעה (או שכבר ויתרנו): הדף כאן
        if (graceTimer || retryTimer || status === 'failed') {
            signalled = false;
            show();
        } else {
            clearTimeout(stuckTimer);
            showTimer ??= setTimeout(show, SHOW_ANYWAY_MS);
        }
    }

    // דף של אתר הקהילה עצמו (למשל מסך הכניסה) גלוי לנו, והוא לא שולח הודעה
    function showsOwnPage() {
        try {
            return !!frame?.contentDocument && frame.contentWindow?.location.href !== 'about:blank';
        } catch {
            return false;
        }
    }

    function onFrameLoad() {
        if (chatReached || signalled || showsOwnPage()) {
            signalled = false;
            show();
        } else {
            // מסתירים מיד, כדי שדף שגיאה לא יבהב; ההודעה, אם תגיע, תציג את הדף
            status = 'loading';
            clearTimeout(graceTimer);
            graceTimer = setTimeout(loadFailed, SIGNAL_GRACE_MS);
        }
    }

    function onOnline() {
        if (opened && status !== 'shown') retryNow();
    }

    function onVisibility() {
        if (!document.hidden && opened && status === 'failed') retryNow();
    }

    const USED_KEY = 'neighborhoodChat.used';
    let wrapper = $state<HTMLElement>();
    let inView = $state(false);

    function usedBefore() {
        try { return localStorage.getItem(USED_KEY) === '1'; } catch { return false; }
    }

    function openChat() {
        if (!entryUrl) return;
        openedUrl = entryUrl;
        try { localStorage.setItem(USED_KEY, '1'); } catch { /* מצב פרטי: פשוט תוצג שוב הכפתור */ }
        retries = 0;
        startLoading();
    }

    // בדף הבית יש שני עותקים של ערימת החלונות (נייד ודסקטופ). המוסתר אף פעם לא "על המסך",
    // ולכן רק הגלוי נפתח (שתי מסגרות במקביל מתנגשות בכניסה לטלוויזיה).
    onMount(() => {
        if (!wrapper || !('IntersectionObserver' in window)) return;
        const observer = new IntersectionObserver(
            (entries) => { inView = entries[entries.length - 1].intersectionRatio >= 0.5; },
            { threshold: [0, 0.5] }
        );
        observer.observe(wrapper);
        return () => observer.disconnect();
    });

    $effect(() => {
        if (front && inView && loggedIn && entryUrl && !opened && usedBefore()) untrack(openChat);
    });

    // מעבר לשכונה אחרת סוגר את הצ'אט: לא ממשיכים לנסות לטעון אותו
    $effect(() => {
        if (!opened) clearTimers();
    });

    onDestroy(clearTimers);

    interface ChatMessage {
        id: number;
        name: string;
        text: string;
        time: string;
    }

    // מוקאפ בלבד - הודעות לדוגמה, ללא חיבור לבאקהנד
    const messages: ChatMessage[] = [
        { id: 1, name: 'דנה כהן', text: 'מישהו יודע למה הכביש חסום הבוקר ליד הכיכר?', time: '08:15' },
        { id: 2, name: 'משה לוי', text: 'עבודות תשתית, אמרו שזה ייפתח בערך בעשר 🙂', time: '08:22' },
        { id: 3, name: 'רבקה פרידמן', text: 'אביגיל שינתה לסטטוס יולדת - היכן מצטרפים לבישולים עבורה?', time: '09:10' },
        { id: 4, name: 'יוסי אברהם', text: 'יש חשוד שמסתובב ליד גן הילדים, מי פנוי להגיע להראות שם נוכחות?', time: '09:48' }
    ];

    function initials(n: string) {
        return n.trim()[0] || '🙂';
    }
</script>

<svelte:window onmessage={onMessage} ononline={onOnline} />
<svelte:document onvisibilitychange={onVisibility} />

<div class="chat-wrapper" dir="rtl" bind:this={wrapper}>
    {#if opened}
        <!-- הצ'אט החי של השכונה (חדר Chat2 באתר הטלוויזיה) -->
        <div class="live-bar">
            <a href={entryUrl} target="_blank" rel="noopener" class="live-link">
                {$_('components.nc_open_new_tab')} <span aria-hidden="true">↗</span>
            </a>
        </div>
        <div class="live-frame">
            {#if status === 'loading'}
                <p class="live-loading" role="status">{$_('components.nc_loading')}</p>
            {:else if status === 'failed'}
                <div class="live-failed" role="alert">
                    <p>{$_('components.nc_failed')}</p>
                    <button type="button" class="open-btn" onclick={retryNow}>{$_('components.nc_retry')}</button>
                </div>
            {/if}
            {#key attempt}
                <iframe
                    bind:this={frame}
                    src={entryUrl}
                    title={$_('components.nc_frame_title')}
                    class:shown={status === 'shown'}
                    onload={onFrameLoad}
                ></iframe>
            {/key}
        </div>
    {:else}
        <div class="mb-3 p-3 bg-blue-900/20 rounded-lg border border-blue-500/30">
            <div class="flex items-center gap-2 mb-1">
                <svg class="w-5 h-5 text-blue-400" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 2C6.48 2 2 6.04 2 11c0 2.6 1.23 4.94 3.2 6.56-.1 1.2-.5 2.86-1.7 4.44 1.9-.2 3.7-.9 5.1-1.9 1.05.3 2.18.46 3.4.46 5.52 0 10-4.04 10-9.56S17.52 2 12 2z"/>
                </svg>
                <h4 class="text-white font-bold">{$_('components.nc_header')}</h4>
            </div>
            <p class="text-gray-400 text-sm">
                {$_('components.nc_subtitle')}
            </p>
        </div>

        {#if room !== null}
            <!-- לשכונה יש צ'אט חי: נטען רק בלחיצה, ורק למי שמחובר -->
            <div class="live-start">
                {#if loggedIn}
                    <button type="button" class="open-btn" onclick={openChat}>
                        {$_('components.nc_open')}
                    </button>
                {:else}
                    <a class="open-btn" href="/login?redirect=%2F">
                        {$_('components.nc_login_to_join')}
                    </a>
                {/if}
            </div>
        {:else}
            <div class="messages no-scrollbar">
                {#each messages as msg (msg.id)}
                    <div class="msg">
                        <div class="avatar">{initials(msg.name)}</div>
                        <div class="bubble">
                            <div class="bubble-head">
                                <span class="msg-name">{msg.name}</span>
                                <span class="msg-time">{msg.time}</span>
                            </div>
                            <p class="msg-text">{msg.text}</p>
                        </div>
                    </div>
                {/each}
            </div>

            <div class="composer">
                <input
                    type="text"
                    placeholder={$_('components.nc_message_placeholder')}
                    class="text-input"
                    aria-label={$_('components.nc_message_aria')}
                    disabled
                />
                <button type="button" class="send-btn" aria-label={$_('components.nc_send_aria')} disabled>
                    {$_('components.nc_send')}
                </button>
            </div>
            <p class="soon-note">{$_('components.nc_soon')}</p>
        {/if}
    {/if}
</div>

<style>
    .chat-wrapper {
        width: 100%;
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
    }
    .no-scrollbar {
        scrollbar-width: none;
        -ms-overflow-style: none;
    }
    .no-scrollbar::-webkit-scrollbar {
        display: none;
        width: 0;
    }
    .messages {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 0.6rem;
        padding: 0.25rem;
    }
    .msg {
        display: flex;
        gap: 0.5rem;
        align-items: flex-start;
    }
    .avatar {
        flex-shrink: 0;
        width: 2rem;
        height: 2rem;
        border-radius: 9999px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-weight: 700;
        color: #fff;
        background: linear-gradient(135deg, #6366f1, #ec4899);
        font-size: 0.85rem;
    }
    .bubble {
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 0.9rem;
        padding: 0.45rem 0.7rem;
        max-width: 85%;
    }
    .bubble-head {
        display: flex;
        align-items: baseline;
        gap: 0.5rem;
        margin-bottom: 0.15rem;
    }
    .msg-name {
        font-weight: 700;
        font-size: 0.8rem;
        background: linear-gradient(to right, #c4b5fd, #93c5fd);
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
    }
    .msg-time {
        font-size: 0.65rem;
        color: #64748b;
    }
    .msg-text {
        color: #e2e8f0;
        font-size: 0.875rem;
        line-height: 1.35;
        word-break: break-word;
    }
    .composer {
        flex-shrink: 0;
        display: flex;
        gap: 0.4rem;
        padding-top: 0.5rem;
    }
    .text-input {
        flex: 1;
        min-width: 0;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 0.6rem;
        padding: 0.45rem 0.7rem;
        color: #fff;
        font-size: 0.85rem;
        outline: none;
    }
    .send-btn {
        flex-shrink: 0;
        background: linear-gradient(135deg, #6366f1, #ec4899);
        color: #fff;
        font-weight: 700;
        font-size: 0.85rem;
        border-radius: 0.6rem;
        padding: 0.45rem 1rem;
    }
    .composer input:disabled,
    .send-btn:disabled {
        opacity: 0.5;
    }
    .soon-note {
        flex-shrink: 0;
        text-align: center;
        color: #64748b;
        font-size: 0.7rem;
        margin-top: 0.35rem;
    }

    /* ----- הצ'אט החי ----- */
    .live-start {
        flex: 1;
        min-height: 0;
        display: flex;
        align-items: center;
        justify-content: center;
    }
    .open-btn {
        background: linear-gradient(135deg, #6366f1, #ec4899);
        color: #fff;
        font-weight: 700;
        font-size: 0.95rem;
        border-radius: 0.75rem;
        padding: 0.7rem 1.4rem;
        text-align: center;
        box-shadow: 0 8px 24px -8px rgba(99, 102, 241, 0.7);
        transition: filter 150ms ease, transform 150ms ease;
    }
    .open-btn:hover {
        filter: brightness(1.12);
    }
    .open-btn:active {
        transform: scale(0.97);
    }
    .live-bar {
        flex-shrink: 0;
        display: flex;
        justify-content: flex-end;
        padding-bottom: 0.3rem;
    }
    .live-link {
        color: #93c5fd;
        font-size: 0.72rem;
    }
    .live-link:hover {
        text-decoration: underline;
    }
    /* טלפון: הקישור "פתיחה בחלון מלא" גדול מספיק לאצבע */
    @media (pointer: coarse) {
        .live-link {
            padding: 0.4rem 0.5rem;
            font-size: 0.8rem;
        }
        .live-bar {
            padding-bottom: 0;
        }
    }
    .live-frame {
        position: relative;
        flex: 1;
        min-height: 0;
        border-radius: 0.75rem;
        overflow: hidden;
        /* דף הצ'אט שקוף: הצבע הזה הוא הרקע שלו */
        background: #0b1020;
        border: 1px solid rgba(255, 255, 255, 0.08);
    }
    .live-frame iframe {
        display: block;
        width: 100%;
        height: 100%;
        border: 0;
        opacity: 0;
        transition: opacity 200ms ease;
    }
    .live-frame iframe:not(.shown) {
        pointer-events: none;
    }
    .live-frame iframe.shown {
        opacity: 1;
    }
    .live-failed {
        position: absolute;
        inset: 0;
        /* מעל המסגרת השקופה */
        z-index: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 0.75rem;
        color: #94a3b8;
        font-size: 0.9rem;
    }
    .live-loading {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        color: #94a3b8;
        font-size: 0.85rem;
    }
</style>
