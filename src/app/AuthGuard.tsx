'use client';
import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import type { Profile } from '@/types';
import { useRouter, usePathname } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabaseClient';
import { authKeys, useCurrentUser } from '@/hooks/useAuth';
import { trackPresence } from '@/services/realtimeService';
import { isSignalAdmin } from '@/lib/adminRole';
import { ADMIN_ROUTES, SIGNAL_ADMIN_ROUTES, MEMBER_ROUTES, GUEST_ONLY_ROUTES, matches, homeFor, safeNext } from '@/lib/routes';

// Route rules live in @/lib/routes so light public pages can use them without Supabase.
export { homeFor };

/**
 * Decide what to do on `path` for `user`.
 * `checked` = we have heard back from Supabase about the session at least once.
 * Returns { allow: true } or { redirect: '/path' } or { wait: true }.
 */
type Decision = { allow?: true; redirect?: string; wait?: true };

function decide(path: string, user: Profile | null, checked: boolean): Decision {
    if (isSignalAdmin(user)) {
        if (matches(path, SIGNAL_ADMIN_ROUTES)) return { allow: true };
        if (matches(path, [...ADMIN_ROUTES, ...MEMBER_ROUTES])) return { redirect: '/admin/signals' };
    }

    if (matches(path, ADMIN_ROUTES)) {
        if (user?.is_admin) return { allow: true };
        if (user) return { redirect: '/dashboard' };
        return checked ? { redirect: `/login?next=${encodeURIComponent(path)}` } : { wait: true };
    }

    if (matches(path, MEMBER_ROUTES)) {
        if (user) return { allow: true };
        return checked ? { redirect: `/login?next=${encodeURIComponent(path)}` } : { wait: true };
    }

    if (matches(path, GUEST_ONLY_ROUTES)) {
        if (user && checked) {
            const next = safeNext(new URLSearchParams(window.location.search).get('next'));
            // Don't bounce a normal user or limited admin into a page they aren't allowed to see.
            const nextAllowed = next
                && !matches(next, GUEST_ONLY_ROUTES)
                && (isSignalAdmin(user) ? matches(next, SIGNAL_ADMIN_ROUTES) : (!matches(next, ADMIN_ROUTES) || user.is_admin));
            return { redirect: nextAllowed ? next : homeFor(user) };
        }
        return { allow: true };
    }

    return { allow: true };
}

const subscribeNoop = () => () => {};

function FullScreenLoader() {
    return (
        <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div className="loader-container">
                <div className="premium-loader" />
                <span className="loader-text">Loading…</span>
            </div>
        </div>
    );
}

export default function AuthGuard({ children }: { children: ReactNode }) {
    const router = useRouter();
    const pathname = usePathname();
    const queryClient = useQueryClient();
    const { user, isChecked } = useCurrentUser();
    // false while server-rendering and hydrating, true in the browser afterwards.
    const mounted = useSyncExternalStore(subscribeNoop, () => true, () => false);

    // Re-read the profile whenever the Supabase session changes (sign in, sign out, token refresh).
    useEffect(() => {
        const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
            // Defer: Supabase recommends not awaiting other calls inside this callback.
            setTimeout(() => queryClient.invalidateQueries({ queryKey: authKeys.user }), 0);
            // Opened the "Reset password" email link (it can land on any page) → choose a new password.
            if (event === 'PASSWORD_RECOVERY' && window.location.pathname !== '/reset-password') {
                router.replace('/reset-password');
            }
        });
        return () => subscription.unsubscribe();
    }, [queryClient, router]);

    // Show the logged-in user as "online" on every page (admins are excluded from the count).
    useEffect(() => {
        trackPresence(user);
    }, [user?.id, user?.is_admin]); // eslint-disable-line react-hooks/exhaustive-deps

    const decision: Decision = mounted ? decide(pathname, user, isChecked) : { wait: true };

    useEffect(() => {
        if (decision.redirect && decision.redirect !== pathname) router.replace(decision.redirect);
    }, [decision.redirect, pathname, router]);

    // Public pages render immediately (also on the server, for SEO / speed).
    const isProtected = matches(pathname, ADMIN_ROUTES) || matches(pathname, MEMBER_ROUTES);
    if (!isProtected && !decision.redirect) return children;

    // Protected page: never flash it to someone who isn't allowed.
    if (!decision.allow) return <FullScreenLoader />;
    return children;
}
