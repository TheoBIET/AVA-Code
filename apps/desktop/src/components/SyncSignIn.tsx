import { useEffect, useRef, useState } from 'react';

import { type SyncDevice, api, errorMessage } from '@/lib/api';
import { openExternal } from '@/lib/externalLinks';

import { Row } from './SettingsParts';
import { Button } from './ui';

/** `https://sync.example.com/` → `sync.example.com`. */
export function serverHost(server: string): string {
  try {
    return new URL(server).host || server;
  } catch {
    return server;
  }
}

/** The sync server a share link points to: `https://sync.example.com/join/abc` → `https://sync.example.com`. */
export function serverOfLink(link: string): string | null {
  const [server = '', id = ''] = link.trim().split('/join/');
  return /^https?:\/\//.test(server) && id ? server.replace(/\/+$/, '') : null;
}

/**
 * Signing in to a sync server: GitHub's device code, entered on github.com, through AVA Code's GitHub app. The server
 * answers a session of its own; it never sees the GitHub token. Polls until GitHub says how it went.
 */
export function SyncSignIn({
  server,
  onSignedIn,
  compact = false,
}: {
  server: string;
  onSignedIn?: (login: string) => void;
  /** On one line, for a banner. */
  compact?: boolean;
}) {
  const [device, setDevice] = useState<SyncDevice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The latest callback, so a parent's render does not restart the poll.
  const signedIn = useRef(onSignedIn);
  useEffect(() => {
    signedIn.current = onSignedIn;
  }, [onSignedIn]);

  // Asks the server how the sign-in goes, every few seconds, until it is done or fails.
  useEffect(() => {
    if (!device) return;
    let alive = true;
    let timer = 0;
    const poll = () => {
      timer = window.setTimeout(() => {
        void api.syncSignInPoll(server, device.handle).then(
          (login) => {
            if (!alive) return;
            if (login === null) return poll();
            setDevice(null);
            signedIn.current?.(login);
          },
          (e: unknown) => {
            if (!alive) return;
            setDevice(null);
            setError(errorMessage(e));
          },
        );
      }, device.interval * 1000);
    };
    poll();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [device, server]);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const started = await api.syncSignIn(server);
      await navigator.clipboard.writeText(started.userCode).catch(() => {});
      openExternal(started.verificationUri);
      setDevice(started);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (device)
    return (
      <div
        className={`flex items-center gap-3 ${compact ? '' : 'rounded-md border border-border bg-window px-3 py-2'}`}
      >
        <span className="font-mono text-[15px] font-semibold tracking-widest select-all">{device.userCode}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted">
          {compact ? 'Waiting for GitHub…' : 'Copied. Enter it on GitHub; AVA carries on once you approve.'}
        </span>
        <Button variant="ghost" onClick={() => openExternal(device.verificationUri)}>
          Open GitHub
        </Button>
        <Button variant="ghost" onClick={() => setDevice(null)}>
          Cancel
        </Button>
      </div>
    );
  return (
    <div className="flex min-w-0 items-center gap-2">
      {error && <span className="min-w-0 truncate text-xs text-danger">{error}</span>}
      <Button variant={compact ? 'secondary' : 'primary'} disabled={busy} onClick={() => void start()}>
        {busy ? 'Starting…' : `Sign in to ${serverHost(server)}`}
      </Button>
    </div>
  );
}

/**
 * Whom AVA is signed in to the sync server as: `undefined` until known, `null` when signed out. Asked again when
 * `again` changes (the server ended the session).
 */
export function useSyncSession(
  server: string,
  again: unknown = null,
): [string | null | undefined, (login: string | null) => void] {
  const [login, setLogin] = useState<{ server: string; login: string | null } | null>(null);
  useEffect(() => {
    if (!server) return;
    let alive = true;
    void api.syncSession(server).then(
      (found) => alive && setLogin({ server, login: found }),
      () => alive && setLogin({ server, login: null }),
    );
    return () => {
      alive = false;
    };
  }, [server, again]);
  const known = server && login?.server === server ? login.login : undefined;
  return [known, (next) => setLogin({ server, login: next })];
}

/** Settings › Sharing: the account AVA uses on the sync server, and signing in or out of it. */
export function SyncAccountRow({
  server,
  login,
  onLogin,
}: {
  server: string;
  login: string | null | undefined;
  onLogin: (login: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  if (!server || login === undefined) return null;
  async function signOut() {
    setBusy(true);
    try {
      await api.syncSignOut(server);
      onLogin(null);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Row
      label="Account"
      detail={
        login
          ? `Signed in as ${login}. The server has a session of its own, never your GitHub token.`
          : 'Sign in with GitHub to use this server. It gets a session of its own, never your GitHub token.'
      }
    >
      {login ? (
        <Button variant="ghost" disabled={busy} onClick={() => void signOut()}>
          Sign out
        </Button>
      ) : (
        <SyncSignIn server={server} compact onSignedIn={onLogin} />
      )}
    </Row>
  );
}
