<script lang="ts">
    import { onMount } from 'svelte';
    import { _ } from 'svelte-i18n';
    import CoaliEmbed from './CoaliEmbed.svelte';
    import ReferendumBanner from './ReferendumBanner.svelte';
    import NeighborhoodChat from './NeighborhoodChat.svelte';
    import type { ChatNeighborhood } from '$lib/neighborhoodChat';

    interface Props {
        showCoali?: boolean;
        /** השכונה שהצ'אט שלה מוצג (neighborhoodChat.ts); null = שכונה לא מוכרת, מוצגת הדוגמה */
        chatRoom?: ChatNeighborhood | null;
        loggedIn?: boolean;
    }
    let { showCoali = false, chatRoom = null, loggedIn = false }: Props = $props();

    const LS_LAST = 'stackedWindows.lastActive';

    let active: 'vote' | 'chat' = $state('vote');
    // לפני ההחלפה הראשונה החלון הקדמי הוא תנוחת פתיחה בלבד, ולא בחירה של המשתמש
    let settled = $state(false);
    let noAnim = $state(true);
    let stackEl: HTMLElement | undefined = $state();

    // Swipe state
    let isDragging = $state(false);
    let dragX = $state(0);
    let dragStartX = 0;
    let dragStartY = 0;
    let pointerId: number | null = null;
    let dragAxis: 'none' | 'horizontal' | 'vertical' = 'none';
    let suppressNextClick = false;
    const SWIPE_THRESHOLD = 55;
    const AXIS_THRESHOLD = 6;

    function onPointerDown(e: PointerEvent) {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        pointerId = e.pointerId;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        dragX = 0;
        dragAxis = 'none';
        isDragging = true;
        if (noAnim) noAnim = false;
    }

    function onPointerMove(e: PointerEvent) {
        if (!isDragging || e.pointerId !== pointerId) return;
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;

        if (dragAxis === 'none') {
            if (Math.abs(dx) < AXIS_THRESHOLD && Math.abs(dy) < AXIS_THRESHOLD) return;
            if (Math.abs(dx) > Math.abs(dy)) {
                dragAxis = 'horizontal';
                try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch {}
            } else {
                // Vertical intent - bail out so the page can scroll
                isDragging = false;
                pointerId = null;
                dragX = 0;
                return;
            }
        }

        if (dragAxis === 'horizontal') {
            const max = 220;
            const sign = Math.sign(dx);
            const abs = Math.min(Math.abs(dx), max);
            dragX = sign * abs;
        }
    }

    function endDrag() {
        const dx = dragX;
        const wasHorizontal = dragAxis === 'horizontal';
        isDragging = false;
        pointerId = null;
        dragAxis = 'none';
        dragX = 0;

        if (wasHorizontal) {
            suppressNextClick = true;
            setTimeout(() => { suppressNextClick = false; }, 50);
            if (Math.abs(dx) > SWIPE_THRESHOLD) {
                bringFront(active === 'vote' ? 'chat' : 'vote');
            }
        }
    }

    function safeBringFront(which: 'vote' | 'chat') {
        if (suppressNextClick) return;
        bringFront(which);
    }

    function onPointerUp(e: PointerEvent) {
        if (!isDragging || e.pointerId !== pointerId) return;
        endDrag();
    }

    function onPointerCancel(e: PointerEvent) {
        if (!isDragging || e.pointerId !== pointerId) return;
        endDrag();
    }

    onMount(() => {
        let target: 'vote' | 'chat' = 'vote';
        try {
            const last = localStorage.getItem(LS_LAST);
            if (last === 'vote' || last === 'chat') target = last;
        } catch {}

        // Start silently in the OPPOSITE of target (no animation on first paint).
        const opposite: 'vote' | 'chat' = target === 'vote' ? 'chat' : 'vote';
        active = opposite;

        let played = false;
        const playDemo = () => {
            if (played) return;
            played = true;
            window.removeEventListener('scroll', tryDemo);
            // Wait two frames so the initial pose paints, then start the swap - single fluid motion, no freeze.
            requestAnimationFrame(() => requestAnimationFrame(() => {
                noAnim = false;
                active = target;
                settled = true;
            }));
        };

        const tryDemo = () => {
            if (played || !stackEl) return;
            const r = stackEl.getBoundingClientRect();
            if (r.top < window.innerHeight * 0.85 && r.bottom > window.innerHeight * 0.15) {
                playDemo();
            }
        };

        // Try immediately on mount - if visible, animation kicks in without delay.
        tryDemo();
        window.addEventListener('scroll', tryDemo, { passive: true });
        return () => window.removeEventListener('scroll', tryDemo);
    });

    function bringFront(which: 'vote' | 'chat') {
        if (noAnim) noAnim = false;
        active = which;
        settled = true;
        try { localStorage.setItem(LS_LAST, which); } catch {}
    }
</script>

<div class="stack-wrap relative w-full max-w-md mx-auto overflow-hidden md:overflow-visible {noAnim ? 'no-anim' : ''}" style="perspective: 1400px;">
    <!-- Title -->
    <div class="text-center mt-4 md:mt-8 mb-3 md:mb-4">
        <h2 class="text-base md:text-3xl font-black bg-gradient-to-r from-purple-300 via-blue-300 to-cyan-300 bg-clip-text text-transparent">
            {$_('home.stacked_title')}
        </h2>
        <div class="h-px bg-gradient-to-r from-transparent via-blue-400/40 to-transparent mt-2 md:mt-3"></div>
    </div>

    <!-- 3D stack container -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- החלקה במגע להחלפת כרטיס; הניווט הנגיש הוא הכפתורים/הנקודות שמתחת -->
    <div
        bind:this={stackEl}
        class="stack-inner relative h-[520px] md:h-[670px] {isDragging ? 'dragging' : ''}"
        style="transform-style: preserve-3d; transform: translate3d({dragX}px, 0, 0);"
        onpointerdowncapture={onPointerDown}
        onpointermovecapture={onPointerMove}
        onpointerupcapture={onPointerUp}
        onpointercancelcapture={onPointerCancel}
    >
        <!-- Mobile peek tap target - outside 3D so it gets reliable hit-testing -->
        <button
            type="button"
            onclick={() => safeBringFront(active === 'vote' ? 'chat' : 'vote')}
            class="md:hidden absolute left-0 top-0 bottom-0 w-[16%] z-40 cursor-pointer bg-transparent"
            aria-label={$_('home.switch_window_aria')}
        ></button>
        <!-- VOTE card -->
        <div
            class="card absolute inset-y-0 right-0 w-[85%] md:w-auto md:inset-0 rounded-2xl overflow-hidden bg-[#0b1020] will-change-transform {active === 'vote' ? 'card-front' : 'card-back'}"
        >
            <div class="w-full h-full overflow-x-hidden overflow-y-auto no-scrollbar bg-[#0b1020]">
                {#if showCoali}
                    <CoaliEmbed />
                {:else}
                    <ReferendumBanner />
                {/if}
            </div>
            {#if active !== 'vote'}
                <button
                    type="button"
                    onclick={() => safeBringFront('vote')}
                    class="absolute inset-0 z-30 cursor-pointer"
                    aria-label={$_('home.bring_vote_aria')}
                ></button>
            {/if}
        </div>

        <!-- CHAT card -->
        <div
            class="card absolute inset-y-0 right-0 w-[85%] md:w-auto md:inset-0 rounded-2xl overflow-hidden bg-[#0b1020] will-change-transform {active === 'chat' ? 'card-front' : 'card-back'}"
        >
            <div class="w-full h-full overflow-x-hidden overflow-y-auto no-scrollbar bg-[#0b1020] p-3 flex flex-col">
                <h3 class="text-base md:text-lg font-bold text-white mb-3 text-center flex items-center justify-center gap-2 flex-shrink-0">
                    <svg class="w-5 h-5 text-blue-400" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M12 2C6.48 2 2 6.04 2 11c0 2.6 1.23 4.94 3.2 6.56-.1 1.2-.5 2.86-1.7 4.44 1.9-.2 3.7-.9 5.1-1.9 1.05.3 2.18.46 3.4.46 5.52 0 10-4.04 10-9.56S17.52 2 12 2z"/>
                    </svg>
                    {$_('home.open_chat')}
                </h3>
                <div class="flex-1 min-h-0 overflow-x-hidden overflow-y-auto no-scrollbar">
                    <NeighborhoodChat room={chatRoom} {loggedIn} front={settled && active === 'chat'} />
                </div>
            </div>
            {#if active !== 'chat'}
                <button
                    type="button"
                    onclick={() => safeBringFront('chat')}
                    class="absolute inset-0 z-30 cursor-pointer"
                    aria-label={$_('home.bring_chat_aria')}
                ></button>
            {/if}
        </div>
    </div>
</div>

<style>
    .no-scrollbar {
        scrollbar-width: none;
        -ms-overflow-style: none;
    }
    .no-scrollbar::-webkit-scrollbar {
        display: none;
        width: 0;
        height: 0;
    }
    .stack-inner {
        touch-action: pan-y;
        transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    /* כל צאצא חייב pan-y: אזור גלילה/כפתור בתוך הכרטיס עם touch-action ברירת מחדל
       גורם לדפדפן לקחת את התנועה האופקית ולשלוח pointercancel - הגרירה נקטעת */
    .stack-inner :global(*) {
        touch-action: pan-y;
    }
    .stack-inner.dragging {
        transition: none;
    }
    .card {
        backface-visibility: visible;
        transition: filter 1300ms ease, box-shadow 1300ms ease;
        will-change: transform, filter;
    }
    /* Suppress all animation/transition before the demo swap fires (prevents mount jumps) */
    .no-anim .card,
    .no-anim .card-front,
    .no-anim .card-back {
        animation: none !important;
        transition: none !important;
    }
    /* Mobile defaults - front anchored right, back peeks left inside wrap */
    .card-front {
        transform: translateX(0) translateZ(0) rotateY(0deg) scale(1);
        z-index: 20;
        filter: brightness(1) saturate(1);
        box-shadow: 0 25px 60px -10px rgba(59, 130, 246, 0.5), 0 0 0 1px rgba(255,255,255,0.08);
        animation: cardToFront 1000ms linear both;
    }
    .card-back {
        transform-origin: center center;
        transform: translateX(-22%) translateZ(-100px) rotateY(20deg) scale(0.92);
        z-index: 10;
        filter: brightness(0.45) saturate(0.7);
        box-shadow: 0 10px 30px -5px rgba(0,0,0,0.6);
        animation: cardToBack 1000ms linear both;
    }

    /* Mobile keyframes - smooth monotonic-after-peak path, no Z direction inflection mid-anim */
    @keyframes cardToFront {
        0%   { transform: translateX(-22%) translateZ(-100px) rotateY(20deg) scale(0.92); z-index: 15; }
        25%  { transform: translateX(-17%) translateZ(-30px)  rotateY(15deg) scale(0.94); z-index: 22; }
        50%  { transform: translateX(-11%) translateZ(20px)   rotateY(10deg) scale(0.96); z-index: 22; }
        75%  { transform: translateX(-5%)  translateZ(10px)   rotateY(5deg)  scale(0.98); z-index: 22; }
        100% { transform: translateX(0)    translateZ(0)      rotateY(0deg)  scale(1); z-index: 20; }
    }
    @keyframes cardToBack {
        0%   { transform: translateX(0)    translateZ(0)      rotateY(0deg)   scale(1); z-index: 18; }
        25%  { transform: translateX(5%)   translateZ(10px)   rotateY(-5deg)  scale(0.98); z-index: 12; }
        50%  { transform: translateX(7%)   translateZ(20px)   rotateY(-8deg)  scale(0.96); z-index: 12; }
        75%  { transform: translateX(-8%)  translateZ(-40px)  rotateY(10deg)  scale(0.94); z-index: 12; }
        100% { transform: translateX(-22%) translateZ(-100px) rotateY(20deg)  scale(0.92); z-index: 10; }
    }

    /* Desktop - back peeks RIGHT, full-width cards. Cards arc through forward space passing each other. */
    @media (min-width: 768px) {
        .card-back {
            transform-origin: left center;
            transform: translateX(38%) translateZ(-220px) rotateY(-28deg) scale(0.92);
        }
        /* Desktop - smooth monotonic-after-peak path, no Z direction inflection mid-anim */
        @keyframes cardToFront {
            0%   { transform: translateX(38%) translateZ(-220px) rotateY(-28deg) scale(0.92); z-index: 15; }
            25%  { transform: translateX(30%) translateZ(-110px) rotateY(-22deg) scale(0.94); z-index: 22; }
            50%  { transform: translateX(20%) translateZ(20px)   rotateY(-14deg) scale(0.97); z-index: 22; }
            75%  { transform: translateX(10%) translateZ(10px)   rotateY(-7deg)  scale(0.99); z-index: 22; }
            100% { transform: translateX(0)   translateZ(0)      rotateY(0deg)   scale(1); z-index: 20; }
        }
        @keyframes cardToBack {
            0%   { transform: translateX(0)    translateZ(0)      rotateY(0deg)   scale(1); z-index: 18; }
            25%  { transform: translateX(-7%)  translateZ(10px)   rotateY(7deg)   scale(0.99); z-index: 12; }
            50%  { transform: translateX(-10%) translateZ(20px)   rotateY(12deg)  scale(0.97); z-index: 12; }
            75%  { transform: translateX(10%)  translateZ(-110px) rotateY(-15deg) scale(0.94); z-index: 12; }
            100% { transform: translateX(38%)  translateZ(-220px) rotateY(-28deg) scale(0.92); z-index: 10; }
        }
    }
</style>
