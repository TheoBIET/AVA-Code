import { Button } from '@ava/ui';
import { Compass, ServerCrash } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { api, type ServerState, setSession } from './api';
import { startLive, stopLive } from './live';
import { Activity } from './pages/Activity';
import { Costs } from './pages/Costs';
import { Overview } from './pages/Overview';
import { People } from './pages/People';
import { Project } from './pages/Project';
import { Projects } from './pages/Projects';
import { Settings } from './pages/Settings';
import { Setup, SignIn } from './pages/SignIn';
import { Empty, Plate } from './parts/kit';
import { Logo } from './parts/Logo';
import { notify, Toaster } from './parts/overlay';
import { Shell } from './parts/Shell';
import { Link, paths, type Route, useRoute } from './router';
import { type Session, SessionContext } from './session';

const TITLES: Record<Route['page'], string> = {
  overview: 'Overview',
  projects: 'Projects',
  project: 'Project',
  people: 'People',
  costs: 'Costs',
  activity: 'Activity',
  settings: 'Settings',
  missing: 'Not found',
};

/** Where the console stands (setup, sign-in, or signed in), then the page the address names. */
export function App() {
  const [state, setState] = useState<ServerState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const route = useRoute();

  const load = useCallback(() => {
    setFailed(null);
    api.state().then(setState, (e: unknown) => setFailed(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(load, [load]);

  const signedIn = state?.mode === 'admin' || state?.mode === 'dev';

  useEffect(() => {
    if (!state || !signedIn) return undefined;
    // A gone session (expired, signed out elsewhere) brings the sign-in back.
    setSession(state.csrf ?? '', load);
    startLive();
    return stopLive;
  }, [state, signedIn, load]);

  useEffect(() => {
    document.title = signedIn ? `${TITLES[route.page]} · AVA Sync` : 'AVA Sync';
  }, [route.page, signedIn]);

  const session = useMemo<Session | null>(() => {
    if (!state || !signedIn) return null;
    const login = state.login ?? 'dev';
    return {
      state,
      login,
      owner: state.owner ?? null,
      isOwner: state.owner === login,
      dev: state.mode === 'dev',
      signOut: () => {
        api
          .logout()
          .then(load, (e: unknown) =>
            notify('error', 'Could not sign out', e instanceof Error ? e.message : String(e)),
          );
      },
    };
  }, [state, signedIn, load]);

  if (failed) {
    return (
      <div className="grid min-h-full place-items-center p-6">
        <div className="console-light" aria-hidden="true" />
        <div className="flex flex-col items-center gap-5">
          <Logo className="size-10" />
          <Plate className="w-[380px]">
            <Empty
              icon={ServerCrash}
              title="The server did not answer"
              action={<Button onClick={load}>Try again</Button>}
            >
              {failed}
            </Empty>
          </Plate>
        </div>
      </div>
    );
  }
  if (!state) return <div className="console-light" aria-hidden="true" />;
  if (state.mode === 'setup') return <Setup state={state} onSignedIn={load} />;
  if (state.mode === 'signin' || !session) return <SignIn state={state} onSignedIn={load} />;

  return (
    <SessionContext.Provider value={session}>
      <Shell route={route}>
        <Page route={route} />
      </Shell>
      <Toaster />
    </SessionContext.Provider>
  );
}

function Page({ route }: { route: Route }) {
  switch (route.page) {
    case 'overview':
      return <Overview />;
    case 'projects':
      return <Projects />;
    case 'project':
      return <Project key={route.id} id={route.id} />;
    case 'people':
      return <People />;
    case 'costs':
      return <Costs />;
    case 'activity':
      return <Activity />;
    case 'settings':
      return <Settings />;
    case 'missing':
      return (
        <Plate>
          <Empty
            icon={Compass}
            title="No page here"
            action={
              <Link to={paths.overview} className="text-xs font-medium text-accent-text hover:underline">
                Back to the overview
              </Link>
            }
          >
            The address does not lead to a page of the console.
          </Empty>
        </Plate>
      );
  }
}
