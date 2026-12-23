import type { HarnessCatalog, HarnessLibrary, HarnessSummary } from '@claudio/shared';
import { ChevronDown, Search, ShieldCheck, SlidersHorizontal, TriangleAlert, Users, X } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { Menu, type MenuEntry } from '@claudio/ui/components/controls';
import { FullText } from '@claudio/ui/components/FullText';
import { ICON_SM } from '@claudio/ui/components/icons';
import { Empty, ErrorBox, Skeleton } from '@claudio/ui/components/ui';
import { formatList, formatNumber } from '@claudio/ui/lib/format';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { PageHeader } from '../../components/PageHeader';
import { useOwnPhoneHeader } from '../../components/shell/PhoneHeader';
import { useHarnessCatalog, useHarnessLibraries } from '../../lib/api/harness-library';
import { settingsHref } from '../config/settingsGroups';
import { filterHarnesses, harnessPath, isFiltered, isPublic, libraryLabel, NO_FILTER, offeredVersion, stacksOf, unreadableLibraries, type LibraryFilter } from './model';

/** One facet of the page: a pill that says what it filters and what is chosen, and opens its options */
function FilterChip({ label, value, valueLabel, options, onChange }: { label: string; value: string; valueLabel: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  const entries: MenuEntry[] = [
    { id: `${label}-options`, items: options.map((option) => ({ id: option.value, label: option.label })), radio: { value, onChange: (id) => onChange(id) } },
  ];
  return (
    <Menu
      label={label}
      entries={entries}
      align="start"
      trigger={
        <button type="button" className={`harness-chip ${value !== '' ? 'is-on' : ''}`.trim()}>
          <span>{label}</span>
          <span className="harness-chip-value">{valueLabel}</span>
          <ChevronDown {...ICON_SM} />
        </button>
      }
    />
  );
}

/** Reviewed (the public library, which takes a harness by pull request) or the team's own */
export function TrustMark({ isPublicLibrary }: { isPublicLibrary: boolean }) {
  const { t } = useTranslation('harnessLibrary');
  return isPublicLibrary ? (
    <span className="harness-trust is-reviewed">
      <ShieldCheck {...ICON_SM} />
      {t('trust.reviewed')}
    </span>
  ) : (
    <span className="harness-trust">
      <Users {...ICON_SM} />
      {t('trust.private')}
    </span>
  );
}

function HarnessCard({ harness, libraries }: { harness: HarnessSummary; libraries: readonly HarnessLibrary[] }) {
  const { t } = useTranslation('harnessLibrary');
  const offered = offeredVersion(harness);
  const everyVersionWaits = !offered && harness.versions.some((version) => version.state === 'waiting');
  return (
    <Link className="harness-card" to={harnessPath(harness.namespace, harness.name)}>
      <span className="harness-card-name">
        <span className="mono">{harness.name}</span>
        {offered && <span className="harness-ver">{offered.version}</span>}
      </span>
      <FullText as="p" className="harness-card-desc">
        {harness.summary}
      </FullText>
      <span className="harness-card-foot">
        <TrustMark isPublicLibrary={isPublic(harness.namespace, libraries)} />
        {harness.measured && <span>{t('card.measured')}</span>}
        {!offered && <span>{everyVersionWaits ? t('card.waiting') : t('card.none')}</span>}
        <FullText className="harness-card-stacks">{harness.stacks.join(' · ')}</FullText>
      </span>
    </Link>
  );
}

/** A library the page could not read: named, with the reason, so a missing card is never a mystery */
function Unreadable({ catalog }: { catalog: HarnessCatalog }) {
  const { t } = useTranslation('harnessLibrary');
  const broken = unreadableLibraries(catalog);
  if (broken.length === 0) return null;
  return (
    <ul className="harness-unreadable" aria-label={t('page.unreadable')}>
      {broken.map((library) => (
        <li key={library.url}>
          <div className="alert alert-warn" role="status">
            <TriangleAlert {...ICON_SM} className="alert-icon" />
            <span className="alert-body">
              <strong className="break">{libraryLabel(library.url)}</strong> {t('page.unreadableOne', { reason: library.error ?? '' })}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * The library (DesktopHarnesses, MobileHarnesses): every harness of every configured library as a
 * card, filtered by stack and library as the person types. The filters live in the address, so a
 * filtered list can be shared and the back button leaves it as it was.
 */
export function HarnessLibraryPage() {
  const { t } = useTranslation(['harnessLibrary', 'common']);
  const narrow = useMediaQuery(NARROW);
  const ownHead = useOwnPhoneHeader();
  const [params, setParams] = useSearchParams();
  const catalog = useHarnessCatalog();
  const configured = useHarnessLibraries();
  const filter: LibraryFilter = { q: params.get('q') ?? '', stack: params.get('stack') ?? '', library: params.get('library') ?? '' };
  const setFilter = (next: Partial<LibraryFilter>) =>
    setParams(
      (current) => {
        const merged = { ...filter, ...next };
        const out = new URLSearchParams(current);
        for (const [key, value] of Object.entries(merged)) {
          if (value === '') out.delete(key);
          else out.set(key, value);
        }
        return out;
      },
      { replace: true },
    );

  const harnesses = catalog.data?.harnesses ?? [];
  const libraries = configured.data?.libraries ?? [];
  const stacks = useMemo(() => stacksOf(harnesses), [harnesses]);
  const shown = useMemo(() => filterHarnesses(harnesses, filter), [harnesses, filter.q, filter.stack, filter.library]); // eslint-disable-line react-hooks/exhaustive-deps
  const fromLibraries = useMemo(() => [...new Set(harnesses.map((harness) => harness.libraryUrl))].map(libraryLabel), [harnesses]);

  const all = t('filters.all');
  const toolbar = (
    <div className="harness-toolbar">
      <label className="field harness-search">
        <Search {...ICON_SM} aria-hidden />
        <input type="search" value={filter.q} onChange={(event) => setFilter({ q: event.target.value })} placeholder={t('page.search')} aria-label={t('page.search')} />
      </label>
      <div className="harness-chips">
        <FilterChip
          label={t('filters.stack')}
          value={filter.stack}
          valueLabel={filter.stack === '' ? all : filter.stack}
          options={[{ value: '', label: all }, ...stacks.map((stack) => ({ value: stack, label: stack }))]}
          onChange={(stack) => setFilter({ stack })}
        />
        {libraries.length > 1 && (
          <FilterChip
            label={t('filters.library')}
            value={filter.library}
            valueLabel={filter.library === '' ? all : filter.library}
            options={[{ value: '', label: all }, ...libraries.map((library) => ({ value: library.namespace, label: library.public ? t('filters.public') : library.namespace }))]}
            onChange={(library) => setFilter({ library })}
          />
        )}
      </div>
    </div>
  );

  return (
    <div className="harness-page">
      <PageHeader
        title={t('page.title')}
        subtitle={t('page.subtitle')}
        phone={{ subtitle: catalog.data ? t('page.count', { count: shown.length, n: formatNumber(shown.length) }) : undefined }}
        // Search and facets are for a list: with no harness at all they would filter nothing
        {...(narrow || harnesses.length === 0 ? {} : { actions: toolbar })}
      />
      {narrow && harnesses.length > 0 && toolbar}

      {catalog.isError ? (
        <ErrorBox error={catalog.error} title={t('page.loadFailed')} />
      ) : !catalog.data ? (
        <Skeleton rows={6} height={64} />
      ) : (
        <>
          <div className="harness-meta">
            {/* On a phone the header already counts them */}
            {!ownHead && <span className="small">{t('page.count', { count: shown.length, n: formatNumber(shown.length) })}</span>}
            {fromLibraries.length > 0 && (
              <span className="small muted">
                {!ownHead && '· '}
                {t('page.from', { libraries: formatList(fromLibraries) })}
              </span>
            )}
            <span className="grow" />
            {harnesses.length > 0 && (
              <Link className="harness-settings-link small" to={settingsHref('extensions', { detail: 'harnesses' })}>
                <SlidersHorizontal {...ICON_SM} />
                {t('page.librariesLink')}
              </Link>
            )}
          </div>
          <Unreadable catalog={catalog.data} />
          {harnesses.length === 0 ? (
            <Empty illustration="projects" size={narrow ? 'sm' : undefined} title={t('page.empty')} action={<Link className="btn" to={settingsHref('extensions', { detail: 'harnesses' })}>{t('page.addLibrary')}</Link>}>
              {t('page.emptyText')}
            </Empty>
          ) : shown.length === 0 ? (
            <Empty
              illustration="no-results"
              size={narrow ? 'sm' : undefined}
              title={t('page.noneMatch')}
              action={
                isFiltered(filter) ? (
                  <button type="button" className="btn" onClick={() => setFilter(NO_FILTER)}>
                    <X {...ICON_SM} />
                    {t('page.reset')}
                  </button>
                ) : undefined
              }
            >
              {t('page.noneMatchText')}
            </Empty>
          ) : (
            <ul className="harness-grid" aria-label={t('page.title')}>
              {shown.map((harness) => (
                <li key={harness.id}>
                  <HarnessCard harness={harness} libraries={libraries} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
