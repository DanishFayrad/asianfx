'use client';

import React, { useState, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import authService from '../../services/authService';
import { useClearSession } from '@/hooks/useAuth';
import toast from 'react-hot-toast';
import '../../styles/forgotPassword.css';
import { errorMessage } from '@/lib/supabaseClient';
import { useResendCooldown } from '@/hooks/useResendCooldown';
import { isCooldownErrorMessage } from '@/lib/otpCooldown';

export default function ForgotPassword() {
    const router = useRouter();
    const clearSession = useClearSession();
    const [step, setStep] = useState(1); // 1: Email, 2: Reset
    const [loading, setLoading] = useState(false);
    const [resending, setResending] = useState(false);
    const sendLock = useRef(false);
    const resetLock = useRef(false);
    const resendLock = useRef(false);
    const [email, setEmail] = useState('');
    const [otp, setOtp] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const { secondsLeft: resendSecondsLeft, coolingDown, triggerCooldown } = useResendCooldown('recovery', email);

    const handleSendOTP = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (sendLock.current || loading) return;
        const cleanEmail = email.trim();
        if (!cleanEmail) {
            toast.error('Please enter your email address');
            return;
        }
        sendLock.current = true;
        setLoading(true);
        try {
            await authService.forgotPassword({ email: cleanEmail });
            triggerCooldown();
            toast.success('Reset code sent to your email!');
            setStep(2);
        } catch (error) {
            const msg = errorMessage(error, 'Failed to send reset code');
            if (isCooldownErrorMessage(msg)) triggerCooldown();
            toast.error(msg);
        } finally {
            sendLock.current = false;
            setLoading(false);
        }
    };

    const handleResetPassword = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (resetLock.current || loading) return;
        if (newPassword !== confirmPassword) {
            return toast.error('Passwords do not match');
        }
        if (newPassword.length < 6) {
            return toast.error('Password must be at least 6 characters');
        }

        resetLock.current = true;
        setLoading(true);
        try {
            await authService.resetPassword({ email, otp: otp.trim(), newPassword });
            // Verifying the code briefly signs the user in; clear it so /login doesn't bounce to the dashboard.
            clearSession();
            toast.success('Password reset successfully! Please login with your new password.');
            router.push('/login');
        } catch (error) {
            toast.error(errorMessage(error, 'Reset failed. Check your OTP.'));
        } finally {
            resetLock.current = false;
            setLoading(false);
        }
    };

    const handleResend = async () => {
        if (resendLock.current || resending || loading || coolingDown) return;
        resendLock.current = true;
        setResending(true);
        try {
            await authService.forgotPassword({ email });
            triggerCooldown();
            toast.success('A new code has been sent to your email.');
        } catch (error) {
            const msg = errorMessage(error, 'Could not resend code. Please wait a minute and try again.');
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
                        <Link href="/" aria-label="AsianFX home" title="Home" style={{ display: 'grid', placeItems: 'center' }}><img src="/images/logo-mark.png" alt="" style={{ width: '34px' }} /></Link>
                    </div>
                    <h1 className="title">Reset Password</h1>
                    <div className="step-indicator">
                        <div className={`step-dot ${step === 1 ? 'active' : ''}`}></div>
                        <div className={`step-dot ${step === 2 ? 'active' : ''}`}></div>
                    </div>
                </div>

                {step === 1 ? (
                    <form onSubmit={handleSendOTP}>
                        <p className="subtitle">Enter the email associated with your account and we'll send you a 6-digit verification code.</p>
                        
                        <div className="form-group">
                            <label>Email Address</label>
                            <input 
                                type="email" 
                                className="input-box" 
                                placeholder="name@example.com" 
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                required 
                            />
                        </div>

                        <button type="submit" className="btn-primary" disabled={loading}>
                            {loading ? 'Sending Code...' : 'Send Verification Code'}
                        </button>
                    </form>
                ) : (
                    <form onSubmit={handleResetPassword}>
                        <p className="subtitle">We sent an email to <strong>{email}</strong>. Click the <strong>Reset password</strong> link in it, or enter the code from the email below with your new password.</p>
                        
                        <div className="form-group">
                            <label>Verification Code</label>
                            <input 
                                type="text" 
                                className="input-box" 
                                placeholder="Enter the code from your email"
                                maxLength={8}
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                value={otp}
                                onChange={(e) => setOtp(e.target.value)}
                                required 
                            />
                        </div>

                        <div className="form-group">
                            <label>New Password</label>
                            <input 
                                type="password" 
                                className="input-box" 
                                placeholder="Min 6 characters" 
                                value={newPassword}
                                onChange={(e) => setNewPassword(e.target.value)}
                                required 
                            />
                        </div>

                        <div className="form-group">
                            <label>Confirm Password</label>
                            <input 
                                type="password" 
                                className="input-box" 
                                placeholder="Repeat your new password" 
                                value={confirmPassword}
                                onChange={(e) => setConfirmPassword(e.target.value)}
                                required 
                            />
                        </div>

                        <button type="submit" className="btn-primary" disabled={loading}>
                            {loading ? 'Resetting...' : 'Update Password'}
                        </button>

                        <button
                            type="button"
                            disabled={loading || resending || coolingDown}
                            style={{ background: 'transparent', border: 'none', color: 'var(--t-gold)', marginTop: '1rem', cursor: loading || resending || coolingDown ? 'default' : 'pointer', opacity: loading || resending || coolingDown ? 0.65 : 1, fontSize: '0.85rem', fontWeight: 600, display: 'block', width: '100%' }}
                            onClick={handleResend}
                        >
                            {resending
                                ? 'Sending…'
                                : coolingDown
                                    ? `Resend code in ${resendSecondsLeft}s`
                                    : "Didn't get the code? Resend"}
                        </button>

                        <button
                            type="button"
                            style={{ background: 'transparent', border: 'none', color: 'var(--text-dim)', marginTop: '0.5rem', cursor: 'pointer', fontSize: '0.85rem', display: 'block', width: '100%' }}
                            onClick={() => setStep(1)}
                        >
                            Back to email entry
                        </button>
                    </form>
                )}

                <div className="back-to-login">
                    <Link href="/login">← Back to Login</Link>
                </div>
            </div>
        </div>
    );
}
