'use client';

import { useEffect, useState } from 'react';
import { Bell, BellRing, CheckCircle2, ExternalLink, Loader2, Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { createClient } from '@/lib/supabase/client';

type PermissionState = NotificationPermission | 'unsupported';

interface NotificationSetupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function NotificationSetupDialog({
  open,
  onOpenChange,
}: NotificationSetupDialogProps) {
  const [permission, setPermission] = useState<PermissionState>('unsupported');
  const [isSupported, setIsSupported] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isWorking, setIsWorking] = useState(false);
  const [serviceWorkerReady, setServiceWorkerReady] = useState(false);
  const [deviceRegistered, setDeviceRegistered] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const supportsNotifications =
      'serviceWorker' in navigator &&
      'Notification' in window &&
      'PushManager' in window;
    const iOSDevice =
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone);

    setIsSupported(supportsNotifications);
    setIsIOS(iOSDevice);
    setIsStandalone(standalone);
    setPermission(supportsNotifications ? Notification.permission : 'unsupported');

    if (!supportsNotifications) return;

    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then(() => navigator.serviceWorker.ready)
      .then(() => setServiceWorkerReady(true))
      .catch(() => {
        setMessage('The notification service could not start. Refresh and try again.');
      });
  }, []);

  const registerDevice = async () => {
    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    if (!publicKey) {
      throw new Error('Web Push public key is missing');
    }

    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }

    const supabase = createClient();
    const { data: userData, error: userError } = await supabase.auth.getUser();
    const user = userData.user;
    const serialized = subscription.toJSON();

    if (userError || !user || !serialized.endpoint || !serialized.keys?.p256dh || !serialized.keys.auth) {
      throw new Error('The device subscription could not be saved');
    }

    const { error } = await supabase.from('push_subscriptions').upsert({
      user_id: user.id,
      endpoint: serialized.endpoint,
      p256dh: serialized.keys.p256dh,
      auth: serialized.keys.auth,
      user_agent: navigator.userAgent,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      notifications_enabled: true,
      updated_at: new Date().toISOString(),
    }, {
      onConflict: 'user_id,endpoint',
    });

    if (error) throw error;
    setDeviceRegistered(true);
  };

  useEffect(() => {
    if (!serviceWorkerReady || permission !== 'granted') return;
    registerDevice().catch(() => {
      setDeviceRegistered(false);
    });
  }, [serviceWorkerReady, permission]);

  const sendServerTest = async () => {
    const supabase = createClient();
    const { data } = await supabase.auth.getSession();
    const accessToken = data.session?.access_token;

    if (!accessToken) throw new Error('Your session has expired');

    const response = await fetch('/api/push/test', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || 'The test notification could not be sent');
    }
  };

  const handleEnable = async () => {
    setMessage('');

    if (isIOS && !isStandalone) {
      setMessage('Add the checklist to your Home Screen first, then open it from its new icon.');
      return;
    }

    setIsWorking(true);
    try {
      await navigator.serviceWorker.ready;
      const result = await Notification.requestPermission();
      setPermission(result);

      if (result === 'granted') {
        await registerDevice();
        await sendServerTest();
        setMessage('This device is registered and a test notification was sent.');
      } else if (result === 'denied') {
        setMessage('Notifications were blocked. You can change this in your device settings.');
      }
    } catch {
      setMessage('Notifications could not be enabled. Please refresh and try again.');
    } finally {
      setIsWorking(false);
    }
  };

  const handleTest = async () => {
    setIsWorking(true);
    setMessage('');
    try {
      await registerDevice();
      await sendServerTest();
      setMessage('Server test sent to your registered devices.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The test notification could not be sent.');
    } finally {
      setIsWorking(false);
    }
  };

  const needsHomeScreenInstall = isIOS && !isStandalone;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="glass-panel max-w-md border-slate-700/70 bg-[#101827] text-white">
        <DialogHeader>
          <div className="mb-2 flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-300">
            <BellRing className="h-5 w-5" />
          </div>
          <DialogTitle>Checklist notifications</DialogTitle>
          <DialogDescription className="text-slate-400">
            Get due-time reminders, a 10 AM check-in, and evening reminders when daily tasks remain unfinished.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          {needsHomeScreenInstall && (
            <div className="rounded-xl border border-indigo-400/20 bg-indigo-500/10 p-4">
              <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-indigo-200">
                <Smartphone className="h-4 w-4" />
                Install on your iPhone first
              </div>
              <ol className="space-y-1.5 pl-5 text-xs leading-5 text-slate-300 list-decimal">
                <li>Open this website in Safari.</li>
                <li>Tap Share, then Add to Home Screen.</li>
                <li>Open Checklist from the new Home Screen icon.</li>
                <li>Return here and tap Enable notifications.</li>
              </ol>
            </div>
          )}

          {!isSupported && (
            <div className="rounded-xl border border-amber-400/20 bg-amber-500/10 p-3 text-sm text-amber-100">
              This browser does not support web push notifications.
            </div>
          )}

          {permission === 'granted' && (
            <div className="flex items-center gap-3 rounded-xl border border-emerald-400/20 bg-emerald-500/10 p-3">
              <CheckCircle2 className="h-5 w-5 flex-shrink-0 text-emerald-400" />
              <div>
                <div className="text-sm font-semibold text-emerald-100">
                  {deviceRegistered ? 'Registered for Web Push' : 'Permission enabled'}
                </div>
                <div className="text-xs text-emerald-200/60">
                  {deviceRegistered
                    ? 'This device can receive notifications while the app is closed.'
                    : 'Tap Send test to finish registering this device.'}
                </div>
              </div>
            </div>
          )}

          {permission === 'denied' && (
            <div className="rounded-xl border border-amber-400/20 bg-amber-500/10 p-3 text-sm text-amber-100">
              Notifications are blocked. Open this app in iPhone Settings, then Notifications, to allow them.
            </div>
          )}

          {message && (
            <div className="rounded-lg border border-slate-700/70 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
              {message}
            </div>
          )}
        </div>

        <DialogFooter className="sm:justify-between">
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            className="text-slate-400 hover:bg-white/[0.05] hover:text-white"
          >
            Close
          </Button>

          {permission === 'granted' ? (
            <Button onClick={handleTest} disabled={isWorking || !serviceWorkerReady} className="btn-gradient">
              {isWorking ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Bell className="mr-2 h-4 w-4" />}
              Send test
            </Button>
          ) : (
            <Button
              onClick={handleEnable}
              disabled={isWorking || !isSupported || !serviceWorkerReady || permission === 'denied'}
              className="btn-gradient"
            >
              {isWorking ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ExternalLink className="mr-2 h-4 w-4" />}
              Enable notifications
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function urlBase64ToUint8Array(value: string) {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  return Uint8Array.from(Array.from(rawData).map((character) => character.charCodeAt(0)));
}
