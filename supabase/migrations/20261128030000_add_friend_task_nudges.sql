/*
  Audit friend-to-friend task nudges. Inserts are server-only so friendship,
  sharing, completion, and rate-limit checks cannot be bypassed by clients.
*/

CREATE TABLE IF NOT EXISTS public.friend_task_nudges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  delivered_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (sender_id <> recipient_id),
  CHECK (delivered_count >= 0)
);

CREATE INDEX IF NOT EXISTS friend_task_nudges_sender_task_created_idx
  ON public.friend_task_nudges(sender_id, task_id, created_at DESC);

CREATE INDEX IF NOT EXISTS friend_task_nudges_recipient_created_idx
  ON public.friend_task_nudges(recipient_id, created_at DESC);

ALTER TABLE public.friend_task_nudges ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.friend_task_nudges FROM anon, authenticated;
