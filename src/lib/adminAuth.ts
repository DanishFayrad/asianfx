import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface AdminContext {
    userId: string;
    token: string;
    supabase: SupabaseClient;
}

/** Admin JWT check used by email routes. Returns a Response when the caller is not an admin. */
export const requireAdmin = async (
    request: Request,
    opts?: { superOnly?: boolean },
): Promise<AdminContext | Response> => {
    const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
    if (!token) return Response.json({ message: 'Not authenticated' }, { status: 401 });

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anonKey) return Response.json({ message: 'Supabase is not configured on the server.' }, { status: 503 });

    const supabase = createClient(url, anonKey, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) return Response.json({ message: 'Not authenticated' }, { status: 401 });

    const { data: me } = await supabase.from('profiles').select('is_admin').eq('id', user.id).single();
    if (!me?.is_admin) return Response.json({ message: 'Admin only' }, { status: 403 });
    if (opts?.superOnly && user.app_metadata?.admin_role === 'signals') {
        return Response.json({ message: 'Super admin only.' }, { status: 403 });
    }
    return { userId: user.id, token, supabase };
};

export const isAdminResponse = (value: AdminContext | Response): value is Response => value instanceof Response;
