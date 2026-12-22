import type { Profile } from '@/types';

// A copy of the signed-in profile in localStorage, so pages render instantly on reload.
// It is always re-checked against the real Supabase session right after (see useAuth.ts).
const USER_CACHE_KEY = 'user';

export const readCachedUser = (): Profile | null => {
    if (typeof window === 'undefined') return null;
    try {
        const raw = localStorage.getItem(USER_CACHE_KEY);
        return raw ? (JSON.parse(raw) as Profile) : null;
    } catch {
        return null;
    }
};

export const writeCachedUser = (user: Profile | null) => {
    if (typeof window === 'undefined') return;
    try {
        if (user) localStorage.setItem(USER_CACHE_KEY, JSON.stringify(user));
        else localStorage.removeItem(USER_CACHE_KEY);
        localStorage.removeItem('token'); // left over from the old Redux store
    } catch {}
};
