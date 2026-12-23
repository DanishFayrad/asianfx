import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAll } from '@/lib/fetchAll';

export interface SignalRecipient {
    id: string;
    email: string | null;
    name: string | null;
}

interface SignalTarget {
    target_user_id: string | null;
    audience?: string | null;
}

/**
 * Members who should hear about a signal — used by the email, coming-soon and web-push routes,
 * and the same rule the database uses (signal_audience_match):
 *   private signal → that member;
 *   broadcast → 'deposited' = has money in the wallet or an approved deposit,
 *               'not_deposited' = no approved deposit, 'all' = everyone.
 * The checks run inside the database (a join on transactions / a wallet filter), so only the
 * members we actually email come back — not every profile plus every deposit row.
 * `supabase` must act as the calling admin (RLS lets admins read profiles and transactions).
 */
export const getSignalRecipients = async (
    supabase: SupabaseClient,
    signal: SignalTarget,
): Promise<{ recipients: SignalRecipient[]; error?: string }> => {
    const audience = signal.target_user_id ? 'all' : signal.audience || 'deposited';

    // 'deposited' = can pay for a signal: money in the wallet (e.g. the $5 free credit) OR an
    // approved deposit. Two lists merged, because a plain filter can't OR across a join.
    if (audience === 'deposited' && !signal.target_user_id) {
        const base = () => supabase.from('profiles').select('id, email, name')
            .eq('is_admin', false).is('deleted_at', null);
        const [wallet, deposited] = await Promise.all([
            fetchAll<SignalRecipient>((from, to) =>
                base().gt('wallet_balance', 0).order('id').range(from, to)),
            fetchAll<SignalRecipient>((from, to) =>
                supabase.from('profiles').select('id, email, name, transactions!inner(id)')
                    .eq('transactions.type', 'deposit').eq('transactions.status', 'approved')
                    .limit(1, { referencedTable: 'transactions' })
                    .eq('is_admin', false).is('deleted_at', null)
                    .order('id').range(from, to)),
        ]);
        if (wallet.error || deposited.error) {
            return { recipients: [], error: wallet.error || deposited.error };
        }
        const seen = new Set<string>();
        const recipients: SignalRecipient[] = [];
        for (const { id, email, name } of [...wallet.data, ...deposited.data]) {
            if (seen.has(id)) continue;
            seen.add(id);
            recipients.push({ id, email, name });
        }
        return { recipients };
    }

    const { data, error } = await fetchAll<SignalRecipient>((from, to) => {
        const query = audience === 'all'
            ? supabase.from('profiles').select('id, email, name')
            // anti-join: keep members with no approved deposit.
            : supabase.from('profiles').select('id, email, name, transactions(id)')
                .eq('transactions.type', 'deposit').eq('transactions.status', 'approved')
                .is('transactions', null);
        let q = query.eq('is_admin', false).is('deleted_at', null);
        if (signal.target_user_id) q = q.eq('id', signal.target_user_id);
        return q.order('id').range(from, to);
    });
    if (error) return { recipients: [], error };

    // Drop the joined deposit column — callers only need who to contact.
    return { recipients: data.map(({ id, email, name }) => ({ id, email, name })) };
};
