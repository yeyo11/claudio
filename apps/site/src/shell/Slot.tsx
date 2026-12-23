import { dictionary, type Locale } from '@/i18n/index.ts';

/**
 * Where a page's own content goes until the task that owns the page writes it. `owner` names that
 * task (api, changelog, install, guides, features) so a search for `data-slot` finds every page
 * still waiting; nothing in a finished site renders this.
 */
export function Slot({ locale, owner }: { locale: Locale; owner: string }) {
  return (
    <div className="slot" data-slot={owner}>
      <p>{dictionary(locale).shell.slot}</p>
    </div>
  );
}
