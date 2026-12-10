import { useSettingValue } from '@/lib/appearance';
import { DEFAULT_HOME_PAGE, SEARCH_ENGINES, browserHomePage, searchEngineId } from '@/lib/browserNav';

import { Card, FieldSelect, Row, Section, Toggle, save } from './SettingsParts';
import { Input } from './ui';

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
      <Section title="New tabs" detail="The built-in browser opens next to your code and terminals.">
        <Card>
          <Row label="Home page" detail={`Where a new tab opens. Leave empty for ${DEFAULT_HOME_PAGE}.`}>
            <Input
              key={browserHomePage(home)}
              aria-label="Home page"
              defaultValue={typeof home === 'string' ? home : DEFAULT_HOME_PAGE}
              placeholder={DEFAULT_HOME_PAGE}
              spellCheck={false}
              onBlur={(e) => {
                const next = e.target.value.trim();
                save('browser.homePage', !next || next === DEFAULT_HOME_PAGE ? null : next);
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              className="w-72 font-mono text-xs"
            />
          </Row>
          <Row label="Search engine" detail="Used when you type words instead of an address.">
            <FieldSelect
              aria-label="Search engine"
              value={engine}
              onChange={(e) => save('browser.searchEngine', e.target.value === 'duckduckgo' ? null : e.target.value)}
            >
              {SEARCH_ENGINES.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </FieldSelect>
          </Row>
        </Card>
      </Section>

      <Section title="Links">
        <Card>
          <Row
            label="Open terminal links in AVA"
            detail="Links you click in a terminal open in a browser tab here. Off, they open in your default browser."
          >
            <Toggle
              label="Open terminal links in AVA"
              on={linksInBrowser}
              onChange={(on) => save('browser.openTerminalLinks', on ? null : 'system')}
            />
          </Row>
        </Card>
      </Section>
    </>
  );
}
