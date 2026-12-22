// סיווג התראות: "מערכת" מול "פרטיות".
//
// התראת מערכת = בקשה/דיווח שמגיעים למנהל או לרכז כדי שיטפל בהם (אישור פרסומת,
// בקשת שכונה, נרשם חדש, תקלה באתר...). היא לא "על" המשתמש עצמו אלא על האתר.
// התראה פרטית = כל השאר: הודעה אישית שנוגעת למשתמש הזה (תגובה על פריט שלו,
// התאמה בלוח הפנויים, החלטה על בקשה ששלח, תזכורת על הפרסומת שלו).
//
// ברירת המחדל היא "פרטית": סוג חדש שלא נרשם כאן ייחשב אישי, כדי שלעולם לא
// תיעלם התראה אישית לתוך ערוץ הניהול.

export type NotificationChannel = 'system' | 'private';

/** סוגי ההתראות שמופנות לצוות הניהול/הרכזים ולא למשתמש עצמו */
export const SYSTEM_MSG_TYPES = new Set<string>([
    'ad_submission',          // בקשת פרסום חדשה לאישור
    'coordinator_request',    // בקשה להיות רכז שכונה
    'location_request',       // בקשת מיקום חדש
    'neighborhood_request',   // בקשת שכונה חדשה
    'singles_review',         // כרטיס פנויים ממתין לבדיקה
    'singles_access',         // בקשת גישה ללוח הפנויים
    'matchmaker_request',     // בקשה להיות שדכן/ית מערכת
    'quiz_suggestion',        // הצעת שדכן/ית לשאלון ההתאמה
    'wish_request',           // משאלה חדשה ממתינה לאישור
    'design_help_request',    // בקשת עזרה בעיצוב פרסומת
    'new_user',               // נרשם חדש באתר
    'server_error',           // תקלת שרת
    'client_error',           // תקלה בדפדפן של גולש
    'order_failed',           // שליחת בקשת פרסום נכשלה
    'network_alert',          // התראת ניהול מאתר אחר ברשת (הבאקאנד מעתיק מ-messages)
    'idx_alert',              // אותו דבר מאתר האינדקס, לפני שהבאקאנד העתיק בעצמו
]);

export function notificationChannel(type: string | null | undefined): NotificationChannel {
    return SYSTEM_MSG_TYPES.has(String(type ?? '')) ? 'system' : 'private';
}

export function isSystemNotification(type: string | null | undefined): boolean {
    return notificationChannel(type) === 'system';
}

/** קישור מהדאטה שמותר לפתוח מהתראה: נתיב פנימי, או אתר אחר ברשת. כל השאר - ריק. */
export function safeMsgLink(link: unknown): string {
    const l = typeof link === 'string' ? link : '';
    return /^\/(?![/\\])/.test(l) || /^https:\/\/(?:[a-z0-9-]+\.)*gofreeil\.com(?:\/|$)/i.test(l) ? l : '';
}

/**
 * היעד שאליו מובילה התראה לפי סוגה, כשלא נשמר לה link מפורש ב-extra_fields.
 * אותה מפה משמשת את תצוגת ההתראות בהדר ואת כרטיסי ההודעות בדף הפרופיל.
 */
export const MSG_TYPE_LINKS: Record<string, string> = {
    coordinator_request:  '/admin#coord-requests',
    location_request:     '/admin#pending-neighborhoods',
    neighborhood_request: '/admin#pending-neighborhoods',
    singles_review:       '/admin/singles-review',
    ad_submission:        '/admin/ads-review',
    wish_request:         '/admin#pending-wishes',
    design_help_request:  '/admin/ads-review',
    new_user:             '/admin?tab=users',
    singles_access:       '/admin/singles-review',
    matchmaker_request:   '/admin/singles-review',
    quiz_suggestion:      '/admin/quiz-suggestions',
};
