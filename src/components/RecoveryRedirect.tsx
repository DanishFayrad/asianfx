'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * The "Reset password" email link can land on the landing page. AuthGuard normally
 * catches it there, but the landing page is rendered without AuthGuard (to keep the
 * first load light), so we handle the recovery redirect here — loading Supabase only
 * when a recovery token is actually present in the URL.
 */
export default function RecoveryRedirect() {
    const router = useRouter();

    useEffect(() => {
        const { hash, search, pathname } = window.location;
        const looksLikeRecovery =
            /type=recovery/.test(hash) || /type=recovery/.test(search) ||
            /(^|[?&#])code=/.test(search) || /access_token=/.test(hash);
        if (!looksLikeRecovery || pathname === '/reset-password') return;

        let cancelled = false;
        (async () => {
            const { supabase } = await import('@/lib/supabaseClient');
            supabase.auth.onAuthStateChange((event) => {
                if (!cancelled && event === 'PASSWORD_RECOVERY') router.replace('/reset-password');
            });
            // Fallback in case the PASSWORD_RECOVERY event already fired before we subscribed.
            const { data } = await supabase.auth.getSession();
            if (!cancelled && data.session) router.replace('/reset-password');
        })();

        return () => { cancelled = true; };
    }, [router]);

    return null;
}
