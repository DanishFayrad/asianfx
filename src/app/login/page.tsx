'use client';

import React, { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation } from '@tanstack/react-query';
import authService from '@/services/authService';
import { useSetCurrentUser } from '@/hooks/useAuth';
import { errorMessage } from '@/lib/supabaseClient';
import Link from 'next/link';
import PasswordEye from '@/components/PasswordEye';
import toast from 'react-hot-toast';
import '../../styles/register.css';

const GoogleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z" />
    <path fill="#FF3D00" d="m6.306 14.691 6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z" />
    <path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238C29.211 35.091 26.715 36 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z" />
    <path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303a12.04 12.04 0 0 1-4.087 5.571l.003-.002 6.19 5.238C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z" />
  </svg>
);

export default function Login() {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');

  const setCurrentUser = useSetCurrentUser();
  const submitLock = useRef(false);

  // Redirect after login is handled centrally by AuthGuard (honours ?next=) once the user is set.
  const login = useMutation({
    mutationFn: authService.login,
    onSuccess: (data) => setCurrentUser(data.user),
  });
  const isLoading = login.isPending;
  const isError = login.isError;
  const message = errorMessage(login.error, 'Login failed');

  // Google sign-in redirects the whole page to Google, so this normally never resolves.
  const googleLogin = useMutation({ mutationFn: authService.loginWithGoogle });
  const handleGoogle = async () => {
    if (googleLogin.isPending || isLoading) return;
    try {
      await googleLogin.mutateAsync();
    } catch (err) {
      toast.error(errorMessage(err, 'Google sign-in failed'));
    }
  };

  const togglePasswordVisibility = () => {
    setShowPassword(!showPassword);
  };

  const handleLogin = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitLock.current || isLoading) return;
    submitLock.current = true;
    try {
      await login.mutateAsync({ email, password });
    } catch (err) {
      const errMsg = errorMessage(err, '');
      if (/not confirmed/i.test(errMsg)) {
        toast.error('Email not verified. Please verify your 6-digit code.');
        router.push(`/otp?email=${encodeURIComponent(email)}`);
      }
    } finally {
      submitLock.current = false;
    }
  };

  // Same look as the Create Account page (register.css).
  return (
    <div className="register-page-wrapper">
      <div className="register-card">
        <Link href="/" className="back-link auth-back" aria-label="Back to Home" title="Back to Home">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M19 12H5M12 19L5 12L12 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </Link>

        <div className="register-header">
          <div className="register-logo-icon">
            <Link href="/" aria-label="AsianFX home" title="Home" style={{ display: 'block', width: '100%', height: '100%' }}><img src="/images/logo-mark.png" style={{ width: '100%', height: '100%' }} alt="AsianFX Signals" /></Link>
          </div>
          <h1>Welcome Back</h1>
          <p>Sign in to your trading account</p>
        </div>

        {isError && (
          <div style={{
            color: '#fb7185',
            backgroundColor: 'rgba(244, 63, 94, 0.1)',
            padding: '12px',
            borderRadius: '12px',
            marginBottom: '24px',
            fontSize: '14px',
            textAlign: 'center',
            border: '1px solid rgba(244, 63, 94, 0.2)'
          }}>
            {message}
          </div>
        )}

        <form onSubmit={handleLogin} className="register-form">
          <div className="input-field-group">
            <label>Email Address</label>
            <div className="input-field-container">
              <input
                type="email"
                placeholder="name@example.com"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="input-field-group">
            <label>Password</label>
            <div className="input-field-container">
              <input
                id="passwordField"
                type={showPassword ? 'text' : 'password'}
                placeholder="Enter your password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button
                type="button"
                className="password-toggle-btn"
                onClick={togglePasswordVisibility}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                title={showPassword ? 'Hide password' : 'Show password'}
                style={{ color: showPassword ? 'var(--t-gold)' : 'var(--t-text-muted)' }}
              >
                <PasswordEye visible={showPassword} />
              </button>
            </div>
          </div>

          <div className="auth-options">
            <label>
              <input type="checkbox" /> Remember me
            </label>
            <Link href="/forgot-password">Forgot password?</Link>
          </div>

          <button type="submit" className="signup-submit-btn" disabled={isLoading}>
            {isLoading ? <><span className="btn-spinner dark"></span>Signing In...</> : 'Sign In'}
          </button>
        </form>

        <div className="auth-divider">or</div>

        <button
          type="button"
          className="google-btn"
          onClick={handleGoogle}
          disabled={googleLogin.isPending || isLoading}
        >
          {googleLogin.isPending
            ? <><span className="btn-spinner dark"></span>Connecting…</>
            : <><GoogleIcon />Continue with Google</>}
        </button>

        <div className="register-footer">
          Don&apos;t have an account? <Link href="/register">Sign up</Link>
        </div>
      </div>
    </div>
  );
}
