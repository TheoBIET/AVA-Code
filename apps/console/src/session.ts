import { createContext, useContext } from 'react';

import type { ServerState } from './api';

/** Who uses the console: the signed-in admin (or `dev` on a development server), and the server's owner. */
export type Session = {
  state: ServerState;
  login: string;
  owner: string | null;
  isOwner: boolean;
  dev: boolean;
  signOut: () => void;
};

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession outside the console');
  return session;
}
