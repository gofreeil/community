/** פחות מזה אינו תשובה ("." או "אני") */
export const ANSWER_MIN = 10;
/**
 * שאלות שבלעדיהן כרטיס לא נשלח לאישור: בלי רקע, מצב משפחתי ועישון אין איך להתאים,
 * ובלי עיסוק, "קצת עליי" ו"מה מחפשים" אין למי שרואה את הכרטיס על מה להחליט. (שם, מין, גיל, עיר וטלפון נבדקים בנפרד.)
 * אותה רשימה בפנויים (singlesFields.ts) ובקהילה (singlesRequired.ts). v = extra_fields + description
 */
export function missingAnswers(v: Record<string, unknown>): { key: string; text: string }[] {
    const len = (k: string) => String(v[k] ?? '').trim().length;
    const looking = v.gender === 'אישה' ? 'looking_for_f' : 'looking_for_m';
    return [
        { key: 'sector', text: 'רקע (דתי, מסורתי, חילוני...)', min: 1 },
        { key: 'marital_status', text: 'מצב משפחתי', min: 1 },
        { key: 'smoker', text: 'מעשן/ת או לא', min: 1 },
        { key: 'education', text: 'עיסוק או לימודים', min: 2 },
        { key: 'description', text: 'קצת עליי (לפחות כמה מילים)', min: ANSWER_MIN },
        { key: looking, text: 'מה מחפשים (לפחות כמה מילים)', min: ANSWER_MIN },
    ].filter((q) => len(q.key) < q.min).map(({ key, text }) => ({ key, text }));
}
