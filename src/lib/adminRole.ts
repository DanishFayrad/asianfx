import type { Profile } from '@/types';

/** True for the limited Signal Admin (Broadcast Signal tab only). */
export const isSignalAdmin = (user?: Profile | null): boolean =>
    Boolean(user?.is_admin && user?.admin_role === 'signals');

/** True for Super Admin (full admin panel access). */
export const isSuperAdmin = (user?: Profile | null): boolean =>
    Boolean(user?.is_admin && user?.admin_role !== 'signals');
