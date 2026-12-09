// ============================================================
// forgiving - use:enhance שלא מוחק את הטופס כשהשליחה לא הגיעה לשרת
// ------------------------------------------------------------
// ברירת המחדל של SvelteKit: כשהשליחה נכשלת ברמת התעבורה (אין רשת, 413 על
// קבצים גדולים, השרת לא ענה, חריגה לא מטופלת ב-action) התוצאה היא
// { type: 'error' }, וקריאה ל-update() מרנדרת את דף השגיאה במקום הטופס -
// כל מה שהמשתמש מילא נעלם, ואין לו דרך להבין מה לעשות.
//
// העטיפה הזו משאירה את הטופס מלא: את ה-update() של תוצאת error מחליפה
// פונקציה ריקה (ה-callback של הטופס ממשיך לרוץ, ולכן מצבי "שולח..." מתאפסים),
// ומוצגת הודעה צפה בתחתית המסך (formGuard) שנראית גם כשהכפתור רחוק מהעין.
//
// שימוש:
//   use:enhance={forgiving()}                       // במקום use:enhance
//   use:enhance={forgiving(({ cancel }) => {...})}  // עוטף את הפונקציה הקיימת
//   use:enhance={forgiving(fn, { onError: (m) => (netError = m) })}
// ============================================================
import type { SubmitFunction } from '@sveltejs/kit';
import { showFormError } from '$lib/formGuard';

/** נוסח ההודעה לפי סוג הכשל: קבצים גדולים / תקלת שרת / רשת */
export function transportErrorMessage(result: { status?: number } | undefined): string {
    const status = result?.status;
    if (status === 413) {
        return 'הקבצים או התמונות גדולים מדי לשליחה. מה שמילאתם נשמר בטופס - הקטינו אותם ונסו שוב.';
    }
    if (typeof status === 'number' && status >= 500) {
        return 'השרת נתקל בתקלה זמנית. מה שמילאתם נשמר בטופס - נסו שוב בעוד רגע.';
    }
    return 'השליחה לא הגיעה לשרת (נראה שיש תקלת רשת). מה שמילאתם נשמר בטופס - בדקו את החיבור ונסו שוב.';
}

export interface ForgivingOpts {
    /** הודעה מקומית ליד הכפתור, בנוסף להודעה הצפה */
    onError?: (message: string) => void;
    /** false כשהטופס כבר מציג בעצמו הודעה (טוסט / ליד הכפתור) - בלי הודעה צפה כפולה */
    banner?: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function forgiving(inner?: SubmitFunction<any, any>, opts: ForgivingOpts = {}): SubmitFunction<any, any> {
    return async (input) => {
        const after = inner ? await inner(input) : undefined;
        return async (done) => {
            if (done.result.type === 'error') {
                const message = transportErrorMessage(done.result as { status?: number });
                if (opts.banner !== false) showFormError(message);
                opts.onError?.(message);
                // ה-callback של הטופס רץ כרגיל (איפוס "שולח..."), אבל בלי רינדור דף שגיאה
                if (typeof after === 'function') await after({ ...done, update: async () => {} });
                return;
            }
            if (typeof after === 'function') return after(done);
            return done.update();
        };
    };
}
