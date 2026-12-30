// ============================================================
// itemCategories.ts — מה נחשב "פריט תוכן" באוסף ה-items המשותף.
//
// אוסף ה-item ב-Strapi הוא האוסף המשותף של *משפחת* האתרים המסונכרנים:
//   קהילה בשכונה (ה-hub) + הגמ"ח הארצי + פינת האבדות + בעלי מקצוע
//   (+ אתר השידוכין בעתיד).
// הסנכרון הדו-כיווני הוא תכונה מכוונת: פריט שעולה באחד מהאתרים מופיע גם
// אצל האחרים ועל המפה כאן, ולהיפך.
//
// ולכן — אסור לסנן לפי רשימת-היתר של קטגוריות הקהילה בלבד! קטגוריה של
// אתר-אחות (למשל 'lost_and_found' של פינת האבדות, שיש לה זרימה ייעודית
// ואינה ב-categoryConfig) חייבת לזרום פנימה אוטומטית, וכך גם כל קטגוריה
// חדשה שאתר-אחות יוסיף בעתיד.
//
// לכן הסינון הוא רשימת-חסימה בלבד:
//   1. קטגוריות מערכת — רשומות פנימיות (הודעות, בקשות, סקרים), לא תוכן.
//   2. קטגוריות של מוצר זר שחלק בטעות את אותו אוסף.
//   3. רשומות תשתית של אתר-אחות, בקידומת '__' (קונפיגורציה/מונים, לא תוכן).
// ============================================================

/** רשומות מערכת — התראות/בקשות/סקרים פנימיים, לא תוכן שהעלה משתמש. */
export const SYSTEM_CATEGORIES: ReadonlySet<string> = new Set([
	'message', 'admin_alert', 'poll', 'emergency_team', 'raise_hand',
	'singles_access', 'singles_request', 'shabbat_report', 'shabbat_request',
	'location_request', 'user_feedback', 'vaad_member', 'wish',
]);

/**
 * תקשורת פרטית ורשומות בקשה אישיות — אסור שיוגשו במסלולים ציבוריים:
 * דף פריט, payload של דף הבית, חיפוש, GET /api/items ו-sitemap.
 * תת-קבוצה של SYSTEM_CATEGORIES (+ wish, שמוצג רק ככרטיס טקסט בכותל המשאלות).
 * בכוונה *לא* כאן: raise_hand (פין במפה שמנווט לדף הפריט), emergency_team
 * ו-vaad_member (רשימות שכונתיות גלויות), poll (סקרים ציבוריים).
 */
export const PRIVATE_CATEGORIES: ReadonlySet<string> = new Set([
	'message', 'admin_alert', 'user_feedback', 'location_request',
	'singles_request', 'singles_access', 'shabbat_report', 'shabbat_request',
	'wish',
]);

/**
 * קידומת namespace לרשומות תשתית של אתרי המשפחה — קונפיגורציה/מונים ששמורים
 * באוסף המשותף ואינם תוכן (למשל '__ng_admin', '__ng_stats' של הגמ"ח הארצי).
 * חסימה לפי קידומת ולא לפי רשימה: כל רשומה כזו שאתר-אחות יוסיף בעתיד נחסמת
 * מאליה, בלי לעדכן כאן דבר.
 */
const INTERNAL_PREFIX = '__';

/** רשומת תשתית פנימית של אתר-אחות — לא תוכן ולא מוצגת בשום מסלול ציבורי. */
export function isInternalCategory(category: string | null | undefined): boolean {
	return !!category && category.startsWith(INTERNAL_PREFIX);
}

/**
 * כל singles_* (בקשות, התאמות, הצעות שידוך) הוא מידע אישי של שני אנשים. לפי קידומת ולא
 * לפי רשימה: 'singles_suggestion' חסר ברשימה, וההצעות יצאו ב-/api/items הציבורי.
 */
const SINGLES_PREFIX = 'singles_';

/** אסור להגיש במסלולים ציבוריים — תקשורת פרטית או רשומת תשתית. */
export function isPrivateCategory(category: string | null | undefined): boolean {
	return !!category && (PRIVATE_CATEGORIES.has(category) || category.startsWith(SINGLES_PREFIX) || isInternalCategory(category));
}

/**
 * קטגוריות של אתרים שאינם חלק מהמשפחה המסונכרנת.
 * 'pr_official' = אתר הדירוג הציבורי (public-rating-il) — מוצר נפרד לגמרי
 * שחלק בטעות את אוסף ה-items. הוא מבודד ל-collection `pr-item` בבאקאנד;
 * ההחרגה כאן היא הגנה זמנית עד שהמיגרציה תוציא את הרשומות מ-item.
 */
export const FOREIGN_CATEGORIES: ReadonlySet<string> = new Set([
	'pr_official', // המדורגים עצמם
	'pr_review',   // ביקורות על מדורג
	'pr_comment',  // תגובות
]);

/**
 * פריט תוכן אמיתי של משפחת האתרים — נספר במונים ומוצג על המפה.
 * כל מה שאינו רשומת מערכת ואינו של מוצר זר.
 */
export function isFamilyItem(category: string | null | undefined): boolean {
	return !!category && !SYSTEM_CATEGORIES.has(category) && !FOREIGN_CATEGORIES.has(category)
		&& !isInternalCategory(category);
}
