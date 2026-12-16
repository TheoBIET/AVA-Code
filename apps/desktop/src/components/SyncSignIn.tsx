import { useEffect, useRef, useState } from 'react';

import { type SyncDevice, type SyncProviders, api, errorMessage } from '@/lib/api';
import { openExternal } from '@/lib/externalLinks';
import { useAccounts } from '@/lib/useAccounts';

import { GitHubMark } from './GitHubMark';
import { GitLabMark } from './GitLabMark';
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
 * Signing in to a sync server: GitHub's device code, entered on github.com, through AVA Code's GitHub app; or GitLab's,
 * on the instance the server has an application on (it says so). The server answers a session of its own; it never
 * sees the person's own token. Polls until GitHub (or GitLab) says how it went.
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
  const [providers, setProviders] = useState<SyncProviders | null>(null);
  const { primary } = useAccounts();
  // The latest callback, so a parent's render does not restart the poll.
  const signedIn = useRef(onSignedIn);
  useEffect(() => {
    signedIn.current = onSignedIn;
  }, [onSignedIn]);

  // Whether the server takes GitLab accounts too.
  useEffect(() => {
    let alive = true;
    void api.syncSignInProviders(server).then(
      (found) => alive && setProviders(found),
      () => alive && setProviders(null),
    );
    return () => {
      alive = false;
    };
  }, [server]);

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

  async function start(provider: 'github' | 'gitlab' = 'github') {
    setBusy(true);
    setError(null);
    try {
      const started = await api.syncSignIn(server, provider);
      await navigator.clipboard.writeText(started.userCode).catch(() => {});
      openExternal(started.verificationUri);
      setDevice(started);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (device) {
    const site = device.provider === 'gitlab' ? 'GitLab' : 'GitHub';
    return (
      <div
        className={`flex items-center gap-3 ${compact ? '' : 'rounded-md border border-border bg-window px-3 py-2'}`}
      >
        <span className="font-mono text-[15px] font-semibold tracking-widest select-all">{device.userCode}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted">
          {compact ? `Waiting for ${site}…` : `Copied. Enter it on ${site}; AVA carries on once you approve.`}
        </span>
        <Button variant="ghost" onClick={() => openExternal(device.verificationUri)}>
          Open {site}
        </Button>
        <Button variant="ghost" onClick={() => setDevice(null)}>
          Cancel
        </Button>
      </div>
    );
  }
  const gitlab = providers?.gitlab ?? null;
  // A server with a GitLab application only: its one button signs in with GitLab.
  const gitlabOnly = Boolean(gitlab) && providers?.github === false;
  // Both: the primary account's site first.
  const first = gitlabOnly || (gitlab && primary?.forge === 'gitlab') ? 'gitlab' : 'github';
  const both = Boolean(gitlab) && !gitlabOnly;
  const siteOf = (provider: 'github' | 'gitlab') => (provider === 'gitlab' ? (gitlab ?? 'GitLab') : 'GitHub');
  return (
    <div className="flex min-w-0 items-center gap-2">
      {error && <span className="min-w-0 truncate text-xs text-danger">{error}</span>}
      <Button
        variant={compact ? 'secondary' : 'primary'}
        disabled={busy}
        onClick={() => void start(first)}
        title={gitlab ? `With your account on ${siteOf(first)}` : undefined}
      >
        {gitlab && (first === 'gitlab' ? <GitLabMark className="size-3.5" /> : <GitHubMark className="size-3.5" />)}
        {busy ? 'Starting…' : `Sign in to ${serverHost(server)}`}
      </Button>
      {both && (
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => void start(first === 'gitlab' ? 'github' : 'gitlab')}
          title={`With your account on ${siteOf(first === 'gitlab' ? 'github' : 'gitlab')}`}
        >
          {first === 'gitlab' ? (
            <>
              <GitHubMark className="size-3.5" /> With GitHub
            </>
          ) : (
            <>
              <GitLabMark className="size-3.5" /> With GitLab
            </>
          )}
        </Button>
      )}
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
          ? `Signed in as ${login}. The server has a session of its own, never your own token.`
          : 'Sign in with GitHub (or GitLab, when the server takes it) to use this server. It gets a session of its own, never your own token.'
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
