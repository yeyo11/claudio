import type { AccountConfig, AccountConfigItem } from '@claudio/shared';
import { Fragment } from 'react';
import { TriangleAlert, Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ICON_SM } from '@claudio/ui/components/icons';
import { Tag } from '@claudio/ui/components/ui';

/** One tone per state, the status set only: ok in sync, warn waiting for repair, bad in conflict */
const TONE: Record<AccountConfig['state'], 'ok' | 'warn' | 'bad'> = { ok: 'ok', repair: 'warn', conflict: 'bad' };

/** The items a person has to act on; everything else (linked, own, absent, not in the default) is not said */
export function configProblems(config: AccountConfig): AccountConfigItem[] {
  return config.items.filter((item) => item.state === 'conflict' || item.state === 'missing');
}

/**
 * The plugins of a shared account that do not match the default's: `auto`, what Claudio brings in
 * line by itself (missing first, then older), and `manual`, what only a person can. Nothing for an
 * independent account, which is meant to differ; an account that runs a plugin newer than the
 * default is never served here, so the common case is two empty lists.
 */
export function pluginDrift(config: AccountConfig): { auto: { id: string; reason: 'missing' | 'behind' }[]; manual: string[] } {
  if (config.mode !== 'shared' || !config.plugins) return { auto: [], manual: [] };
  const { missing, behind, manual } = config.plugins;
  return {
    auto: [...missing.map((id) => ({ id, reason: 'missing' as const })), ...behind.map((id) => ({ id, reason: 'behind' as const }))],
    manual,
  };
}

/**
 * The MCP servers whose sign-in a shared account does not have, one group per reason and only a
 * group with servers: nothing for an independent account, which is meant to differ, or when every
 * list is empty (the common case). `missing` is Claudio's own pending copy, so it comes last.
 */
export function signInGroups(config: AccountConfig): { reason: 'rotating' | 'ownOnly' | 'missing'; servers: string[] }[] {
  if (config.mode !== 'shared') return [];
  const { rotating, ownOnly, missing } = config.signIns;
  return [
    { reason: 'rotating' as const, servers: rotating },
    { reason: 'ownOnly' as const, servers: ownOnly },
    { reason: 'missing' as const, servers: missing },
  ].filter((group) => group.servers.length > 0);
}

/** What the account holds where the shared item should be, in words: a conflict is read, never diffed */
function holdsKey(item: AccountConfigItem) {
  switch (item.reason) {
    case 'real-file':
    case 'real-dir':
    case 'link-elsewhere':
    case 'aside-taken':
    case 'failed':
      return `config.holds.${item.reason}` as const;
    default:
      return 'config.holds.own' as const;
  }
}

/** What the shared side holds: the default account's file or folder, or the history every account uses */
const sharedKey = (item: AccountConfigItem) => (item.class === 'history' ? 'config.sharedHolds.history' : item.kind === 'dir' ? 'config.sharedHolds.dir' : 'config.sharedHolds.file') as `config.sharedHolds.${'history' | 'dir' | 'file'}`;

/**
 * An account's configuration on its card (docs/plans/account-configuration-and-project-rules.md
 * §6.5, the owner's T9 decisions): the mode and a state with its word and colour. Only problems are
 * listed: an item in conflict says what the account holds and what the shared one is, with "Use
 * shared"; items that wait for their link, or a switch left half-way, offer Repair once.
 */
export function AccountConfigLine({
  config,
  name,
  busy,
  onRepair,
  onUseShared,
}: {
  config: AccountConfig;
  /** The account's name, for the buttons' accessible names */
  name: string;
  busy: boolean;
  onRepair: () => void;
  onUseShared: (item: string) => void;
}) {
  const { t } = useTranslation('accountsConfig');
  const problems = configProblems(config);
  const conflicts = problems.filter((item) => item.state === 'conflict');
  const missing = problems.filter((item) => item.state === 'missing');
  // A half-way switch is finished by the same Repair as a missing link: applying the mode again
  const repairable = config.switching !== null || missing.length > 0;
  const plugins = pluginDrift(config);
  const signIns = signInGroups(config);

  return (
    <div className="account-config" data-config-state={config.state}>
      <div className="account-config-head">
        <span className="account-config-label">{t('config.label')}</span>
        <span className="account-config-mode">{t(`config.mode.${config.mode}`)}</span>
        <Tag tone={TONE[config.state]}>{t(`config.state.${config.state}`)}</Tag>
        {repairable && (
          <button type="button" className="btn btn-small account-config-repair" onClick={onRepair} disabled={busy} aria-label={t('config.repairFor', { name })}>
            <Wrench {...ICON_SM} />
            {t('config.repair')}
          </button>
        )}
      </div>
      {(config.switching !== null || problems.length > 0) && (
        <ul className="account-config-items">
          {config.switching !== null && <li className="account-config-item small">{t(`config.halfway.${config.switching.to}`)}</li>}
          {conflicts.map((item) => (
            <li key={item.name} className="account-config-item is-conflict">
              <span className="account-config-item-name mono">{item.name}</span>
              <span className="account-config-item-holds small">
                <span>{t(holdsKey(item))}</span>
                <span>{t(sharedKey(item))}</span>
              </span>
              <button
                type="button"
                className="btn btn-small account-config-use"
                onClick={() => onUseShared(item.name)}
                disabled={busy}
                aria-label={t('config.useSharedFor', { item: item.name, name })}
              >
                {t('config.useShared')}
              </button>
            </li>
          ))}
          {missing.length > 0 && (
            <li className="account-config-item small">
              {t('config.missing', { count: missing.length })} <span className="mono">{missing.map((item) => item.name).join(', ')}</span>
            </li>
          )}
        </ul>
      )}
      {/* Warn, never bad: what Claudio matches by itself is a pass that waits or failed, and what it cannot is said apart, with what the person does */}
      {(plugins.auto.length > 0 || plugins.manual.length > 0) && (
        <p className="account-config-plugins small">
          <TriangleAlert {...ICON_SM} className="account-config-plugins-icon" aria-hidden />
          <span>
            <span className="account-config-plugins-word">{t('config.plugins.lead')}</span>{' '}
            {plugins.auto.length > 0 && (
              <>
                {plugins.auto.map((plugin, i) => (
                  <Fragment key={plugin.id}>
                    {i > 0 && ', '}
                    <span className="mono">{plugin.id}</span> {t(`config.plugins.${plugin.reason}`)}
                  </Fragment>
                ))}
                {'. '}
                {t('config.plugins.after')}
              </>
            )}
            {plugins.auto.length > 0 && plugins.manual.length > 0 && ' '}
            {plugins.manual.length > 0 && (
              <>
                {t('config.plugins.manual', { count: plugins.manual.length })}{' '}
                {plugins.manual.map((id, i) => (
                  <Fragment key={id}>
                    {i > 0 && ', '}
                    <span className="mono">{id}</span>
                  </Fragment>
                ))}
                {'.'}
              </>
            )}
          </span>
        </p>
      )}
      {/* Warn with its icon and word: a server that needs a sign-in here answers 401 until someone signs in */}
      {signIns.length > 0 && (
        <p className="account-config-plugins small">
          <TriangleAlert {...ICON_SM} className="account-config-plugins-icon" aria-hidden />
          <span>
            <span className="account-config-plugins-word">{t('config.signIns.lead')}</span>{' '}
            {signIns.map((group, i) => (
              <Fragment key={group.reason}>
                {i > 0 && ' '}
                <span className="mono">{group.servers.join(', ')}</span> {t(`config.signIns.${group.reason}`, { count: group.servers.length })}
              </Fragment>
            ))}
          </span>
        </p>
      )}
    </div>
  );
}
