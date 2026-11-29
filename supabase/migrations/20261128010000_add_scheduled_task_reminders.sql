/*
  Add per-device timezone settings and a server-only delivery ledger.
  The delivery ledger prevents duplicate reminders when scheduler windows overlap.
*/

ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'UTC',
  ADD COLUMN IF NOT EXISTS notifications_enabled BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS public.task_reminder_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  subscription_id UUID NOT NULL REFERENCES public.push_subscriptions(id) ON DELETE CASCADE,
  reminder_date DATE NOT NULL,
  reminder_time TIME NOT NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ,
  UNIQUE (task_id, subscription_id, reminder_date, reminder_time)
);

CREATE INDEX IF NOT EXISTS task_reminder_deliveries_subscription_idx
  ON public.task_reminder_deliveries(subscription_id);

ALTER TABLE public.task_reminder_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.task_reminder_deliveries FROM anon, authenticated;
