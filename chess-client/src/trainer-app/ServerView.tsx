// Linking the phone trainer to one's LPDO server (#327): its address on the
// tailnet (Tailscale Serve's https://….ts.net) and the server's access token,
// tried before they are kept. Unlinked, the trainer works as before, from
// chapters sent by QR code or file.

import { useState } from "react";
import { normalizeUrl, testLink, type Link } from "./sync";

export default function ServerView({ link, onSave, onClose }: {
  link: Link | null;
  /** The link kept (null: unlinked). */
  onSave: (l: Link | null) => void;
  onClose: () => void;
}) {
  const [url, setUrl] = useState(link?.url ?? "");
  const [token, setToken] = useState(link?.token ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = "w-full h-11 px-3 rounded-md bg-surface-container border border-outline/40 text-body-md text-on-surface";

  async function save() {
    const l = { url: normalizeUrl(url), token: token.trim() };
    setBusy(true);
    setError(null);
    try {
      await testLink(l);
      onSave(l);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-[100dvh] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] bg-surface text-on-surface flex flex-col">
      <header className="px-4 py-3 flex items-center gap-3 border-b border-outline/40">
        <h1 className="text-title-md flex-1">Your LPDO server</h1>
        <button onClick={onClose} className="h-9 px-4 rounded-full text-label-lg text-primary">Cancel</button>
      </header>
      <main className="flex-1 px-4 py-4 flex flex-col gap-4 text-body-md">
        <p className="text-on-surface-variant">
          Linked to your server, the trainer brings your active books' chapters from it, and keeps one schedule with
          the computer: your answers here go to it, theirs come here. Drilling still works without a connection; the
          next sync catches up.
        </p>
        <label className="flex flex-col gap-1">
          <span className="text-label-md text-on-surface-variant">Address — the server's on your tailnet</span>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="server.your-tailnet.ts.net"
            autoCapitalize="off" autoCorrect="off" spellCheck={false} inputMode="url" className={field} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-label-md text-on-surface-variant">Access token</span>
          <input value={token} onChange={(e) => setToken(e.target.value)} type="password" autoCapitalize="off" autoCorrect="off"
            spellCheck={false} className={field} />
          <span className="text-label-sm text-on-surface-variant">
            On the server machine: <code>sudo cat /var/lib/lpdo/.chess-db/access-token</code> — copy it to this phone
            (AirDrop, a note) and paste it here.
          </span>
        </label>
        {error && <p className="text-error">{error}</p>}
        <div className="flex gap-2 flex-wrap">
          <button onClick={() => void save()} disabled={busy || !url.trim() || !token.trim()}
            className="h-10 px-5 rounded-full bg-primary text-on-primary text-label-lg disabled:opacity-50">
            {busy ? "Trying…" : "Try and keep"}
          </button>
          {link && (
            <button onClick={() => onSave(null)} className="h-10 px-5 rounded-full text-label-lg text-error">Unlink</button>
          )}
        </div>
        <p className="text-label-sm text-on-surface-variant">
          The phone reaches the server through Tailscale: keep it on while the trainer syncs.
        </p>
      </main>
    </div>
  );
}
