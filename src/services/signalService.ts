import { supabase, unwrap, toError, errorMessage } from '@/lib/supabaseClient';
import { serverTimeOffset } from './serverTime';
import type {
    EmailResult, GlobalTimer, MessageResponse, PublicStats, Signal, SignalHistoryItem, SignalRequest, SignalStats,
} from '@/types';

type PriceInput = string | number | null | undefined;

const toNumber = (v: PriceInput): number | null =>
    (v === '' || v === null || v === undefined ? null : parseFloat(String(v)));

interface SignalLevels {
    symbol?: string;
    type?: string;
    entry_price: number | null;
    target_price: number | null;
    stop_loss: number | null;
}

/** Input accepted by createSignal() — form values may still be strings. */
export interface NewSignalInput {
    symbol: string;
    type: string;
    entry_price: PriceInput;
    target_price: PriceInput;
    stop_loss: PriceInput;
    signal_type?: string;
    timer_minutes?: string | number;
    /** Extra seconds added to timer_minutes (0–59). */
    timer_seconds?: string | number;
    /** Close the signal automatically this many minutes after it is released (blank = never). */
    close_minutes?: string | number;
    /** Extra seconds added to close_minutes (0–59). */
    close_seconds?: string | number;
    description?: string | null;
    target_user_id?: string | null;
    /** Who a broadcast signal goes to (default: deposited members). */
    audience?: 'all' | 'deposited' | 'not_deposited';
    /** When false, skip the email after insert. Default true. */
    send_email?: boolean;
}

/** The signal taken by take_signal(), with its now-unlocked levels. */
export interface TakeSignalResult extends MessageResponse {
    signal_id: number;
    symbol: string;
    type: string;
    entry_price: number | null;
    target_price: number | null;
    stop_loss: number | null;
}

// Entry / TP / SL come back only for signals the member has paid for (admins see all).
const getSignalsDashboard = async (): Promise<{ active_signals: Signal[]; stats: SignalStats }> => {
    // Close any signal whose "Close after" time has passed, so every viewer sees the same status.
    // Ignored if the database function isn't installed yet.
    await supabase.rpc('close_expired_signals').then(() => undefined, () => undefined);
    const [signals, stats] = await Promise.all([
        supabase.rpc('get_member_signals').then((r) => unwrap<Signal[]>(r)),
        supabase.rpc('get_signal_stats').then((r) => unwrap<SignalStats>(r)),
    ]);
    return { active_signals: signals || [], stats: stats || {} };
};

// Catch typos before a wrong signal reaches paying members.
const validateSignal = ({ symbol, type, entry_price, target_price, stop_loss }: SignalLevels): void => {
    if (!symbol || !String(symbol).trim()) throw toError('Symbol is required');
    const side = String(type || '').toLowerCase();
    if (side !== 'buy' && side !== 'sell') throw toError('Choose BUY or SELL');
    if (entry_price === null || target_price === null || stop_loss === null
        || [entry_price, target_price, stop_loss].some((v) => Number.isNaN(v) || v <= 0)) {
        throw toError('Entry, Take Profit and Stop Loss must all be valid prices');
    }
    if (side === 'buy' && !(target_price > entry_price && stop_loss < entry_price)) {
        throw toError('For a BUY: Take Profit must be above Entry and Stop Loss below Entry');
    }
    if (side === 'sell' && !(target_price < entry_price && stop_loss > entry_price)) {
        throw toError('For a SELL: Take Profit must be below Entry and Stop Loss above Entry');
    }
};

// For live form hints: returns a human message, or null when the levels are valid.
// Empty fields return null (the form just isn't finished yet).
export const getSignalLevelError = ({ type, entry_price, target_price, stop_loss }: {
    type: string; entry_price: PriceInput; target_price: PriceInput; stop_loss: PriceInput;
}): string | null => {
    const nums = [entry_price, target_price, stop_loss];
    if (nums.some((v) => v === '' || v === null || v === undefined)) return null;
    try {
        validateSignal({ symbol: 'X', type, entry_price: toNumber(entry_price), target_price: toNumber(target_price), stop_loss: toNumber(stop_loss) });
        return null;
    } catch (e) {
        return errorMessage(e);
    }
};

/** Minutes + seconds → total milliseconds (invalid / empty parts count as 0). */
const durationMs = (minutes?: PriceInput, seconds?: PriceInput): number => {
    const m = parseFloat(String(minutes ?? '')) || 0;
    const s = parseFloat(String(seconds ?? '')) || 0;
    if (m < 0 || s < 0) return 0;
    return Math.round((m * 60 + s) * 1000);
};

const createSignal = async (signalData: NewSignalInput): Promise<Signal> => {
    const releaseDelayMs = durationMs(signalData.timer_minutes, signalData.timer_seconds);
    const closeDelayMs = durationMs(signalData.close_minutes, signalData.close_seconds);
    const releaseMs = Date.now() + serverTimeOffset + releaseDelayMs;
    const row = {
        symbol: String(signalData.symbol || '').trim().toUpperCase(),
        type: signalData.type,
        entry_price: toNumber(signalData.entry_price),
        target_price: toNumber(signalData.target_price),
        stop_loss: toNumber(signalData.stop_loss),
        signal_type: signalData.signal_type || 'free',
        description: signalData.description || null,
        target_user_id: signalData.target_user_id || null,
        audience: signalData.audience || 'deposited',
        release_at: releaseDelayMs > 0
            ? new Date(Date.now() + serverTimeOffset + releaseDelayMs).toISOString()
            : null,
        // Counted from the release time, so a delayed signal still gets its full open window.
        close_at: closeDelayMs > 0 ? new Date(releaseMs + closeDelayMs).toISOString() : null,
    };
    validateSignal(row);
    const signal = unwrap<Signal>(await supabase.from('signals').insert(row).select().single());
    if (signalData.send_email === false) {
        signal.email = { sent: 0, failed: 0 };
    } else {
        // Email and browser push go out together; push problems never block the broadcast.
        const [email] = await Promise.all([notifySignalByEmail(signal.id), notifySignalByPush(signal.id)]);
        signal.email = email;
    }
    return signal;
};

// Ask the server to email the signal's recipients. Never throws — the signal is
// already published, so an email problem must not look like a failed broadcast.
const notifySignalByEmail = async (signalId: number): Promise<EmailResult> => {
    // One id per publish. If the connection drops we ask again with the same id — the server
    // then skips emails that already went out, so a retry never sends anyone a second copy.
    const attemptId = crypto.randomUUID();
    let lastError = 'Email failed';
    for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
            const { data: { session } } = await supabase.auth.getSession();
            const res = await fetch('/api/notify-signal', {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${session?.access_token}` },
                body: JSON.stringify({ signal_id: signalId, attempt_id: attemptId }),
            });
            const body = await res.json().catch(() => ({}));
            if (res.ok && body.pending > 0 && !body.paused && session?.access_token) {
                fetch('/api/email-worker', {
                    method: 'POST',
                    headers: { authorization: `Bearer ${session.access_token}` },
                }).catch(() => undefined);
            }
            return res.ok
                ? {
                    sent: body.sent || 0,
                    failed: body.failed || 0,
                    unknown: body.unknown || 0,
                    pending: body.pending || 0,
                    paused: Boolean(body.paused),
                    message: typeof body.message === 'string' ? body.message : undefined,
                }
                : { error: body.message || 'Email failed' };
        } catch (e) {
            lastError = errorMessage(e); // network error — try once more with the same attempt id
        }
    }
    return { error: lastError };
};

// Ask the server to send a browser push notification to members with signal alerts on. Never throws.
const notifySignalByPush = async (signalId: number): Promise<void> => {
    try {
        const { data: { session } } = await supabase.auth.getSession();
        const res = await fetch('/api/notify-push', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${session?.access_token}` },
            body: JSON.stringify({ signal_id: signalId }),
        });
        if (!res.ok) console.warn('Web push not sent:', (await res.json().catch(() => ({}))).message);
    } catch (e) {
        console.warn('Web push not sent:', errorMessage(e));
    }
};

const takeSignal = async ({ signal_id }: { signal_id: number }): Promise<TakeSignalResult> => {
    return unwrap<TakeSignalResult>(await supabase.rpc('take_signal', { p_signal_id: signal_id }));
};

// The signed-in member's purchased signals (with full levels).
const getUserSignalHistory = async (_userId?: string | number): Promise<SignalHistoryItem[]> => {
    return unwrap<SignalHistoryItem[]>(await supabase.rpc('get_my_signal_history'));
};

/** A row of the "Recent signals" popup: direction and levels are null while the signal is open. */
export interface RecentSignal {
    id: number;
    symbol: string;
    status: string;
    created_at: string;
    release_at: string | null;
    closed: boolean;
    closed_at: string | null;
    type: string | null;
    entry_price: number | null;
    target_price: number | null;
    stop_loss: number | null;
}

// Latest broadcast signals for every member (the "Recent signals" popup).
const getRecentSignals = async (): Promise<RecentSignal[]> => {
    return unwrap<RecentSignal[]>(await supabase.rpc('get_recent_signals')) || [];
};

// Member: remove a signal from their own dashboard (live list + purchased history).
const hideSignal = async (id: number): Promise<MessageResponse> => {
    return unwrap<MessageResponse>(await supabase.rpc('hide_signal', { p_signal_id: id }));
};

const deleteSignal = async (id: number): Promise<MessageResponse> => {
    unwrap(await supabase.from('signals').delete().eq('id', id));
    return { message: 'Signal removed' };
};

const setGlobalTimer = async (minutes: number | string): Promise<{ expires_at: string }> => {
    return unwrap(await supabase.rpc('set_global_timer', { p_minutes: Number(minutes) }));
};

const getGlobalTimer = async (): Promise<GlobalTimer> => {
    return unwrap<GlobalTimer>(await supabase.rpc('get_global_timer'));
};

const clearGlobalTimer = async (): Promise<MessageResponse> => {
    return unwrap<MessageResponse>(await supabase.rpc('clear_global_timer'));
};

const requestSignalAccess = async (): Promise<MessageResponse> => {
    return unwrap<MessageResponse>(await supabase.rpc('request_signal_access'));
};

const getSignalRequests = async (): Promise<SignalRequest[]> => {
    return unwrap<SignalRequest[]>(await supabase
        .from('signal_requests')
        .select('*, User:profiles(name, wallet_balance)')
        .order('created_at', { ascending: false }));
};

const approveSignalRequest = async (id: number): Promise<MessageResponse> => {
    return unwrap<MessageResponse>(await supabase.rpc('approve_signal_request', { p_request_id: id }));
};

const extendSignalTimer = async (id: number, minutes: number): Promise<MessageResponse> => {
    return unwrap<MessageResponse>(await supabase.rpc('extend_signal_timer', { p_signal_id: id, p_minutes: minutes }));
};

// Admin: close a signal as 'TP Hit' / 'Stop Loss' / 'Closed' (settles user results via trigger).
const updateSignalStatus = async (id: number, status: string): Promise<MessageResponse> => {
    unwrap(await supabase.from('signals').update({ status }).eq('id', id));
    return { message: 'Signal updated' };
};

// Admin: close an open signal early in profit at the given price (before TP is hit).
// Saved as 'Early TP Hit' so members' results settle as a win, the same as 'TP Hit'.
const closeInProfit = async (id: number, price: number): Promise<MessageResponse> => {
    unwrap(await supabase.from('signals').update({ status: 'Early TP Hit', closed_price: price }).eq('id', id));
    return { message: 'Signal closed in profit' };
};

// Admin: shift an open signal's auto-close time by `seconds` (positive extends, negative reduces).
// Reads the latest close time from the database first, so quick repeated changes each apply cleanly.
const extendCloseTimer = async (id: number, seconds: number): Promise<MessageResponse> => {
    const current = unwrap<{ close_at: string | null }>(await supabase.from('signals')
        .select('close_at').eq('id', id).single());
    const now = Date.now() + serverTimeOffset;
    const base = Math.max(current?.close_at ? new Date(current.close_at).getTime() : now, now);
    const newCloseAt = new Date(base + seconds * 1000).toISOString();
    const rows = unwrap<{ id: number }[]>(await supabase.from('signals')
        .update({ close_at: newCloseAt }).eq('id', id).eq('status', 'Active').select('id'));
    if (!rows?.length) throw new Error('This signal is already closed.');
    return { message: seconds < 0 ? 'Close timer reduced' : 'Close timer extended' };
};

// Admin: remove a signal's auto-close time (it then stays open until closed by hand).
const removeCloseTimer = async (id: number): Promise<MessageResponse> => {
    unwrap(await supabase.from('signals').update({ close_at: null }).eq('id', id));
    return { message: 'Auto-close removed' };
};

// Public track record for the landing page (works logged out).
const getPublicStats = async (): Promise<PublicStats> => {
    return unwrap<PublicStats>(await supabase.rpc('get_public_stats'));
};

const signalService = {
    getSignalsDashboard,
    createSignal,
    closeInProfit,
    takeSignal,
    getUserSignalHistory,
    getRecentSignals,
    deleteSignal,
    hideSignal,
    setGlobalTimer,
    getGlobalTimer,
    clearGlobalTimer,
    requestSignalAccess,
    getSignalRequests,
    approveSignalRequest,
    extendSignalTimer,
    extendCloseTimer,
    updateSignalStatus,
    removeCloseTimer,
    getPublicStats
};

export default signalService;
