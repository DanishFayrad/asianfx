'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabaseClient';
import authService from '@/services/authService';
import { homeFor } from '@/lib/routes';

// supabase-js normally reads the session straight from the URL (implicit flow).
// If it hasn't done so yet, wait a moment for the SIGNED_IN event.
const waitForSession = async (): Promise<Session | null> => {
    const { data } = await supabase.auth.getSession();
    if (data.session) return data.session;
    return new Promise((resolve) => {
        const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
            if (session) {
                subscription.unsubscribe();
                resolve(session);
            }
        });
        setTimeout(() => {
            subscription.unsubscribe();
            resolve(null);
        }, 4000);
    });
};

// Where Google sends the browser back to after the member approves the sign-in.
export default function AuthCallback() {
    const router = useRouter();
    const started = useRef(false);

    useEffect(() => {
        if (started.current) return;
        started.current = true;

        (async () => {
            try {
                // PKCE flow comes back as ?code=… ; implicit flow is already in the URL hash.
                const code = new URLSearchParams(window.location.search).get('code');
                if (code) {
                    const { error } = await supabase.auth.exchangeCodeForSession(code);
                    if (error) throw error;
                }

                const session = await waitForSession();
                if (!session) throw new Error('No session');

                const user = await authService.getProfile();
                router.replace(homeFor(user));
            } catch {
                router.replace('/login');
            }
        })();
    }, [router]);

    return (
        <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div className="loader-container">
                <div className="premium-loader" />
                <span className="loader-text">Signing you in…</span>
            </div>
        </div>
    );
}
