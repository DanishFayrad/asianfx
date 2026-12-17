'use client';

import React, { Suspense, useState, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import authService from '@/services/authService';
import { authKeys } from '@/hooks/useAuth';
import toast from 'react-hot-toast';
import '../../styles/otp.css';
import { errorMessage } from '@/lib/supabaseClient';
import { useResendCooldown } from '@/hooks/useResendCooldown';
import { isCooldownErrorMessage } from '@/lib/otpCooldown';

const OTP_LIFETIME_MS = 2 * 60 * 1000;

function OtpClient() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const queryClient = useQueryClient();
    const email = searchParams.get('email');
    const justSent = searchParams.get('sent') === '1';

    const [otp, setOtp] = useState(['', '', '', '', '', '']);
    const [loading, setLoading] = useState(false);
    const verifyLock = useRef(false);
    const resendLock = useRef(false);
    const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
    const { secondsLeft: resendSecondsLeft, coolingDown, triggerCooldown } = useResendCooldown('signup', email, justSent);

    // The code is valid for 2 minutes; restarts whenever a new code is sent.
    const [expiresAt, setExpiresAt] = useState(() => Date.now() + OTP_LIFETIME_MS);
    const [now, setNow] = useState(() => Date.now());
    const secondsLeft = Math.max(0, Math.ceil((expiresAt - now) / 1000));
    const expired = secondsLeft === 0;
    const [resending, setResending] = useState(false);

    useEffect(() => {
        if (expired) return;
        const id = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(id);
    }, [expired, expiresAt]);

    useEffect(() => {
        if (!email) {
            toast.error('Email is missing. Please register again.');
            router.push('/register');
        }
    }, [email, router]);

    const handlePaste = (e: React.ClipboardEvent) => {
        e.preventDefault();
        const text = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
        if (!text) return;

        const newOtp = ['', '', '', '', '', ''];
        text.split('').forEach((c, i) => {
            if (i < 6) newOtp[i] = c;
        });
        setOtp(newOtp);

        const focusIdx = Math.min(text.length, 5);
        inputRefs.current[focusIdx]?.focus();
    };

    const handleChange = (index: number, val: string) => {
        const clean = val.replace(/\D/g, '');
        if (clean.length > 1) {
            // User pasted into a single input
            const newOtp = ['', '', '', '', '', ''];
            clean.slice(0, 6).split('').forEach((c, i) => {
                if (i < 6) newOtp[i] = c;
            });
            setOtp(newOtp);
            const focusIdx = Math.min(clean.length, 5);
            inputRefs.current[focusIdx]?.focus();
            return;
        }

        const newOtp = [...otp];
        newOtp[index] = clean;
        setOtp(newOtp);

        if (clean && index < 5) {
            inputRefs.current[index + 1]?.focus();
        }
    };

    const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Backspace' && !otp[index] && index > 0) {
            inputRefs.current[index - 1]?.focus();
        }
    };

    const handleVerify = async (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        if (verifyLock.current || loading) return;
        const otpString = otp.join('').trim().replace(/\D/g, '');
        if (otpString.length !== 6) {
            toast.error('Please enter the full 6-digit code');
            return;
        }

        verifyLock.current = true;
        setLoading(true);
        try {
            await authService.verifyOTP({ email: email || '', otp: otpString });
            toast.success('Email verified! Welcome to AsianFX.');
            // Refetch the current user session and redirect to dashboard
            await queryClient.refetchQueries({ queryKey: authKeys.user });
            router.push('/dashboard');
        } catch (error) {
            console.error('OTP verification error:', error);
            const msg = errorMessage(error, 'Verification failed. Incorrect OTP.');
            toast.error(msg);
        } finally {
            verifyLock.current = false;
            setLoading(false);
        }
    };

    const handleResend = async () => {
        if (resendLock.current || resending || coolingDown) return;
        resendLock.current = true;
        setResending(true);
        try {
            await authService.resendOTP({ email: email || '' });
            triggerCooldown();
            toast.success('New verification code sent to your email!');
            setOtp(['', '', '', '', '', '']);
            const t = Date.now();
            setNow(t);
            setExpiresAt(t + OTP_LIFETIME_MS);
            inputRefs.current[0]?.focus();
        } catch (error) {
            const msg = errorMessage(error, 'Failed to resend code');
            if (isCooldownErrorMessage(msg)) triggerCooldown();
            toast.error(msg);
        } finally {
            resendLock.current = false;
            setResending(false);
        }
    };

    const timerText = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;

    return (
        <div className="otp-container">
            <div className="otp-card">
                <Link href="/" className="otp-logo" aria-label="AsianFX home" title="Home">
                    <img src="/images/logo-mark.png" alt="AsianFX" width={56} height={56} />
                </Link>

                <h2 className="otp-title">Verify your email</h2>
                <p className="otp-subtitle">
                    Enter the 6-digit code we sent to<br />
                    <strong>{email}</strong>
                </p>

                <form onSubmit={handleVerify}>
                    <div className="otp-inputs" onPaste={handlePaste}>
                        {otp.map((digit, index) => (
                            <input
                                key={index}
                                ref={(el) => { inputRefs.current[index] = el; }}
                                type="text"
                                inputMode="numeric"
                                autoComplete={index === 0 ? 'one-time-code' : 'off'}
                                aria-label={`Digit ${index + 1}`}
                                maxLength={1}
                                value={digit}
                                className={digit ? 'filled' : ''}
                                onChange={(e) => handleChange(index, e.target.value)}
                                onKeyDown={(e) => handleKeyDown(index, e)}
                            />
                        ))}
                    </div>

                    <p className={`otp-timer${expired ? ' expired' : secondsLeft <= 30 ? ' warn' : ''}`} aria-live="polite">
                        {expired
                            ? 'Code expired. Please request a new one.'
                            : <>Code expires in <span className="num">{timerText}</span></>}
                    </p>

                    <button
                        type="submit"
                        className="verify-btn"
                        disabled={loading || otp.join('').trim().length !== 6}
                    >
                        {loading ? <><span className="btn-spinner dark"></span>Verifying…</> : 'Verify Code'}
                    </button>
                </form>

                <p className="otp-resend">
                    Didn&apos;t get the code?{' '}
                    <button type="button" onClick={handleResend} disabled={resending || coolingDown}>
                        {resending
                            ? 'Sending…'
                            : coolingDown
                                ? `Resend code in ${resendSecondsLeft}s`
                                : 'Resend code'}
                    </button>
                </p>

                <div className="otp-footer">
                    <Link href="/login">← Back to Login</Link>
                    <span className="otp-secure">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
                        Secured connection
                    </span>
                </div>
            </div>
        </div>
    );
}

export default function Otp() {
    return (
        <Suspense fallback={
            <div className="otp-container">
                <div className="otp-card" style={{ textAlign: 'center', padding: '50px' }}>
                    <div className="loading-spinner"></div>
                    <p style={{ color: 'var(--t-text)', marginTop: '20px' }}>Loading verification page...</p>
                </div>
            </div>
        }>
            <OtpClient />
        </Suspense>
    );
}
