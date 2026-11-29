/*
  Existing subscriptions predate timezone capture. Keep them inactive until
  the updated client re-registers the device with its real IANA timezone.
*/

ALTER TABLE public.push_subscriptions
  ALTER COLUMN notifications_enabled SET DEFAULT false;

UPDATE public.push_subscriptions
SET notifications_enabled = false;
