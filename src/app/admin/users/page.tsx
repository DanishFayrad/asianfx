'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import ThemeToggle from '@/components/ThemeToggle';
import ConfirmDialog from '@/components/ConfirmDialog';
import AdminSidebar from '../../../components/AdminSidebar';
import AdminUsersTable from '../../../components/AdminUsersTable';
import { useCurrentUser, useLogout } from '@/hooks/useAuth';
import { queryKeys, useAdminStats, useAdminUsers } from '@/hooks/queries';
import { errorMessage, supabase } from '@/lib/supabaseClient';
import '../../../styles/adminSignals.css';

export default function AdminUsersPage() {
    // Access (admins only) is enforced by AuthGuard before this page renders.
    const { user } = useCurrentUser();
    const handleLogout = useLogout();
    const isAdmin = !!user?.is_admin;

    const [isSidebarOpen, setIsSidebarOpen] = useState(false);
    const usersQuery = useAdminUsers(isAdmin);
    const statsQuery = useAdminStats(isAdmin);
    const users = usersQuery.data ?? [];
    const pendingDeposits = statsQuery.data?.pending_deposits || 0;
    const queryClient = useQueryClient();

    // "Give $5 free": one-time credit + congratulations email for members who never deposited.
    const [freeCreditOpen, setFreeCreditOpen] = useState(false);
    const [freeCreditBusy, setFreeCreditBusy] = useState(false);
    const giveFreeCredit = async () => {
        setFreeCreditBusy(true);
        try {
            const { data: { session } } = await supabase.auth.getSession();
            const res = await fetch('/api/free-credit', {
                method: 'POST',
                headers: { authorization: `Bearer ${session?.access_token}` },
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) { toast.error(body.message || 'Could not give the free credit'); return; }
            if (!body.credited) toast('Everyone without a deposit already got the $5. Nobody was paid again.');
            else toast.success(`$5 given to ${body.credited} member(s). Emails sent: ${body.sent}`);
            queryClient.invalidateQueries({ queryKey: queryKeys.adminUsers });
            queryClient.invalidateQueries({ queryKey: queryKeys.adminStats });
        } catch (e) {
            toast.error(errorMessage(e, 'Could not give the free credit'));
        } finally {
            setFreeCreditBusy(false);
            setFreeCreditOpen(false);
        }
    };

    if (!user || !user.is_admin) {
        return (
            <div style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--t-bg)', color: 'var(--t-text)' }}>
                <div className="loader">Loading Admin Panel...</div>
            </div>
        );
    }

    return (
        <div className="admin-layout">
            <AdminSidebar
                active="users"
                user={user}
                pendingDeposits={pendingDeposits}
                onLogout={handleLogout}
                isOpen={isSidebarOpen}
                onClose={() => setIsSidebarOpen(false)}
            />

            {isSidebarOpen && <div className="admin-backdrop" onClick={() => setIsSidebarOpen(false)}></div>}

            <main className="admin-main-content">
                <header className="admin-top-navbar">
                    <div style={{ display: 'flex', alignItems: 'center' }}>
                        <button className="admin-btn-hamburger" onClick={() => setIsSidebarOpen(true)}>☰</button>
                        <div>
                            <h2 className="admin-page-title">Users</h2>
                            <p className="admin-subtitle">All registered members & their deposits</p>
                        </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <button
                            type="button"
                            onClick={() => setFreeCreditOpen(true)}
                            style={{ background: 'var(--btn-primary, #fcd34d)', color: 'var(--t-on-accent)', border: 'none', borderRadius: 10, padding: '8px 14px', fontWeight: 700, cursor: 'pointer' }}
                        >
                            🎁 Give $5 free
                        </button>
                        <ThemeToggle />
                    </div>
                </header>

                <ConfirmDialog
                    open={freeCreditOpen}
                    title="Give $5 free?"
                    message="Every member who registered but never deposited gets $5 in their wallet (only once), their account becomes active, and they get a congratulations email. They will not get the $5 bonus again on their first deposit."
                    confirmLabel="Yes, give $5"
                    busy={freeCreditBusy}
                    onConfirm={giveFreeCredit}
                    onCancel={() => setFreeCreditOpen(false)}
                />

                <div style={{ padding: '2rem' }}>
                    <AdminUsersTable users={users} loading={usersQuery.isPending} />
                </div>
            </main>
        </div>
    );
}
