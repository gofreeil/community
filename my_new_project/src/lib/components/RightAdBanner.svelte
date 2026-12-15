<script lang="ts">
    import { onMount } from "svelte";
    import { _ } from "svelte-i18n";
    import { adImgFit, parseAdImageFit, type AdImageFit } from "$lib/adImageFit";
    import {
        parseAdStyle, legacyAdStyle, adStyleVars, logoAnchorClass, logoFreeStyle, logoBgStyle, logoSizeStyle, titleSizeStyle, hoverLogoStyle, logoCornerSide,
        type AdStyle,
    } from "$lib/adStyle";
    import { AD_SLOT_COUNT } from "$lib/adSlots";
    import { logoClearance } from "$lib/logoClearance";

    // פרסומות של מפרסמים שאושרו - הטור הימני הוא המקום היחיד שלהן באתר.
    type ApprovedAd = {
        id: string;
        title: string;
        subtitle: string;
        cta: string;
        hover: string;
        gradient: string;
        /** לוגו המפרסם (data-url); ריק כשלא הועלה לוגו בבילדר */
        logo?: string;
        mainImage: string;
        /** מיקום+זום מהבילדר; אופציונלי — מודעות ישנות נשמרו בלעדיו */
        mainImageFit?: AdImageFit;
        /** העיצוב מהבילדר; חסר/null במודעות שנשלחו לפני שהוא נשמר */
        adStyle?: AdStyle | null;
        /** מספר המקום בטור (1..16) - נקבע במסך הניהול; חסר במודעות ותיקות */
        slot?: number;
        /** כרטיס מוצר מחנות החירות - בלי רצועת המחיר בתחתית */
        shop?: boolean;
        /** שכפל פרסומת: מקומות נוספים (1..16) שבהם אותה פרסומת מוצגת */
        extraSlots?: number[];
    };

    let { approvedAds = [] }: { approvedAds?: ApprovedAd[] } = $props();

    // העיצוב שהמפרסם קבע בבילדר הוא מה שמוצג כאן - אותו מודול משותף
    // (adStyle.ts) מנרמל אותו בשני הצדדים. מודעה שנשלחה לפני שהעיצוב
    // נשמר מקבלת את הכלל הישן (כותרת ארוכה ← לוגו מעל רצועת ה-CTA),
    // כדי שמודעות שכבר רצות על האתר לא ישנו את מראן.
    function styleOf(ad: ApprovedAd): AdStyle {
        return parseAdStyle(ad.adStyle) ?? legacyAdStyle(ad.title);
    }

    let paidAds = $derived(approvedAds.filter(a => a.mainImage));

    // עד xl הטור הימני מוסתר. כשיש פרסומת אמיתית זה היה מעלים אותה ממסכי lg,
    // ולכן במקרה כזה הטור נפתח כבר מ-lg (כמו טור אתרי הרשת שממול).
    let visibilityClass = $derived(paidAds.length > 0 ? "hidden lg:block" : "hidden xl:block");

    let currentGroup = $state(0);

    const ads = [
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-orange-500/30",
            bgColor: "bg-orange-900/10",
            hoverBorder: "hover:border-orange-500",
            hoverBg: "hover:bg-orange-900/20",
            textColor: "text-orange-400",
            hoverText: "group-hover:text-orange-200",
            buttonColor: "bg-orange-600 hover:bg-orange-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-blue-500/30",
            bgColor: "bg-blue-900/10",
            hoverBorder: "hover:border-blue-500",
            hoverBg: "hover:bg-blue-900/20",
            textColor: "text-blue-400",
            hoverText: "group-hover:text-blue-200",
            buttonColor: "bg-blue-600 hover:bg-blue-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-green-500/30",
            bgColor: "bg-green-900/10",
            hoverBorder: "hover:border-green-500",
            hoverBg: "hover:bg-green-900/20",
            textColor: "text-green-400",
            hoverText: "group-hover:text-green-200",
            buttonColor: "bg-green-600 hover:bg-green-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-amber-500/30",
            bgColor: "bg-amber-900/10",
            hoverBorder: "hover:border-amber-500",
            hoverBg: "hover:bg-amber-900/20",
            textColor: "text-amber-400",
            hoverText: "group-hover:text-amber-200",
            buttonColor: "bg-amber-600 hover:bg-amber-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-purple-500/30",
            bgColor: "bg-purple-900/10",
            hoverBorder: "hover:border-purple-500",
            hoverBg: "hover:bg-purple-900/20",
            textColor: "text-purple-400",
            hoverText: "group-hover:text-purple-200",
            buttonColor: "bg-purple-600 hover:bg-purple-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-red-500/30",
            bgColor: "bg-red-900/10",
            hoverBorder: "hover:border-red-500",
            hoverBg: "hover:bg-red-900/20",
            textColor: "text-red-400",
            hoverText: "group-hover:text-red-200",
            buttonColor: "bg-red-600 hover:bg-red-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-indigo-500/30",
            bgColor: "bg-indigo-900/10",
            hoverBorder: "hover:border-indigo-500",
            hoverBg: "hover:bg-indigo-900/20",
            textColor: "text-indigo-400",
            hoverText: "group-hover:text-indigo-200",
            buttonColor: "bg-indigo-600 hover:bg-indigo-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-teal-500/30",
            bgColor: "bg-teal-900/10",
            hoverBorder: "hover:border-teal-500",
            hoverBg: "hover:bg-teal-900/20",
            textColor: "text-teal-400",
            hoverText: "group-hover:text-teal-200",
            buttonColor: "bg-teal-600 hover:bg-teal-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-pink-500/30",
            bgColor: "bg-pink-900/10",
            hoverBorder: "hover:border-pink-500",
            hoverBg: "hover:bg-pink-900/20",
            textColor: "text-pink-400",
            hoverText: "group-hover:text-pink-200",
            buttonColor: "bg-pink-600 hover:bg-pink-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-yellow-500/30",
            bgColor: "bg-yellow-900/10",
            hoverBorder: "hover:border-yellow-500",
            hoverBg: "hover:bg-yellow-900/20",
            textColor: "text-yellow-400",
            hoverText: "group-hover:text-yellow-200",
            buttonColor: "bg-yellow-600 hover:bg-yellow-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-emerald-500/30",
            bgColor: "bg-emerald-900/10",
            hoverBorder: "hover:border-emerald-500",
            hoverBg: "hover:bg-emerald-900/20",
            textColor: "text-emerald-400",
            hoverText: "group-hover:text-emerald-200",
            buttonColor: "bg-emerald-600 hover:bg-emerald-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-fuchsia-500/30",
            bgColor: "bg-fuchsia-900/10",
            hoverBorder: "hover:border-fuchsia-500",
            hoverBg: "hover:bg-fuchsia-900/20",
            textColor: "text-fuchsia-400",
            hoverText: "group-hover:text-fuchsia-200",
            buttonColor: "bg-fuchsia-600 hover:bg-fuchsia-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-cyan-500/30",
            bgColor: "bg-cyan-900/10",
            hoverBorder: "hover:border-cyan-500",
            hoverBg: "hover:bg-cyan-900/20",
            textColor: "text-cyan-400",
            hoverText: "group-hover:text-cyan-200",
            buttonColor: "bg-cyan-600 hover:bg-cyan-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-rose-500/30",
            bgColor: "bg-rose-900/10",
            hoverBorder: "hover:border-rose-500",
            hoverBg: "hover:bg-rose-900/20",
            textColor: "text-rose-400",
            hoverText: "group-hover:text-rose-200",
            buttonColor: "bg-rose-600 hover:bg-rose-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-lime-500/30",
            bgColor: "bg-lime-900/10",
            hoverBorder: "hover:border-lime-500",
            hoverBg: "hover:bg-lime-900/20",
            textColor: "text-lime-400",
            hoverText: "group-hover:text-lime-200",
            buttonColor: "bg-lime-600 hover:bg-lime-500",
        },
        {
            text: "מקום פרסום",
            description: "יכול להיות שלך",
            borderColor: "border-sky-500/30",
            bgColor: "bg-sky-900/10",
            hoverBorder: "hover:border-sky-500",
            hoverBg: "hover:bg-sky-900/20",
            textColor: "text-sky-400",
            hoverText: "group-hover:text-sky-200",
            buttonColor: "bg-sky-600 hover:bg-sky-500",
        },
    ];

    const VIEW_MS = 7000;    // כמה זמן כל קבוצה נשארת על המסך — חצי מהקצב הישן (14 ש')
    const PER_GROUP = 4;     // כמה מקומות (פרסומות ופנויים) נראים בו-זמנית

    type BoardCell = { num: number; ad?: ApprovedAd; tpl?: (typeof ads)[number] };

    // לוח 16 המקומות בסדר מספרי: מקום שנתפס מציג את הפרסומת, מקום פנוי
    // מציג משבצת "יכול להיות שלך". פרסומת מאושרת *תופסת* מקום - סך
    // הכרטיסים הוא תמיד 16 בדיוק. המספר מגיע מהשרת (נקבע במסך הניהול);
    // מודעה ותיקה בלי מספר ממלאת את המספר הפנוי הנמוך ביותר.
    let board = $derived.by(() => {
        const taken = new Set<number>();
        for (const a of paidAds) {
            if (typeof a.slot === "number" && a.slot >= 1) taken.add(a.slot);
        }
        let nextFree = 1;
        const byNum = new Map<number, ApprovedAd>();
        const overflow: BoardCell[] = [];
        for (const a of paidAds) {
            let num = typeof a.slot === "number" && a.slot >= 1 ? a.slot : 0;
            // בלי מספר, או בהתנגשות נדירה - המספר הפנוי הנמוך ביותר
            if (num === 0 || byNum.has(num)) {
                while (taken.has(nextFree)) nextFree++;
                num = nextFree;
                taken.add(num);
            }
            if (num <= AD_SLOT_COUNT) byNum.set(num, a);
            else overflow.push({ num, ad: a });
        }
        // שכפל פרסומת: אותה פרסומת גם במקומות הנוספים שלה (למשל 2 ו-6 -
        // נשארת באותה משבצת בכל הסבב). מקום ראשי של אחרת גובר.
        for (const a of paidAds) {
            for (const n of a.extraSlots ?? []) {
                if (n >= 1 && n <= AD_SLOT_COUNT && !byNum.has(n)) byNum.set(n, a);
            }
        }
        const cells: BoardCell[] = [];
        for (let n = 1; n <= AD_SLOT_COUNT; n++) {
            const ad = byNum.get(n);
            // תבניות הצבע קבועות למספר: משבצת 7 שומרת על הצבעים שלה
            // גם כשמקומות לפניה נתפסים
            cells.push(ad ? { num: n, ad } : { num: n, tpl: ads[(n - 1) % ads.length] });
        }
        // מעבר ל-16 (גלישה) - בסוף הלוח, כדי שפרסומת לא תיעלם
        return [...cells, ...overflow];
    });
    let groupCount = $derived(Math.max(1, Math.ceil(board.length / PER_GROUP)));

    onMount(() => {
        // ההחלפה עצמה היא מיזוג שקיפות (crossfade) שקורה כולו ב-CSS -
        // כאן רק מקדמים את מספר הקבוצה, בלי מכונת מצבים של דעיכה.
        // הסבב רץ כל עוד הדף פתוח: גם הפרסומות המשולמות מתחלפות בו, ולכן
        // עצירה הייתה מקבעת קבוצה אחת ומסתירה לצמיתות את הפרסומות שבאחרות.
        const interval = setInterval(() => {
            if (groupCount <= 1) return;
            currentGroup = (currentGroup + 1) % groupCount;
        }, VIEW_MS);

        return () => clearInterval(interval);
    });

    // שינוי במספר הקבוצות תוך כדי סבב (למשל אישור פרסומת) לא משאיר את
    // הטור ריק עד לסיבוב הבא
    let safeGroup = $derived(currentGroup % groupCount);

    // הלוח בקבוצות של 4 לפי הסדר המספרי (1-4, 5-8, 9-12, 13-16). כל
    // הקבוצות מרונדרות זו על גבי זו ורק הפעילה נראית, כך שההחלפה היא
    // מיזוג עדין בין שתי שכבות ולא החלפת תוכן מול העין.
    let groups = $derived(
        Array.from({ length: groupCount }, (_, g) =>
            board.slice(g * PER_GROUP, (g + 1) * PER_GROUP),
        ),
    );
</script>

<!-- RightAdBanner.svelte -->
<aside
    aria-label={$_('components.rb_ads_aria')}
    class="{visibilityClass} w-36 flex-shrink-0 sticky top-4 h-fit pb-8 text-center"
>
    <h4
        class="text-xs font-bold text-amber-400 uppercase tracking-widest mb-2 px-2"
    >
        {$_('components.rb_marketing_content')}
    </h4>

    <!-- לוח 16 המקומות בסדר מספרי, בקבוצות של 4 (1-4, 5-8, 9-12, 13-16).
         כל הכרטיסים מתחלפים בסבב כרגיל - פרסומות ומשבצות פנויות יחד:
         פרסומת שנקבעה למקום 5 מופיעה עם קבוצת 5-8, בין 6 ל-8, וסך
         המקומות הוא 16 בדיוק. הקישור תמיד לדף הנחיתה הפנימי /ads/<id>.
         כל הקבוצות שוכבות זו על זו באותו תא grid; ההחלפה היא מיזוג
         שקיפות איטי בין השכבות - בלי רגע ריק ובלי קפיצות תוכן. -->
    <div class="ads-stage">
        {#each groups as grp, gi}
        <div class="space-y-3 ads-group" class:active={gi === safeGroup}>
        {#each grp as cell (cell.num)}
            {#if cell.ad}
                {@const ad = cell.ad}
                {@const st = styleOf(ad)}
                {@const cornerSide = logoCornerSide(st, Boolean(ad.logo))}
                {#if st.readyMade}
                <!-- פרסומת מוכנה: התמונה שהמפרסם עיצב בעצמו, כמו שהיא. 3:10 =
                     144×480, המידות שהבילדר מבקש (READY_MADE_DESKTOP). contain:
                     קובץ ביחס אחר מקבל פסים כהים ולא נחתך לו הטקסט. -->
                <a
                    href="/ads/{ad.id}"
                    aria-label={ad.title}
                    class="relative block aspect-[3/10] w-full overflow-hidden rounded-lg bg-gray-900 shadow-lg transition-transform hover:scale-105"
                >
                    <img
                        src={ad.mainImage}
                        alt={ad.title}
                        loading="lazy"
                        decoding="async"
                        class="h-full w-full object-contain"
                    />
                </a>
                {:else}
                <a
                    href="/ads/{ad.id}"
                    aria-label="{ad.title} – {ad.subtitle}"
                    class="block overflow-hidden rounded-lg shadow-lg transition-transform hover:scale-105 group relative"
                    style={adStyleVars(st)}
                >
                    <!-- aspect-[144/450] = בדיוק היחס שהבילדר מציג בתצוגה החיה
                         (live-demo-img-wrap). המפרסם מכוון שם מיקום וזום על מסגרת
                         צרה וגבוהה, ולכן חייבים לשמור את אותו יחס - אחרת החיתוך
                         שהוא בחר נשבר. -->
                    <!-- הכותרת ותת-הכותרת עוקפות את הלוגו בכל מיקום שלו (logoClearance) -->
                    <div class="relative overflow-hidden w-full aspect-[144/450]" use:logoClearance={ad}>
                        <div class="absolute inset-0 overflow-hidden">
                            <!-- המיקום/זום שנבחרו בבילדר מוחלים גם כאן — הדמו הוא מה שרואים -->
                            <img
                                src={ad.mainImage}
                                alt={ad.title}
                                loading="lazy"
                                decoding="async"
                                class="w-full h-full object-cover transition-opacity duration-[1500ms] group-hover:opacity-0"
                                use:adImgFit={parseAdImageFit(ad.mainImageFit)}
                            />
                        </div>
                        <!-- כותרת, רצועה אלכסונית, תת-כותרת ולוגו - אותן שכבות בדיוק
                             של התצוגה החיה בבילדר. בלעדיהן הכרטיס היה תמונה חשופה,
                             והמפרסם לא רואה את השם שלו על המסך אלא רק בריחוף
                             (ובנייד - אף פעם). -->
                        <div
                            class="promo-diag bg-gradient-to-br {ad.gradient} transition-opacity duration-[1500ms] group-hover:opacity-0"
                        ></div>
                        <div
                            class="promo-title-top transition-opacity duration-[1500ms] group-hover:opacity-0"
                            class:has-corner-logo-right={cornerSide === 'right'}
                            class:has-corner-logo-left={cornerSide === 'left'}
                            style="transform: translateY({st.titleOffsetY}px);"
                        >
                            <h3 class="promo-title" style="color: {st.titleColor};{titleSizeStyle(st.titleFontSize)}"><span class="logo-avoid" aria-hidden="true"></span>{ad.title}</h3>
                        </div>
                        {#if ad.subtitle}
                            <div class="promo-sub-wrap transition-opacity duration-[1500ms] group-hover:opacity-0">
                                <p class="promo-sub"><span class="logo-avoid" data-anchor="bottom" aria-hidden="true"></span>{ad.subtitle}</p>
                            </div>
                        {/if}
                        {#if ad.logo}
                            <img
                                src={ad.logo}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                data-ad-logo
                                class="promo-logo {logoAnchorClass(st, 'promo')} {st.logoShape === 'circle' ? 'promo-logo-circle' : ''}
                                       transition-opacity duration-[1500ms] group-hover:opacity-0"
                                style={logoFreeStyle(st) + logoBgStyle(st.logoBg) + logoSizeStyle(st.logoSize)}
                            />
                        {/if}
                        <div
                            class="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-[1500ms] flex items-center justify-center bg-black/60 backdrop-blur-sm"
                        >
                            <div class="relative z-10 text-center px-3">
                                <h3 class="text-white font-bold text-sm mb-1">{ad.title}</h3>
                                <p class="text-gray-200 text-xs">{ad.subtitle}</p>
                            </div>
                            {#if ad.logo && st.hoverLogo}
                                <img src={ad.logo} alt="" class="bg-white p-[3px] shadow-md" style={hoverLogoStyle(st, logoBgStyle(st.logoBg))} />
                            {/if}
                        </div>
                    </div>
                    <!-- כרטיס מוצר מהחנות - בלי רצועת המחיר ("₪.. · לצפייה בחנות").
                         גם פרסומת שטקסט הכפתור שלה נמחק מוצגת בלי רצועה -->
                    {#if !ad.shop && ad.cta}
                    <div class="relative group/cta bg-gradient-to-r {ad.gradient} p-2.5 text-center">
                        <p class="text-white font-bold text-xs leading-tight">{ad.cta || ad.title}</p>
                        {#if ad.hover}
                            <!-- pre-line + w-max: משפט בשורה אחת נשאר בשורה אחת, אבל ירידות שורה
                                 שהמפרסם הקליד נשמרות, וטקסט ארוך נגמר ב-max-w במקום לגלוש -->
                            <span class="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover/cta:block
                                         bg-gray-900 text-white text-xs font-bold rounded-lg px-3 py-1.5
                                         whitespace-pre-line w-max max-w-[15rem] text-center
                                         border border-white/10 shadow-xl pointer-events-none z-50">
                                {ad.hover}
                            </span>
                        {/if}
                    </div>
                    {/if}
                </a>
                {/if}
            {:else if cell.tpl}
                {@const ad = cell.tpl}
                <a
                    href="/about/advertise"
                    aria-label="מקום פרסום פנוי — לחצו לפרטים על פרסום באתר"
                    class="h-[490px] flex flex-col items-center justify-center rounded-2xl border-2 border-dashed {ad.borderColor} {ad.bgColor} p-3 text-center transition-all {ad.hoverBorder} {ad.hoverBg} group duration-700 relative overflow-hidden"
                >
                <!-- מספר המקום הפנוי - בדיוק המספרים שלא נתפסו ע"י פרסומות -->
                <div
                    class="absolute top-3 right-3 text-sm font-black text-white/60 bg-white/10 px-3 py-1 rounded-full border border-white/5 backdrop-blur-sm shadow-sm"
                >
                    {cell.num}
                </div>

                <div
                    class="flex flex-col items-center justify-between h-full py-6 relative overflow-hidden w-full"
                >
                    <div
                        class="text-3xl mt-4 z-10 transition-transform group-hover:scale-125 duration-300"
                    >
                        📢
                    </div>

                    <div
                        class="absolute inset-0 flex items-center justify-center pointer-events-none"
                    >
                        <div
                            class="-rotate-90 flex items-center gap-3 whitespace-nowrap transform origin-center"
                        >
                            <span
                                class="text-2xl font-black {ad.textColor} {ad.hoverText} tracking-wider drop-shadow-sm"
                            >
                                {$_('components.rb_this_ad_space')}
                            </span>
                            <span
                                class="text-base font-bold {ad.textColor} {ad.hoverText} opacity-90 drop-shadow-sm"
                            >
                                {$_('components.rb_could_be_yours')}
                            </span>
                        </div>
                    </div>

                    <span
                        class="mb-4 z-10 rounded-full {ad.buttonColor} px-5 py-2 text-sm font-bold text-white shadow-xl transition-transform hover:scale-105"
                    >
                        {$_('components.rb_details')}
                    </span>
                </div>
                </a>
            {/if}
        {/each}
        </div>
        {/each}
    </div>
</aside>

<style>
    /* מעבר עדין בין קבוצות הלוח: כל הקבוצות שוכבות זו על זו באותו תא
       grid, וההחלפה היא מיזוג שקיפות איטי (crossfade) - הקבוצה הנכנסת
       מופיעה בהדרגה בזמן שהיוצאת נמוגה. אין רגע שבו הטור ריק, אין הבזק
       ואין שום תזוזה. ה-visibility של השכבה היוצאת מתעכב עד סוף המיזוג
       כדי שתדעך עד הסוף, ורק אז תצא מהמסמך הנגיש ומהפוקוס. */
    .ads-stage {
        display: grid;
    }
    .ads-group {
        grid-area: 1 / 1;
        opacity: 0;
        visibility: hidden;
        pointer-events: none;
        transition:
            opacity 1800ms ease-in-out,
            visibility 0s linear 1800ms;
    }
    .ads-group.active {
        opacity: 1;
        visibility: visible;
        pointer-events: auto;
        transition: opacity 1800ms ease-in-out;
    }
    @media (prefers-reduced-motion: reduce) {
        .ads-group,
        .ads-group.active {
            transition: none;
        }
    }

    /* שמות המחלקות מתחילים ב-promo ולא ב-ad בכוונה: EasyList מכילה כלל
       קוסמטי גנרי `##.ad-title` שמסתיר כל אלמנט עם המחלקה הזאת בכל אתר.
       עם השם הישן חוסמי פרסומות מחקו את כותרת המפרסם וְהשאירו פס שחור ריק,
       בזמן שכל שאר הכרטיס - תמונה, לוגו, תת-כותרת ו-CTA - נשאר על המסך. */
    /* כותרת ולוגו של פרסומת מאושרת — הערכים זהים ל-.pro-title-top/.pro-title/.promo-logo
       שבבילדר, כי מסגרת התצוגה החיה שם רחבה 140px והמשבצת כאן 144px. */
    .promo-title-top {
        position: absolute;
        inset-inline: 0;
        top: 0;
        z-index: 5;
        padding: 0.55rem 0.7rem 0.85rem;
        text-align: center;
        background: linear-gradient(
            180deg,
            rgba(0, 0, 0, 0.78) 0%,
            rgba(0, 0, 0, 0.45) 55%,
            rgba(0, 0, 0, 0) 100%
        );
        pointer-events: none;
    }
    /* לוגו בפינה העליונה יושב באותו גובה של הכותרת. בלי שמירת המקום הזאת
       הוא היה מכסה את המילה האחרונה - המשבצת רחבה 144px בלבד.
       padding פיזי ולא inset-inline: הדף כולו RTL, והקצה הלוגי הפוך
       לצד שבו הלוגו באמת נמצא. אותם כללים בדיוק קיימים בבילדר. */
    .promo-title-top.has-corner-logo-right {
        padding-right: 46px;
    }
    .promo-title-top.has-corner-logo-left {
        padding-left: 46px;
    }

    /* הרצועה האלכסונית שמתחת לתמונה - אותו clip-path של .pro-diag בבילדר.
       המשתנים --diag-top-* נקבעים רק בעמוד הבילדר; כאן נופלים לברירת
       המחדל, שהיא בדיוק מה שהמפרסם רואה כשהוא לא נוגע בגובה הרצועה. */
    .promo-diag {
        position: absolute;
        inset: 0;
        clip-path: polygon(
            0 var(--diag-top-left, 88%),
            100% var(--diag-top-right, 78%),
            100% 100%,
            0 100%
        );
        opacity: 0.96;
        pointer-events: none;
    }
    /* פס הברק הלבן שחוצה את האלכסון */
    .promo-diag::after {
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(
            125deg,
            transparent 30%,
            rgba(255, 255, 255, 0.18) 45%,
            transparent 60%
        );
        pointer-events: none;
    }
    /* גודל/רווח/יישור מגיעים מ-adStyleVars — מה שהמפרסם כיוון בשלב 5.
       ה-fallback הוא הערך שהיה קבוע כאן, כדי שמודעות ותיקות לא ישתנו. */
    .promo-sub-wrap {
        position: absolute;
        inset-inline: 0;
        bottom: 0;
        z-index: 4;
        padding: 0.55rem 0.7rem 1.1rem;
        text-align: var(--sub-align, right);
        pointer-events: none;
    }
    .promo-sub {
        margin: 0;
        color: rgba(255, 255, 255, 0.95);
        font-weight: 600;
        font-size: var(--sub-size, 0.88rem);
        line-height: var(--sub-lh, 1.3);
        text-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
    }
    /* משולש בלתי-נראה שגורם לשורה הראשונה להתקצר לפי שיפוע האלכסון.
       כשהלוגו בצד שמאל, logoClearance מחליף אותו ב-float משולב ומכבה
       אותו דרך --logo-avoid-tri. */
    .promo-sub::before {
        content: "";
        display: var(--logo-avoid-tri, block);
        float: left;
        width: 28%;
        height: 1.35em;
        shape-outside: polygon(0 0, 100% 0, 0 100%);
    }
    .promo-title {
        margin: 0;
        color: white;
        font-weight: 900;
        font-size: 1.15rem;
        line-height: 1.15;
        letter-spacing: 0.005em;
        text-shadow: 0 2px 10px rgba(0, 0, 0, 0.85), 0 1px 2px rgba(0, 0, 0, 0.95);
    }
    /* ה-float שגורם לטקסט לעקוף את הלוגו - מוצג ומוצב רק ע"י logoClearance */
    .logo-avoid {
        display: none;
    }
    .promo-logo {
        position: absolute;
        z-index: 6;
        width: 36px;
        height: 36px;
        border-radius: 6px;
        background: white;
        padding: 3px;
        object-fit: contain;
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
    }
    /* right/left פיזיים - כמו בבילדר. עם inset-inline-end הלוגו קפץ לצד
       שמאל, כי הדף RTL והקצה הלוגי שם הוא שמאל. */
    .promo-logo-right {
        top: 6px;
        right: 6px;
        left: auto;
    }
    .promo-logo-left {
        top: 6px;
        left: 6px;
        right: auto;
    }
    /* עוגן "מעל ה-CTA": הלוגו רוכב על הפינה הימנית של הרצועה האלכסונית,
       מרכזו על --diag-top-right (18px = חצי מגובה הלוגו) - כמו .ad-logo-cta
       בבילדר. */
    .promo-logo-cta {
        top: auto;
        bottom: calc(100% - var(--diag-top-right, 78%) - 18px);
        right: 6px;
        left: auto;
    }
    /* מיקום חופשי שהמפרסם גרר: הנקודה המדויקת מגיעה ב-style inline */
    .promo-logo-free {
        top: auto;
        bottom: auto;
        right: auto;
        left: auto;
    }
    .promo-logo-circle {
        border-radius: 50%;
    }
</style>
