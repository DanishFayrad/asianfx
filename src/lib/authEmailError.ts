/** Turn a Supabase Auth email error into a message a member can act on. */
export const mapAuthEmailError = (
    error: { code?: string; message?: string } | null | undefined,
    fallback = 'Email failed',
): string => {
    const code = error?.code || '';
    const message = error?.message || '';
    // GoTrue's hourly cap (Authentication → Rate Limits). Independent of the Resend signal mailer.
    if (/over_email_send_rate_limit/i.test(code) || /email rate limit exceeded/i.test(message)) {
        return 'Email rate limit exceeded. Too many confirmation or reset emails were sent. Please wait a while and try again.';
    }
    // Per-address cooldown, usually about a minute.
    if (/over_request_rate_limit/i.test(code) || /security purposes/i.test(message)) {
        return 'Please wait a moment before requesting another code.';
    }
    return message || fallback;
};
