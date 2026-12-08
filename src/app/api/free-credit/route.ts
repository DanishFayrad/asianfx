import { createClient } from '@supabase/supabase-js';
import { MAIL_NOT_CONFIGURED, mailConfig, sendBulk } from '@/lib/mailer';

// Admin "Give $5 free" button: gives $5 once to every member who registered but never deposited
// (grant_free_credit in the database, run with the server key), then emails each of them.
// The database pays each member only once, so pressing it again pays nobody twice.

const buildFreeCreditEmail = (siteUrl: string, amount: number) => ({
    subject: `Congratulations! You got $${amount} free on AsianFX`,
    html: `
<div style="background:#07090e;padding:32px 16px;font-family:Arial,Helvetica,sans-serif;color:#eef1f6">
  <div style="max-width:480px;margin:0 auto;background:#111620;border:1px solid #3a3115;border-radius:16px;padding:28px">
    <div style="font-size:20px;font-weight:700;margin-bottom:4px">Asian<span style="color:#d4af37">FX</span></div>
    <div style="color:#8b95a7;font-size:13px;margin-bottom:24px">A gift for you</div>
    <div style="background:#0c1018;border:1px solid #232a38;border-radius:12px;padding:18px;margin-bottom:20px;text-align:center">
      <div style="font-size:15px;color:#c5cbd6">🎉 Congratulations!</div>
      <div style="font-size:34px;font-weight:800;color:#d4af37;margin-top:6px">$${amount} FREE</div>
      <div style="font-size:13px;color:#8b95a7;margin-top:6px">has been added to your wallet</div>
    </div>
    <p style="color:#c5cbd6;font-size:14px;line-height:1.6;margin:0 0 22px">
      Your account is now active. Each signal costs $1, so you can take up to ${amount} signals for free.
      Open your dashboard and take your first signal today.
    </p>
    <a href="${siteUrl}/dashboard" style="display:inline-block;background:#d4af37;color:#111;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">Open dashboard</a>
    <p style="color:#5f6878;font-size:11px;line-height:1.5;margin:28px 0 0">
      Trading involves substantial risk. Signals are not financial advice. You receive this email because you have an AsianFX account.
    </p>
  </div>
</div>`,
});

export const maxDuration = 60;

export async function POST(request: Request) {
    // Check email first, so members never get the money without the email.
    if (!mailConfig()) return Response.json({ message: MAIL_NOT_CONFIGURED }, { status: 503 });

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey) return Response.json({ message: 'Server is not configured.' }, { status: 503 });

    const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) return Response.json({ message: 'Not signed in.' }, { status: 401 });

    const service = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

    // Only a signed-in admin may press it.
    const { data: caller, error: authError } = await service.auth.getUser(token);
    if (authError || !caller?.user) return Response.json({ message: 'Not signed in.' }, { status: 401 });
    const { data: me } = await service.from('profiles').select('is_admin').eq('id', caller.user.id).single();
    if (!me?.is_admin) return Response.json({ message: 'Admin only.' }, { status: 403 });
    if (caller.user.app_metadata?.admin_role === 'signals') {
        return Response.json({ message: 'Super admin only.' }, { status: 403 });
    }

    const { data, error } = await service.rpc('grant_free_credit');
    if (error) return Response.json({ message: `Nothing was given: ${error.message}` }, { status: 500 });

    const amount = Number(data?.amount) || 5;
    const members: { email: string | null; name: string | null }[] = Array.isArray(data?.members) ? data.members : [];
    if (!members.length) return Response.json({ credited: 0, sent: 0, failed: 0, unknown: 0 });

    const valid = members.filter((m) => typeof m.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.email.trim()));
    const siteUrl = (process.env.SITE_URL || 'https://www.asianfxsignals.com').replace(/\/$/, '');
    const { subject, html } = buildFreeCreditEmail(siteUrl, amount);

    const result = valid.length
        ? await sendBulk(valid.map((m) => ({ email: String(m.email).trim(), name: m.name })), { subject, html })
        : { sent: 0, failed: 0, unknown: 0, error: undefined };

    if (result.failed || result.unknown) console.error(`Free credit email: ${result.failed} refused, ${result.unknown} unconfirmed — ${result.error}`);
    return Response.json({ credited: members.length, sent: result.sent, failed: result.failed, unknown: result.unknown });
}
