// The review reminder (#327, push.rs on the server): a notification when the
// books this phone shows have its threshold of moves to review (45) between
// them — learnt moves due, not new ones, each once, as Study all counts them. iOS lets a web app on the home screen be woken
// only by Web Push: the phone subscribes through its push service (Apple's,
// for an iPhone) with the server's key, and tells the server which books it
// shows — the colour and favourites filters — with the moves the drill asks
// in each. The server counts them every 15 minutes and sends the message,
// encrypted for this phone.

import { getMeta, putMeta } from "./db";
import { call, type Link } from "./sync";

interface PushMeta {
  endpoint: string;
  threshold: number;
  /** The books last told to the server (as JSON), not sent again unchanged. */
  watched?: string;
}

export interface WatchBook { name: string; color: string; cards: string[] }

export const pushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export const loadPush = () => getMeta<PushMeta>("push");

function keyBytes(b64url: string): Uint8Array {
  const s = atob(b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64url.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** Turned on: permission asked (from a tap — iOS asks only then), this
 *  phone subscribed with the server's key, and the server told. */
export async function enablePush(link: Link): Promise<PushMeta> {
  if (!pushSupported()) throw new Error("Notifications need the trainer added to the home screen (Share → Add to Home Screen), on iOS 16.4 or later.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notifications are not allowed for the trainer: allow them in Settings → Notifications.");
  const { key, threshold } = await call<{ key: string; threshold: number }>(link, "/push/key");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // Made with another server's key (a server set up again): made anew.
  const was = sub?.options.applicationServerKey;
  if (sub && was && btoa(String.fromCharCode(...new Uint8Array(was))) !== btoa(String.fromCharCode(...keyBytes(key)))) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) as BufferSource });
  const j = sub.toJSON();
  await call(link, "/push/subscription", { method: "PUT", body: { endpoint: j.endpoint, keys: j.keys, threshold } });
  const meta: PushMeta = { endpoint: sub.endpoint, threshold };
  await putMeta("push", meta);
  return meta;
}

export async function disablePush(link: Link | null): Promise<void> {
  const meta = await loadPush();
  await putMeta("push", null);
  const reg = await navigator.serviceWorker?.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  await sub?.unsubscribe().catch(() => false);
  if (link && meta) await call(link, "/push/subscription", { method: "DELETE", body: { endpoint: meta.endpoint } }).catch(() => {});
  await setBadge(0);
}

/** The books this phone shows, told to the server when they changed. */
export async function sendWatch(link: Link, books: WatchBook[]): Promise<void> {
  const meta = await loadPush();
  if (!meta) return;
  const json = JSON.stringify(books);
  if (meta.watched === json) return;
  try {
    await call(link, "/push/watch", { method: "PUT", body: { endpoint: meta.endpoint, books } });
  } catch (e) {
    // The server no longer has this phone (set up again): subscribed anew.
    if (!(e instanceof Error && / 404 /.test(e.message))) throw e;
    await enablePush(link);
    await call(link, "/push/watch", { method: "PUT", body: { endpoint: meta.endpoint, books } });
  }
  await putMeta("push", { ...(await loadPush() ?? meta), watched: json });
}

export async function testPush(link: Link): Promise<void> {
  const meta = await loadPush();
  if (!meta) throw new Error("The reminder is off.");
  await call(link, "/push/test", { method: "POST", body: { endpoint: meta.endpoint } });
}

/** The app's badge: the moves to review in the books over the threshold. */
export async function setBadge(n: number): Promise<void> {
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  try {
    if (n > 0) await nav.setAppBadge?.(n);
    else await nav.clearAppBadge?.();
  } catch { /* not allowed: no badge */ }
}
