import { Button, IconButton, Input, PLATE, Reveal, Skeleton } from '@ava/ui';
import { BarChart3, Plus, Server, ShieldCheck, Trash2 } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';

import { api, type Settings as SettingsData } from '../api';
import { formatDate, formatWhole } from '../format';
import { useData } from '../live';
import { Ago, Avatar, Badge, ErrorNote, PageHeader, Switch } from '../parts/kit';
import { ConfirmDialog, notify } from '../parts/overlay';
import { useSession } from '../session';

/** The server's settings: whether it collects the agents' usage, who administers it, and what it runs. */
export function Settings() {
  const { data, error, reload } = useData('settings', api.settings);
  const session = useSession();

  return (
    <>
      <PageHeader title="Settings" subtitle="How this server collects usage, and who runs it." />
      {error && !data && <ErrorNote message={error} onRetry={reload} />}
      {!data && !error && (
        <div className="flex max-w-3xl flex-col gap-6" aria-busy="true" aria-label="Loading the settings">
          {[2, 3, 2].map((rows, i) => (
            <div key={i} className={`${PLATE} flex flex-col gap-4 p-4`}>
              {Array.from({ length: rows }, (_, j) => (
                <Skeleton key={j} className="h-3" style={{ width: `${60 - j * 15}%` }} />
              ))}
            </div>
          ))}
        </div>
      )}
      {data && (
        <div className="flex max-w-3xl flex-col gap-7">
          <Reveal>
            <Usage settings={data} onChange={reload} />
          </Reveal>
          <Reveal order={1}>
            <Admins settings={data} canEdit={session.isOwner && !session.dev} onChange={reload} />
          </Reveal>
          <Reveal order={2}>
            <Section icon={Server} title="Server">
              <Row label="Version">
                <span className="num font-mono text-xs text-muted">{session.state.version}</span>
              </Row>
              <Row label="Address">
                <span className="font-mono text-xs text-muted">{window.location.host}</span>
              </Row>
              <Row
                label="Mode"
                detail={
                  data.dev
                    ? 'Fixed tokens instead of GitHub, every account allowed, and this console open to all. For trying on one Mac.'
                    : 'Accounts are checked with GitHub; only the allowlist and the admins get in.'
                }
              >
                {data.dev ? <Badge tone="warning">Development</Badge> : <Badge tone="success">Private</Badge>}
              </Row>
            </Section>
          </Reveal>
        </div>
      )}
    </>
  );
}

function Section({ icon: Icon, title, children }: { icon: typeof Server; title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="ml-0.5 flex items-center gap-2 text-[13px] font-semibold">
        <Icon className="size-4 text-faint" aria-hidden="true" />
        {title}
      </h2>
      <div className={`${PLATE} px-4`}>{children}</div>
    </section>
  );
}

function Row({ label, detail, children }: { label: string; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-14 items-center gap-6 py-3 [&+&]:shadow-[0_-1px_0_var(--color-border)]">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{label}</span>
        {detail && <span className="max-w-[62ch] text-xs leading-[17px] text-muted">{detail}</span>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}

function Usage({ settings, onChange }: { settings: SettingsData; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function toggle(on: boolean) {
    setBusy(true);
    try {
      await api.setCollect(on);
      onChange();
      notify('success', on ? 'Usage collection is on' : 'Usage collection is off');
    } catch (e) {
      notify('error', 'Could not change the setting', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function wipe() {
    try {
      await api.deleteUsage();
      onChange();
      notify('success', 'Collected usage deleted');
    } catch (e) {
      notify('error', 'Could not delete the usage', e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <Section icon={BarChart3} title="Agents’ usage">
      <Row
        label="Collect agents’ usage"
        detail="AVA sends, for each shared project, its agents’ tokens, requests and estimated cost per day and model. Numbers only: never a prompt, a message or a file."
      >
        <Switch
          label="Collect agents’ usage"
          on={settings.collectsUsage}
          disabled={busy}
          onChange={(on) => void toggle(on)}
        />
      </Row>
      <Row
        label="Collected usage"
        detail={
          settings.usageRows > 0
            ? `${formatWhole(settings.usageRows)} daily figures kept. Turning collection off keeps them; deleting them clears every cost on the console.`
            : 'Nothing collected yet.'
        }
      >
        <Button variant="danger" disabled={settings.usageRows === 0} onClick={() => setDeleting(true)}>
          <Trash2 />
          Delete…
        </Button>
      </Row>
      {deleting && (
        <ConfirmDialog
          title="Delete the collected usage?"
          confirm="Delete usage"
          onConfirm={wipe}
          onClose={() => setDeleting(false)}
        >
          Every cost and token count on the console goes back to zero. AVA sends its last 35 days again at its next
          report while collection is on.
        </ConfirmDialog>
      )}
    </Section>
  );
}

function Admins({ settings, canEdit, onChange }: { settings: SettingsData; canEdit: boolean; onChange: () => void }) {
  const [login, setLogin] = useState('');
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  async function add(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setInvalid(null);
    try {
      await api.addAdmin(login.trim());
      notify('success', `${login.trim()} is an admin`);
      setLogin('');
      onChange();
    } catch (e) {
      setInvalid(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(who: string) {
    try {
      await api.removeAdmin(who);
      notify('success', `${who} is no longer an admin`);
      onChange();
    } catch (e) {
      notify('error', `Could not remove ${who}`, e instanceof Error ? e.message : String(e));
    }
  }

  const admins = [...settings.admins].sort(
    (a, b) => Number(b.owner) - Number(a.owner) || a.login.localeCompare(b.login),
  );

  return (
    <Section icon={ShieldCheck} title="Admins">
      <p className="-mx-4 px-4 pt-3 pb-1 text-xs leading-[17px] text-muted">
        Admins sign in to this console and use the server whatever the allowlist says.{' '}
        {canEdit ? 'As its owner, you choose them.' : 'Only the owner adds or removes them.'}
      </p>
      {admins.length === 0 && (
        <p className="py-4 text-xs text-faint">
          {settings.dev ? 'A development server has no admins: its console is open.' : 'No admin yet.'}
        </p>
      )}
      <ul className="flex flex-col">
        {admins.map((admin) => (
          <li
            key={admin.login}
            className="group flex min-h-12 items-center gap-3 py-2 [&+&]:shadow-[0_-1px_0_var(--color-border)]"
          >
            <Avatar login={admin.login} size={28} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-1.5 font-medium">
                {admin.login}
                {admin.owner && <Badge tone="accent">Owner</Badge>}
              </span>
              <span className="truncate text-xs text-faint">
                {admin.owner ? (
                  `Claimed the server ${formatDate(admin.at)}`
                ) : (
                  <>
                    Added by {admin.addedBy} · <Ago ms={admin.at} />
                  </>
                )}
              </span>
            </span>
            {canEdit && !admin.owner && (
              <IconButton
                label={`Remove ${admin.login}`}
                size="sm"
                variant="danger"
                className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                onClick={() => setRemoving(admin.login)}
              >
                <Trash2 />
              </IconButton>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <form
          onSubmit={(e) => void add(e)}
          className="-mx-4 flex flex-col gap-1.5 px-4 py-3 shadow-[0_-1px_0_var(--color-border)]"
        >
          <div className="flex gap-2">
            <Input
              value={login}
              onChange={(e) => {
                setLogin(e.target.value);
                setInvalid(null);
              }}
              placeholder="GitHub login"
              aria-label="GitHub login of the new admin"
              aria-invalid={invalid ? true : undefined}
              spellCheck={false}
              autoComplete="off"
              className="flex-1 font-mono text-xs"
            />
            <Button type="submit" disabled={busy || login.trim() === ''} className="h-8">
              <Plus />
              Add admin
            </Button>
          </div>
          {invalid && <p className="text-xs text-danger">{invalid}</p>}
        </form>
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing} from the admins?`}
          confirm="Remove"
          onConfirm={() => remove(removing)}
          onClose={() => setRemoving(null)}
        >
          They lose the console, and keep using the server only if the allowlist lets them in.
        </ConfirmDialog>
      )}
    </Section>
  );
}
