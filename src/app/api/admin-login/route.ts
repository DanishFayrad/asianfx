import { createClient } from '@supabase/supabase-js';
import { createHash, timingSafeEqual } from 'crypto';
import type { AdminRole } from '@/types';

// Admin logins whose credentials live in environment variables (Vercel → Settings →
// Environment Variables). Server-only — never prefix these with NEXT_PUBLIC_:
//   Super Admin (full access):
//     ADMIN_USERNAME             e.g. asiansfx@admin786
//     ADMIN_PASSWORD             a strong password of your choice
//     ADMIN_EMAIL                optional (default admin@asianfxsignals.com)
//   Signal Admin (Broadcast Signal tab only):
//     SIGNAL_ADMIN_USERNAME      e.g. signals@admin786
//     SIGNAL_ADMIN_PASSWORD      a strong password of your choice
//     SIGNAL_ADMIN_EMAIL         optional (default signals-admin@asianfxsignals.com)
//   Shared:
//     SUPABASE_SERVICE_ROLE_KEY  Supabase → Settings → API → service_role (secret)
//
// On a correct username/password this makes sure a Supabase user exists for that role,
// keeps its password & app_metadata.admin_role in sync, marks it is_admin, and returns a session.

interface AdminAccountConfig {
    role: AdminRole;
    username: string;
    password: string;
    email: string;
    label: string;
}

const sha = (v: unknown) => createHash('sha256').update(String(v ?? '')).digest();
const same = (a: unknown, b: unknown) => timingSafeEqual(sha(a), sha(b));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const findUserByEmail = async (
    service: ReturnType<typeof createClient<any>>,
    email: string,
) => {
    for (let page = 1; ; page += 1) {
        const { data, error } = await service.auth.admin.listUsers({ page, perPage: 1000 });
        if (error) return { user: null, error };
        const users = data?.users ?? [];
        const match = users.find((u) => u.email?.toLowerCase() === email);
        if (match) return { user: match, error: null };
        if (users.length < 1000) return { user: null, error: null };
    }
};

export async function POST(request: Request) {
    const {
        ADMIN_USERNAME,
        ADMIN_PASSWORD,
        SIGNAL_ADMIN_USERNAME,
        SIGNAL_ADMIN_PASSWORD,
        SUPABASE_SERVICE_ROLE_KEY,
    } = process.env;
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    const accounts: AdminAccountConfig[] = [];
    if (ADMIN_USERNAME && ADMIN_PASSWORD) {
        accounts.push({
            role: 'super',
            username: ADMIN_USERNAME,
            password: ADMIN_PASSWORD,
            email: (process.env.ADMIN_EMAIL || 'admin@asianfxsignals.com').trim().toLowerCase(),
            label: 'Administrator',
        });
    }
    if (SIGNAL_ADMIN_USERNAME && SIGNAL_ADMIN_PASSWORD) {
        accounts.push({
            role: 'signals',
            username: SIGNAL_ADMIN_USERNAME,
            password: SIGNAL_ADMIN_PASSWORD,
            email: (process.env.SIGNAL_ADMIN_EMAIL || 'signals-admin@asianfxsignals.com').trim().toLowerCase(),
            label: 'Signal Admin',
        });
    }

    if (!accounts.length || !SUPABASE_SERVICE_ROLE_KEY || !url || !anonKey) {
        return Response.json({ message: 'Admin login is not configured on the server.' }, { status: 503 });
    }

    const { username, password } = await request.json().catch(() => ({}));
    const cleanUser = String(username || '').trim().toLowerCase();

    // Check every configured admin account in constant time before deciding.
    let matched: AdminAccountConfig | null = null;
    for (const acc of accounts) {
        const userOk = same(cleanUser, acc.username.trim().toLowerCase());
        const passOk = same(password, acc.password);
        if (userOk && passOk && !matched) {
            matched = acc;
        }
    }

    if (!matched) {
        await sleep(800); // slow down guessing
        return Response.json({ message: 'Invalid login credentials' }, { status: 401 });
    }

    const opts = { auth: { persistSession: false, autoRefreshToken: false } };
    const service = createClient(url, SUPABASE_SERVICE_ROLE_KEY, opts);
    const publicClient = createClient(url, anonKey, opts);

    let { data, error } = await publicClient.auth.signInWithPassword({
        email: matched.email,
        password: matched.password,
    });

    if (error) {
        // First login, or password was changed in Vercel → create / sync the account.
        const created = await service.auth.admin.createUser({
            email: matched.email,
            password: matched.password,
            email_confirm: true,
            user_metadata: { name: matched.label },
            app_metadata: { admin_role: matched.role },
        });

        if (created.error) {
            const { user: existing, error: listError } = await findUserByEmail(service, matched.email);
            if (listError || !existing) {
                return Response.json({ message: 'Could not prepare the admin account.' }, { status: 500 });
            }
            const updated = await service.auth.admin.updateUserById(existing.id, {
                password: matched.password,
                email_confirm: true,
                app_metadata: { ...(existing.app_metadata || {}), admin_role: matched.role },
            });
            if (updated.error) {
                return Response.json({ message: 'Could not update the admin account.' }, { status: 500 });
            }
        }

        ({ data, error } = await publicClient.auth.signInWithPassword({
            email: matched.email,
            password: matched.password,
        }));
        if (error || !data?.session) {
            return Response.json({ message: 'Admin sign-in failed.' }, { status: 500 });
        }
    } else if (data.user && data.user.app_metadata?.admin_role !== matched.role) {
        // Existing admin logged in without the role claim in app_metadata → sync & refresh token.
        const updated = await service.auth.admin.updateUserById(data.user.id, {
            app_metadata: { ...(data.user.app_metadata || {}), admin_role: matched.role },
        });
        if (updated.error) {
            return Response.json({ message: 'Could not sync admin role.' }, { status: 500 });
        }
        ({ data, error } = await publicClient.auth.signInWithPassword({
            email: matched.email,
            password: matched.password,
        }));
        if (error || !data?.session) {
            return Response.json({ message: 'Admin sign-in failed.' }, { status: 500 });
        }
    }

    const { user, session } = data;
    if (!user || !session) {
        return Response.json({ message: 'Admin sign-in failed.' }, { status: 500 });
    }

    // Make sure this account is an admin (service role bypasses RLS).
    const { error: profileError } = await service
        .from('profiles')
        .update({ is_admin: true, is_active: true, name: matched.username.trim() })
        .eq('id', user.id);
    if (profileError) {
        return Response.json({ message: 'Could not grant admin access. Has schema.sql been run?' }, { status: 500 });
    }

    return Response.json({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
    });
}
