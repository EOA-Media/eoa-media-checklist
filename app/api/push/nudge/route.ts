import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import webPush from 'web-push';

export const runtime = 'nodejs';

const NUDGE_COOLDOWN_MINUTES = 30;
const DAILY_NUDGE_LIMIT = 20;

export async function POST(request: NextRequest) {
  const authorization = request.headers.get('authorization');
  const accessToken = authorization?.startsWith('Bearer ')
    ? authorization.slice(7)
    : null;

  if (!accessToken) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || 'mailto:eoamediallc@gmail.com';

  if (!supabaseUrl || !supabaseAnonKey || !supabaseSecretKey || !publicKey || !privateKey) {
    return NextResponse.json({ error: 'Friend notifications are not configured' }, { status: 503 });
  }

  let body: { taskId?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  if (!body.taskId) {
    return NextResponse.json({ error: 'Task is required' }, { status: 400 });
  }

  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const { data: userData, error: userError } = await authClient.auth.getUser(accessToken);
  const sender = userData.user;

  if (userError || !sender) {
    return NextResponse.json({ error: 'Invalid session' }, { status: 401 });
  }

  const admin = createClient(supabaseUrl, supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: task, error: taskError } = await admin
    .from('tasks')
    .select('id, user_id, category_id, title, completed_at')
    .eq('id', body.taskId)
    .maybeSingle();

  if (taskError || !task || task.user_id === sender.id) {
    return NextResponse.json({ error: 'Shared task not found' }, { status: 404 });
  }

  if (task.completed_at) {
    return NextResponse.json({ error: 'This task is already completed' }, { status: 409 });
  }

  if (!task.category_id) {
    return NextResponse.json({ error: 'This task is not shared with you' }, { status: 403 });
  }

  const [userA, userB] = [sender.id, task.user_id].sort();
  const [{ data: friendship }, { data: categoryShare }] = await Promise.all([
    admin
      .from('friendships')
      .select('user_a')
      .eq('user_a', userA)
      .eq('user_b', userB)
      .maybeSingle(),
    admin
      .from('checklist_category_shares')
      .select('category_id')
      .eq('owner_id', task.user_id)
      .eq('viewer_id', sender.id)
      .eq('category_id', task.category_id)
      .maybeSingle(),
  ]);

  if (!friendship || !categoryShare) {
    return NextResponse.json({ error: 'This task is not shared with you' }, { status: 403 });
  }

  const cooldownStart = new Date(Date.now() - NUDGE_COOLDOWN_MINUTES * 60 * 1000).toISOString();
  const dayStart = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [{ data: recentNudge }, { count: dailyNudgeCount }] = await Promise.all([
    admin
      .from('friend_task_nudges')
      .select('id')
      .eq('sender_id', sender.id)
      .eq('task_id', task.id)
      .gte('created_at', cooldownStart)
      .limit(1)
      .maybeSingle(),
    admin
      .from('friend_task_nudges')
      .select('id', { count: 'exact', head: true })
      .eq('sender_id', sender.id)
      .gte('created_at', dayStart),
  ]);

  if (recentNudge) {
    return NextResponse.json(
      { error: 'You already nudged this task recently. Try again later.' },
      { status: 429 }
    );
  }

  if ((dailyNudgeCount || 0) >= DAILY_NUDGE_LIMIT) {
    return NextResponse.json(
      { error: 'You reached the daily nudge limit. Try again tomorrow.' },
      { status: 429 }
    );
  }

  const [{ data: senderProfile }, { data: subscriptions, error: subscriptionError }] =
    await Promise.all([
      admin.from('profiles').select('name, username').eq('id', sender.id).single(),
      admin
        .from('push_subscriptions')
        .select('id, endpoint, p256dh, auth')
        .eq('user_id', task.user_id)
        .eq('notifications_enabled', true),
    ]);

  if (subscriptionError || !subscriptions?.length) {
    return NextResponse.json(
      { error: 'Your friend has not enabled notifications yet.' },
      { status: 409 }
    );
  }

  const { data: nudge, error: nudgeError } = await admin
    .from('friend_task_nudges')
    .insert({
      sender_id: sender.id,
      recipient_id: task.user_id,
      task_id: task.id,
    })
    .select('id')
    .single();

  if (nudgeError || !nudge) {
    return NextResponse.json({ error: 'The reminder could not be created' }, { status: 500 });
  }

  const senderName = senderProfile?.name || senderProfile?.username || 'A friend';
  const taskTitle = task.title.length > 100 ? `${task.title.slice(0, 97)}...` : task.title;
  const payload = JSON.stringify({
    title: `${senderName} sent you a reminder`,
    body: `${senderName} says: time to complete "${taskTitle}".`,
    url: `/checklist?task=${encodeURIComponent(task.id)}`,
    tag: `friend-nudge-${nudge.id}`,
  });

  webPush.setVapidDetails(subject, publicKey, privateKey);

  let delivered = 0;
  const expiredIds: string[] = [];

  await Promise.all(
    subscriptions.map(async (subscription) => {
      try {
        await webPush.sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          payload,
          { TTL: 300, urgency: 'normal' }
        );
        delivered += 1;
      } catch (error) {
        const statusCode = (error as { statusCode?: number }).statusCode;
        if (statusCode === 404 || statusCode === 410) expiredIds.push(subscription.id);
      }
    })
  );

  if (expiredIds.length) {
    await admin.from('push_subscriptions').delete().in('id', expiredIds);
  }

  await admin
    .from('friend_task_nudges')
    .update({ delivered_count: delivered })
    .eq('id', nudge.id);

  if (!delivered) {
    return NextResponse.json(
      { error: 'The notification service could not reach your friend.' },
      { status: 502 }
    );
  }

  return NextResponse.json({ delivered });
}
