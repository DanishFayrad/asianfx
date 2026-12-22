'use client';

import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { needsAuthGuard } from '@/lib/routes';

/**
 * Access control is only needed on protected / guest-only routes. The AuthGuard
 * (and the Supabase libraries it pulls in) is therefore loaded lazily and only
 * on those routes — so plain public pages such as the landing page skip it
 * entirely and never download the auth code.
 */
const AuthGuard = dynamic(() => import('@/app/AuthGuard'));

export default function GuardedContent({ children }: { children: ReactNode }) {
    const pathname = usePathname();
    if (!needsAuthGuard(pathname)) return <>{children}</>;
    return <AuthGuard>{children}</AuthGuard>;
}
