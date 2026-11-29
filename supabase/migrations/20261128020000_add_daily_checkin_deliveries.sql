/*
  Track morning check-ins and evening daily-task reminders independently from
  individual task due-time reminders. One notification of each type may be
  delivered to a device per local calendar date.
*/

CREATE TABLE IF NOT EXISTS public.daily_notification_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id UUID NOT NULL REFERENCES public.push_subscriptions(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL CHECK (
    notification_type IN ('morning_start', 'daily_tasks_8pm', 'daily_tasks_10pm')
  ),
  local_date DATE NOT NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ,
  UNIQUE (subscription_id, notification_type, local_date)
);

CREATE INDEX IF NOT EXISTS daily_notification_deliveries_subscription_idx
  ON public.daily_notification_deliveries(subscription_id);

ALTER TABLE public.daily_notification_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.daily_notification_deliveries FROM anon, authenticated;
