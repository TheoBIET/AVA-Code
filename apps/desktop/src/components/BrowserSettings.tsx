import { api } from '@/lib/api';
import { loadSettings, useSettingValue } from '@/lib/appearance';
import { DEFAULT_HOME_PAGE, SEARCH_ENGINES, browserHomePage, searchEngineId } from '@/lib/browserNav';

import { Row, Toggle } from './AppearanceSettings';
import { Input, Select } from './ui';

const set = (key: string, value: unknown) => void api.setSetting(key, value).then(loadSettings);

/**
 * Settings › Browser: home page, search engine, and where terminal links open. The home page is used by the next new
 * tab; the search engine and link target apply at once.
 */
export function BrowserSettings() {
  const home = useSettingValue('browser.homePage');
  const engine = searchEngineId(useSettingValue('browser.searchEngine'));
  const linksInBrowser = useSettingValue('browser.openTerminalLinks') !== 'system';

  return (
    <>
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-[15px] font-semibold">Pages</h3>
          <p className="max-w-[65ch] text-muted">
            The address a new browser tab opens on, and the search used when the address bar holds words instead of a
            URL.
          </p>
        </div>
        <div className="rounded-lg border border-border px-4">
          <Row label="Home page" detail={`Used by the next new tab. Empty goes back to ${DEFAULT_HOME_PAGE}.`}>
            <Input
              key={browserHomePage(home)}
              aria-label="Home page"
              defaultValue={typeof home === 'string' ? home : DEFAULT_HOME_PAGE}
              placeholder={DEFAULT_HOME_PAGE}
              spellCheck={false}
              onBlur={(e) => {
                const next = e.target.value.trim();
                set('browser.homePage', !next || next === DEFAULT_HOME_PAGE ? null : next);
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              className="w-72 font-mono text-xs"
            />
          </Row>
          <Row label="Search engine" detail="Used when you type words in the address bar. Applied at once.">
            <Select
              aria-label="Search engine"
              value={engine}
              onChange={(e) => set('browser.searchEngine', e.target.value === 'duckduckgo' ? null : e.target.value)}
              className="h-8 border-border! bg-window px-2.5"
            >
              {SEARCH_ENGINES.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </Select>
          </Row>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-[15px] font-semibold">Links</h3>
          <p className="max-w-[65ch] text-muted">Where http(s) links printed in a terminal open when you click them.</p>
        </div>
        <div className="rounded-lg border border-border px-4">
          <Row label="Open terminal links in AVA" detail="Off, they open in your default browser. Applied at once.">
            <Toggle
              label="Open terminal links in AVA"
              on={linksInBrowser}
              onChange={(on) => set('browser.openTerminalLinks', on ? null : 'system')}
            />
          </Row>
        </div>
      </section>
    </>
  );
}
