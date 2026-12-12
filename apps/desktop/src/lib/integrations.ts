/**
 * The services AVA can connect: what each needs (its keys, where to create them). The catalog itself is the backend's
 * (`integrations/catalog.json`), which also builds every server entry AVA writes; the keys go to ~/.ava/config.json.
 */
import { useEffect, useState } from 'react';

import { api, logFailure } from './api';

export type IntegrationCategory = 'hosting' | 'data' | 'monitoring' | 'work' | 'payments' | 'web' | 'testing' | 'ai';

export const CATEGORIES: { id: IntegrationCategory; label: string }[] = [
  { id: 'hosting', label: 'Hosting and deploys' },
  { id: 'data', label: 'Databases' },
  { id: 'monitoring', label: 'Monitoring and analytics' },
  { id: 'work', label: 'Work and docs' },
  { id: 'payments', label: 'Payments and email' },
  { id: 'web', label: 'Search and the web' },
  { id: 'testing', label: 'Browsers and design' },
  { id: 'ai', label: 'AI' },
];

export type IntegrationKey = { name: string; label: string; placeholder?: string };

/** Its MCP server: remote (the header that carries the key, `format` with `{KEY}`), or a command and its keys. */
export type IntegrationServerSpec =
  | { url: string; header?: string; format?: string }
  | { command: string; args: string[]; env: string[] };

export type CatalogIntegration = {
  id: string;
  name: string;
  category: IntegrationCategory;
  description: string;
  /** Its logo in Simple Icons; else its site's icon. */
  icon?: string;
  domain: string;
  keys: IntegrationKey[];
  /** Where to create the key. */
  keyUrl?: string;
  /** What else AVA does with it, or what it needs. */
  note?: string;
  server?: IntegrationServerSpec;
  /** What identifies the same server already in a `.mcp.json`. */
  matches: string[];
};

let cached: CatalogIntegration[] | null = null;

/** The catalog, read once from the backend. */
export function useCatalog(): CatalogIntegration[] {
  const [catalog, setCatalog] = useState<CatalogIntegration[]>(cached ?? []);
  useEffect(() => {
    if (cached) return;
    let live = true;
    void api
      .integrationsCatalog()
      .then((c) => {
        cached = c;
        if (live) setCatalog(c);
      })
      .catch(logFailure('Couldn’t read the integrations catalog'));
    return () => {
      live = false;
    };
  }, []);
  return catalog;
}

/** Badges for where an integration comes from, in a project. */
export const SOURCE_LABEL = {
  inherited: 'Inherited',
  override: 'Overrides global',
  project: 'Project',
} as const;

/** Opens the open project's Integrations page in Settings (from its MCP tab). */
export const OPEN_PROJECT_INTEGRATIONS = 'ava-open-project-integrations';
