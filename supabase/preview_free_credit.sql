-- READ-ONLY preview: who would get the one-time $5 free credit. Changes nothing.
-- Run in Supabase -> SQL Editor before pressing "Give $5 free" in the admin panel.
-- (Members with no approved deposit who have not already received the free credit.)

select p.user_id, p.name, p.email, p.wallet_balance, p.is_active, p.created_at
from public.profiles p
where not p.is_admin
  and p.deleted_at is null
  and not exists (select 1 from public.transactions t
                  where t.user_id = p.id and t.type = 'deposit' and t.status = 'approved')
  and not exists (select 1 from public.transactions t
                  where t.user_id = p.id and t.type = 'free_credit')
order by p.created_at desc;
