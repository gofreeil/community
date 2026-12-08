export const VIEW_AS_COOKIE = 'view_as_user';
export type ViewMode = 'user' | 'admin' | 'guest';

/** קביעת מצב התצוגה בדפדפן וטעינה מחדש; null = חזרה לתצוגה האמיתית */
export function switchView(mode: ViewMode | null): void {
    const value = mode === 'user' ? '1' : (mode ?? '');
    document.cookie = `${VIEW_AS_COOKIE}=${value}; path=/; max-age=${mode ? 86400 : 0}; SameSite=Lax`;
    // מסכי ניהול ודפים אישיים חסומים בתצוגה המורדת
    const closed = mode === 'guest' || (mode && /^\/admin(\/|$)/.test(location.pathname));
    if (closed) location.href = '/';
    else location.reload();
}
