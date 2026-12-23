import type { HarnessLibrariesDocument, HarnessLibrary } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ApiRequestError } from '../../api';
import { NumberInput } from '@claudio/ui/components/controls';
import { useConfirm } from '@claudio/ui/components/Dialog';
import { ICON_SM } from '@claudio/ui/components/icons';
import { useToast } from '@claudio/ui/components/Toast';
import { ErrorBox, Skeleton, Tag } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { harnessLibraryApi, harnessLibraryKeys, useHarnessLibraries } from '../../lib/api/harness-library';
import { useDirty } from '../../lib/dirty';
import { ReservedLabel } from '../config/PrefRow';
import { SettingsSection } from '../config/groups/Section';
import { DEFAULT_WAIT_DAYS, HARNESSES_PATH, libraryLabel, libraryUrlProblem, MAX_WAIT_DAYS } from './model';

type Entry = { url: string; waitDays: number };

const entryOf = (library: HarnessLibrary, waits: Readonly<Record<string, number>>): Entry => ({ url: library.url, waitDays: waits[library.url] ?? library.waitDays });

/** What a refusal of the libraries write says to the person: the library that could not be read, or what the server found wrong */
function useProblemWords() {
  const { t } = useTranslation('harnessLibrary');
  return (error: unknown): string => {
    if (error instanceof ApiRequestError && error.code === 'library-unreachable') return t('libraries.unreachable', { reason: error.detail ?? error.message });
    if (error instanceof ApiRequestError && error.code === 'invalid') return t('libraries.invalid', { reason: error.detail ?? error.message });
    return error instanceof Error ? error.message : t('libraries.saveFailed');
  };
}

/**
 * Settings → Extensions → Harnesses (docs/plans/harnesses.md §10.3): the libraries Claudio reads, the
 * days a new version waits in each before it is offered, and a way to add a library of a team's own
 * by its git address. The public library stays: it is where the harnesses of `public/…` come from.
 */
export function HarnessesSetting() {
  const { t } = useTranslation(['harnessLibrary', 'common']);
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const words = useProblemWords();
  const { data, isError, error } = useHarnessLibraries();
  // Waits changed and not saved yet, by library
  const [waits, setWaits] = useState<Record<string, number>>({});
  const [url, setUrl] = useState('');
  const [touched, setTouched] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const changed = Object.keys(waits).length > 0;
  useDirty('harness-libraries', changed);

  const libraries = data?.libraries ?? [];

  const save = useMutation({
    mutationFn: (entries: Entry[]) => harnessLibraryApi.putLibraries(entries),
    onSuccess: (saved: HarnessLibrariesDocument) => {
      queryClient.setQueryData(harnessLibraryKeys.libraries, saved);
      // What the page lists comes from the libraries: a new one, or a changed wait, changes it
      void queryClient.invalidateQueries({ queryKey: harnessLibraryKeys.catalog });
      void queryClient.invalidateQueries({ queryKey: ['harness-library', 'detail'] });
    },
  });

  const saveWaits = () =>
    save.mutate(
      libraries.map((library) => entryOf(library, waits)),
      {
        onSuccess: () => {
          setWaits({});
          toast.success(t('libraries.saved'));
        },
        onError: (err) => toast.error(t('libraries.saveFailed'), err),
      },
    );

  const remove = (library: HarnessLibrary) =>
    void confirm({
      title: t('libraries.removeTitle', { name: library.name || libraryLabel(library.url) }),
      body: t('libraries.removeBody'),
      confirmLabel: t('common:actions.remove'),
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      save.mutate(
        libraries.filter((entry) => entry.url !== library.url).map((entry) => entryOf(entry, waits)),
        { onError: (err) => toast.error(t('libraries.saveFailed'), err) },
      );
    });

  const clientProblem = touched ? libraryUrlProblem(url, libraries) : null;
  const add = () => {
    setTouched(true);
    setProblem(null);
    if (libraryUrlProblem(url, libraries) !== null) return;
    save.mutate([...libraries.map((library) => entryOf(library, waits)), { url: url.trim(), waitDays: DEFAULT_WAIT_DAYS }], {
      onSuccess: () => {
        setUrl('');
        setTouched(false);
        toast.success(t('libraries.added'));
      },
      onError: (err) => setProblem(words(err)),
    });
  };

  return (
    <div className="settings-group harness-libs-setting">
      <SettingsSection
        id="harness-libraries"
        title={t('libraries.title')}
        aside={
          <Link className="small harness-browse-link" to={HARNESSES_PATH}>
            {t('libraries.browse')}
          </Link>
        }
      >
        {isError ? (
          <ErrorBox error={error} title={t('libraries.loadFailed')} />
        ) : !data ? (
          <Skeleton rows={2} height={56} />
        ) : (
          <>
            <ul className="harness-libs">
              {libraries.map((library) => {
                const wait = waits[library.url] ?? library.waitDays;
                return (
                  <li key={library.url} className="harness-lib">
                    <div className="harness-lib-text">
                      <span className="harness-lib-name">
                        <strong className="break">{library.name || library.namespace}</strong>
                        {library.public && <Tag>{t('libraries.public')}</Tag>}
                      </span>
                      <span className="mono small muted break">{library.url}</span>
                      {/* The public library's namespace is the Public tag above */}
                      {!library.public && (
                        <span className="small muted">
                          {t('libraries.namespace')} <span className="mono">{library.namespace}</span>
                        </span>
                      )}
                    </div>
                    <div className="harness-lib-wait">
                      <span className="small muted" id={`wait-${library.namespace}`}>
                        {wait === 0 ? t('libraries.waitNone') : t('libraries.wait', { count: wait, n: formatNumber(wait) })}
                      </span>
                      <NumberInput
                        compact
                        min={0}
                        max={MAX_WAIT_DAYS}
                        value={wait}
                        aria-label={t('libraries.waitLabel', { name: library.name || library.namespace })}
                        onChange={(next) => {
                          const days = next ?? 0;
                          setWaits((current) => {
                            const rest = { ...current };
                            delete rest[library.url];
                            return days === library.waitDays ? rest : { ...rest, [library.url]: days };
                          });
                        }}
                      />
                    </div>
                    {!library.public && (
                      <button type="button" className="icon-btn" aria-label={t('libraries.remove', { name: library.name || library.namespace })} disabled={save.isPending} onClick={() => remove(library)}>
                        <Trash2 {...ICON_SM} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {/* Always there, so changing a wait moves nothing under it */}
            <div className="harness-lib-actions">
              <button type="button" className="btn btn-primary" disabled={!changed || save.isPending} onClick={saveWaits}>
                {t('libraries.save')}
              </button>
              <button type="button" className="btn" disabled={!changed || save.isPending} onClick={() => setWaits({})}>
                {t('libraries.discard')}
              </button>
            </div>
            <p className="small muted harness-wait-why">{t('libraries.waitWhy')}</p>
          </>
        )}
      </SettingsSection>

      <SettingsSection id="harness-add" title={t('libraries.addTitle')}>
        <form
          className="harness-add"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <label className="field">
            <span className="field-label">{t('libraries.url')}</span>
            <input
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              className="mono"
              value={url}
              placeholder="https://github.com/acme/harnesses"
              aria-invalid={clientProblem !== null || problem !== null}
              aria-describedby="harness-add-hint"
              onChange={(event) => {
                setUrl(event.target.value);
                setProblem(null);
              }}
            />
            {/* Reserved: a refusal appears here without moving the button */}
            <span id="harness-add-hint" className={`field-hint harness-add-hint ${clientProblem || problem ? 'field-error' : ''}`.trim()} role={clientProblem || problem ? 'alert' : undefined}>
              {clientProblem ? t(`libraries.problem.${clientProblem}`) : (problem ?? t('libraries.urlHint'))}
            </span>
          </label>
          <button type="submit" className="btn" disabled={save.isPending || url.trim() === ''}>
            <Plus {...ICON_SM} />
            <ReservedLabel states={[t('libraries.add'), t('libraries.adding')]} shown={save.isPending && !changed ? 1 : 0} />
          </button>
        </form>
      </SettingsSection>
    </div>
  );
}
