import { createClient } from '@supabase/supabase-js';
import webPush from 'web-push';

const LOOKBACK_MINUTES = 10;

export default async () => {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || 'mailto:eoamediallc@gmail.com';

  if (!supabaseUrl || !supabaseSecretKey || !publicKey || !privateKey) {
    console.error('Task reminders are missing required server environment variables.');
    return;
  }

  const supabase = createClient(supabaseUrl, supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: subscriptions, error: subscriptionError } = await supabase
    .from('push_subscriptions')
    .select('id, user_id, endpoint, p256dh, auth, timezone')
    .eq('notifications_enabled', true);

  if (subscriptionError) {
    console.error('Unable to load push subscriptions:', subscriptionError.message);
    return;
  }

  if (!subscriptions?.length) {
    console.log('No enabled push subscriptions.');
    return;
  }

  const userIds = Array.from(new Set(subscriptions.map((subscription) => subscription.user_id)));
  const { data: tasks, error: taskError } = await supabase
    .from('tasks')
    .select(`
      id,
      user_id,
      title,
      due_date,
      due_time,
      completed_at,
      category:categories(name),
      recurrence:task_recurrence(pattern, weekly_day)
    `)
    .in('user_id', userIds)
    .not('due_time', 'is', null);

  if (taskError) {
    console.error('Unable to load reminder tasks:', taskError.message);
    return;
  }

  webPush.setVapidDetails(subject, publicKey, privateKey);

  const now = new Date();
  const previous = new Date(now.getTime() - LOOKBACK_MINUTES * 60 * 1000);
  let delivered = 0;
  let skipped = 0;
  let failed = 0;

  for (const subscription of subscriptions) {
    const timezone = validTimezone(subscription.timezone);
    const currentLocal = localParts(now, timezone);
    const previousLocal = localParts(previous, timezone);

    for (const task of tasks || []) {
      if (task.user_id !== subscription.user_id || !task.due_time) continue;

      const recurrence = relationValue(task.recurrence);
      const pattern = recurrence?.pattern || 'none';
      const reminderDate = reminderDateForTask(task, pattern, currentLocal);

      if (!reminderDate) continue;
      if (!isWithinWindow(reminderDate, task.due_time, previousLocal, currentLocal)) continue;
      if (wasCompletedForOccurrence(task.completed_at, pattern, currentLocal, timezone)) continue;

      const { data: claim, error: claimError } = await supabase
        .from('task_reminder_deliveries')
        .insert({
          task_id: task.id,
          subscription_id: subscription.id,
          reminder_date: reminderDate,
          reminder_time: task.due_time,
        })
        .select('id')
        .single();

      if (claimError) {
        if (claimError.code === '23505') skipped += 1;
        else console.error('Unable to claim task reminder:', claimError.message);
        continue;
      }

      const category = relationValue(task.category);
      const categorySuffix = category?.name ? ` in ${category.name}` : '';
      const payload = JSON.stringify({
        title: task.title,
        body: `Due at ${displayTime(task.due_time)}${categorySuffix}`,
        url: `/checklist?task=${encodeURIComponent(task.id)}`,
        tag: `task-${task.id}-${reminderDate}-${task.due_time}`,
      });

      try {
        await webPush.sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          payload,
          { TTL: 300, urgency: 'normal' }
        );

        await supabase
          .from('task_reminder_deliveries')
          .update({ delivered_at: new Date().toISOString() })
          .eq('id', claim.id);
        delivered += 1;
      } catch (error) {
        const statusCode = error?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await supabase.from('push_subscriptions').delete().eq('id', subscription.id);
        } else {
          await supabase.from('task_reminder_deliveries').delete().eq('id', claim.id);
        }
        failed += 1;
      }
    }
  }

  console.log(`Task reminder run complete: ${delivered} delivered, ${skipped} duplicates, ${failed} failed.`);
};

export const config = {
  schedule: '*/5 * * * *',
};

function relationValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function validTimezone(value) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format();
    return value;
  } catch {
    return 'UTC';
  }
}

function localParts(date, timezone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value])
  );
  const weekday = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[parts.weekday];

  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    weekday,
  };
}

function reminderDateForTask(task, pattern, currentLocal) {
  if (task.due_date && task.due_date > currentLocal.date) return null;

  if (pattern === 'daily') return currentLocal.date;

  if (pattern === 'weekly') {
    const recurrence = relationValue(task.recurrence);
    return recurrence?.weekly_day === currentLocal.weekday ? currentLocal.date : null;
  }

  return task.due_date === currentLocal.date ? task.due_date : null;
}

function wasCompletedForOccurrence(completedAt, pattern, currentLocal, timezone) {
  if (!completedAt) return false;
  if (pattern === 'none') return true;
  return localParts(new Date(completedAt), timezone).date === currentLocal.date;
}

function isWithinWindow(reminderDate, reminderTime, previousLocal, currentLocal) {
  const [hours, minutes] = reminderTime.split(':').map(Number);
  const taskMinutes = hours * 60 + minutes;

  if (previousLocal.date === currentLocal.date) {
    return reminderDate === currentLocal.date &&
      taskMinutes >= previousLocal.minutes &&
      taskMinutes <= currentLocal.minutes;
  }

  return (
    (reminderDate === previousLocal.date && taskMinutes >= previousLocal.minutes) ||
    (reminderDate === currentLocal.date && taskMinutes <= currentLocal.minutes)
  );
}

function displayTime(value) {
  const [hours, minutes] = value.split(':').map(Number);
  const suffix = hours >= 12 ? 'PM' : 'AM';
  const displayHours = hours % 12 || 12;
  return `${displayHours}:${String(minutes).padStart(2, '0')} ${suffix}`;
}
