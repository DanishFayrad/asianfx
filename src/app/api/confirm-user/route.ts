import { createClient } from '@supabase/supabase-js';
import { isAdminResponse, requireAdmin } from '@/lib/adminAuth';

// Confirms a member's email without the OTP. Super admin only — this used to be open to anyone.

export async function POST(request: Request) {
    const admin = await requireAdmin(request, { superOnly: true });
    if (isAdminResponse(admin)) return admin;

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey) return Response.json({ message: 'Server configuration error.' }, { status: 503 });

    try {
        const { email } = await request.json().catch(() => ({}));
        if (!email || typeof email !== 'string') return Response.json({ message: 'Email is required.' }, { status: 400 });

        const cleanEmail = email.trim().toLowerCase();
        const service = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

        const { data: profile } = await service.from('profiles').select('id').ilike('email', cleanEmail).maybeSingle();
        let userId = profile?.id;

        if (!userId) {
            const { data } = await service.auth.admin.listUsers({ perPage: 1000 });
            userId = data?.users?.find((u) => u.email?.toLowerCase() === cleanEmail)?.id;
        }
        if (!userId) return Response.json({ message: 'User not found.' }, { status: 404 });

        const { data: updated, error } = await service.auth.admin.updateUserById(userId, { email_confirm: true });
        if (error) return Response.json({ message: error.message }, { status: 500 });

        return Response.json({
            success: true,
            message: 'Email confirmed successfully.',
            user: { id: updated.user.id, email: updated.user.email },
        });
    } catch (err) {
        const message = err instanceof Error ? err.message : 'Internal server error.';
        return Response.json({ message }, { status: 500 });
    }
}
