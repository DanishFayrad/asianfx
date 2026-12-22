import type { Profile } from '@/types';
import { isSignalAdmin } from '@/lib/adminRole';

// ---------------------------------------------------------------------
// Route access rules — the single place that decides who may see what.
// (Data itself is also protected by Supabase RLS, so this is about UX:
//  nobody sees a page they can't use, and nobody gets stuck.)
//
// This file deliberately has NO Supabase / auth imports, so light public
// pages (like the landing page) can use these helpers without pulling in
// the auth libraries.
// ---------------------------------------------------------------------
export const ADMIN_ROUTES = ['/admin', '/transaction'];        // admins only
export const SIGNAL_ADMIN_ROUTES = ['/admin/signals'];         // limited admin: Broadcast Signal only
export const MEMBER_ROUTES = ['/dashboard', '/wallet'];        // any logged-in user (admins see their own view)
export const GUEST_ONLY_ROUTES = ['/login', '/register'];      // logged-in users are sent to their home

export const matches = (path: string | null, prefixes: string[]) =>
    prefixes.some((p) => path === p || path?.startsWith(`${p}/`));

// Super admins and members land on /dashboard; signal-only admins land on /admin/signals.
export const homeFor = (user?: Profile | null) => (isSignalAdmin(user) ? '/admin/signals' : '/dashboard');

/**
 * Routes where the AuthGuard has to run (access control + guest-only redirects).
 * Everything else is a plain public page and does not need the auth machinery.
 */
export const needsAuthGuard = (path: string | null) =>
    matches(path, ADMIN_ROUTES) || matches(path, MEMBER_ROUTES) || matches(path, GUEST_ONLY_ROUTES);

// Only allow internal paths in ?next= (blocks open-redirects like //evil.com).
export const safeNext = (value: string | null) =>
    (value && value.startsWith('/') && !value.startsWith('//') ? value : null);
