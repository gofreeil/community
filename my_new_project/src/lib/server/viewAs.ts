// "החלפת חיבור / תצוגה" למנהלים: הבחירה נשמרת בעוגייה view_as_user
// ('1' משתמש מחובר | 'admin' אדמין שכונתי | 'guest' אורח).
// העוגייה רק *מורידה* הרשאות, ולכן אין צורך לאמת מי קבע אותה.
import { getRequestEvent } from '$app/server';
import { VIEW_AS_COOKIE, type ViewMode } from '$lib/viewAs';

export function viewModeOf(value: string | undefined): ViewMode | null {
    return value === '1' ? 'user' : value === 'admin' || value === 'guest' ? value : null;
}

export function maskRole<R extends string | undefined>(role: R, mode: ViewMode): R | 'user' | 'neighborhood_admin' {
    if (!role || role === 'user') return role;
    if (mode !== 'admin') return 'user';
    return role === 'super_admin' ? 'neighborhood_admin' : role;
}

/** רשומת המשתמש של הצופה עצמו חוזרת עם התפקיד הממוסך; משתמשים אחרים לא משתנים */
export function maskOwnRole<T extends { role: string } | undefined>(id: string, user: T): T {
    if (!user) return user;
    try {
        const ev = getRequestEvent();
        const mode = viewModeOf(ev.cookies.get(VIEW_AS_COOKIE));
        if (!mode || ev.locals.viewAsId !== id) return user;
        return { ...user, role: maskRole(user.role, mode) };
    } catch {
        return user; // מחוץ לבקשה (cron / build)
    }
}
