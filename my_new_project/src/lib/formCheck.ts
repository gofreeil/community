// ============================================================
// formCheck - בדיקת שדות הטופס שלנו, במקום בועת הדפדפן
// ------------------------------------------------------------
// בדפדפנים הפנימיים של וואטסאפ וטלגרם (ושם נפתחים רוב הקישורים שלנו) בועת
// האימות של הדפדפן ל-required / type=email / minlength לא מוצגת. הלחיצה נראית
// כאילו "לא קרה כלום". לכן טפסים חשובים (הרשמה, כניסה, איפוס סיסמה) מסומנים
// novalidate ובודקים כאן, ומציגים ליד הכפתור מה חסר ומה לא תקין, בשמות
// השדות כפי שהמשתמש רואה אותם, ומתמקדים בשדה הראשון.
// (ההגנה הגלובלית ב-formGuard.ts ממשיכה לכסות טפסים שלא עברו לכאן.)
// ============================================================

export interface FormProblem {
    el: HTMLElement;
    /** חסר ערך (נכנס לרשימת "חסר למלא") */
    missing: boolean;
    message: string;
}

export interface FormCheckResult {
    problems: FormProblem[];
    /** משפט אחד להצגה ליד הכפתור; ריק כשהכול תקין */
    summary: string;
    /** השדה הראשון הבעייתי (לפוקוס) */
    first: HTMLElement | null;
}

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function clean(s: string): string {
    return s.replace(/\s+/g, ' ').replace(/[*:]+\s*$/, '').replace(/\s*\*\s*/g, ' ').trim();
}

/** שם השדה כפי שהמשתמש רואה אותו: מילון מפורש, אחרת label, אחרת aria-label/placeholder */
export function fieldName(el: Field, labels: Record<string, string> = {}): string {
    if (el.name && labels[el.name]) return labels[el.name];
    if (el.id) {
        try {
            const lab = el.ownerDocument.querySelector(`label[for="${CSS.escape(el.id)}"]`);
            const t = lab?.textContent ? clean(lab.textContent) : '';
            if (t) return t;
        } catch { /* id לא חוקי כסלקטור */ }
    }
    const aria = el.getAttribute('aria-label');
    if (aria && clean(aria)) return clean(aria);
    if ('placeholder' in el && el.placeholder && clean(el.placeholder)) return clean(el.placeholder);
    return el.name || 'שדה';
}

/**
 * בודק את שדות הטופס (input/select/textarea בלבד - לא form ולא fieldset).
 * @param labels מילון name → שם קצר להצגה, כשהתווית בטופס ארוכה
 */
export function checkForm(form: HTMLFormElement | null | undefined, labels: Record<string, string> = {}): FormCheckResult {
    const fields = [...(form?.querySelectorAll('input:invalid, select:invalid, textarea:invalid') ?? [])] as Field[];
    const problems: FormProblem[] = [];
    for (const el of fields) {
        if (el.disabled || (el instanceof HTMLInputElement && el.type === 'hidden')) continue;
        const name = fieldName(el, labels);
        const v = el.validity;
        if (v.valueMissing) {
            problems.push({ el, missing: true, message: name });
        } else if (v.typeMismatch && el instanceof HTMLInputElement && el.type === 'email') {
            problems.push({ el, missing: false, message: `${name}: כתובת לא תקינה, לדוגמה name@example.com` });
        } else if (v.typeMismatch && el instanceof HTMLInputElement && el.type === 'url') {
            problems.push({ el, missing: false, message: `${name}: הקישור לא תקין, צריך להתחיל ב-https://` });
        } else if (v.tooShort) {
            problems.push({ el, missing: false, message: `${name}: נדרשים לפחות ${(el as HTMLInputElement).minLength} תווים` });
        } else {
            problems.push({ el, missing: false, message: `${name}: הערך לא תקין` });
        }
    }
    const missing = problems.filter((p) => p.missing).map((p) => p.message);
    const parts: string[] = [];
    if (missing.length) parts.push(`חסר למלא: ${missing.join(', ')}`);
    parts.push(...problems.filter((p) => !p.missing).map((p) => p.message));
    return { problems, summary: parts.join(' · '), first: problems[0]?.el ?? null };
}

/** גולל אל אלמנט המשוב ומתמקד בשדה (בלי לקפוץ אליו ולהסתיר את ההודעה) */
export function revealFeedback(feedback: HTMLElement | null | undefined, field?: HTMLElement | null): void {
    try { feedback?.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* דפדפן ישן */ }
    try { field?.focus({ preventScroll: true }); } catch { /* לא מקבל פוקוס */ }
}
