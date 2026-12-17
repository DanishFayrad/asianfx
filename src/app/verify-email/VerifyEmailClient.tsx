'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import authService from '../../services/authService';
import toast from 'react-hot-toast';
import '../../styles/forgotPassword.css';
import { errorMessage } from '@/lib/supabaseClient';
import { useResendCooldown } from '@/hooks/useResendCooldown';
import { isCooldownErrorMessage } from '@/lib/otpCooldown';

export default function VerifyEmailClient() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const emailFromQuery = searchParams.get('email');
    const justSent = searchParams.get('sent') === '1';

    const [otp, setOtp] = useState('');
    const [loading, setLoading] = useState(false);
    const [resending, setResending] = useState(false);
    const verifyLock = useRef(false);
    const resendLock = useRef(false);
    const [email] = useState(emailFromQuery || '');
    const { secondsLeft: resendSecondsLeft, coolingDown, triggerCooldown } = useResendCooldown('signup', email, justSent);

    useEffect(() => {
        if (!emailFromQuery && !email) {
            toast.error('Email is missing. Please register again.');
            router.push('/register');
        }
    }, [emailFromQuery, email, router]);

    const cleanOtp = otp.replace(/\D/g, '').slice(0, 6);

    const handleVerify = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (verifyLock.current || loading) return;
        if (cleanOtp.length !== 6) {
            toast.error('Please enter the 6-digit verification code.');
            return;
        }
        verifyLock.current = true;
        setLoading(true);
        try {
            await authService.verifyOTP({ email, otp: cleanOtp });
            toast.success('Email verified! Welcome to AsianFX.');
            router.push('/dashboard');
        } catch (error) {
            toast.error(errorMessage(error, 'Verification failed. Incorrect OTP.'));
        } finally {
            verifyLock.current = false;
            setLoading(false);
        }
    };

    const handleResend = async () => {
        if (resendLock.current || resending || coolingDown || !email) return;
        resendLock.current = true;
        setResending(true);
        try {
            await authService.resendOTP({ email });
            triggerCooldown();
            toast.success('New verification code sent to your email!');
        } catch (error) {
            const msg = errorMessage(error, 'Failed to resend code');
            if (isCooldownErrorMessage(msg)) triggerCooldown();
            toast.error(msg);
        } finally {
            resendLock.current = false;
            setResending(false);
        }
    };

    return (
        <div className="forgot-password-container">
            <div className="forgot-password-card">
                <div className="logo-section">
                    <div className="logo-circle">
                        <img src="/images/envelope icon.png" alt="Email" style={{ width: '30px', filter: 'invert(1)' }} />
                    </div>
                    <h1 className="title">Verify Email</h1>
                    <p className="subtitle">We&apos;ve sent a 6-digit verification code to <br/><strong>{email}</strong></p>
                </div>

                <form onSubmit={handleVerify}>
                    <div className="form-group">
                        <label>Verification Code</label>
                        <input 
                            type="text" 
                            className="input-box" 
                            placeholder="Enter 6-digit code" 
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            value={otp}
                            onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            required 
                            autoFocus
                        />
                    </div>

                    <button type="submit" className="btn-primary" disabled={loading || cleanOtp.length !== 6}>
                        {loading ? (
                            <>
                                <div className="button-loader"></div>
                                <span>Verifying...</span>
                            </>
                        ) : (
                            'Verify & Activate'
                        )}
                    </button>
                    
                    <div className="resend-section">
                        <p className="resend-text">Didn&apos;t receive a code?</p>
                        <button 
                            type="button" 
                            className="resend-link"
                            onClick={handleResend}
                            disabled={resending || coolingDown}
                        >
                            {resending
                                ? 'Sending...'
                                : coolingDown
                                    ? `Resend Code (${resendSecondsLeft}s)`
                                    : 'Resend Code'}
                        </button>
                    </div>
                </form>

                <div className="back-to-login">
                    <Link href="/login">← Back to Login</Link>
                </div>
            </div>
        </div>
    );
}
