import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, keys } from '../../../api';
import { ErrorBox, Skeleton } from '@claudio/ui/components/ui';
import { SecretsCard } from '../../../components/setup/SecretsCard';
import { HostsSettings } from '../AppSettingsCards';
import { GuardsCard } from '../GuardsCard';
import { RemoteAccessTab } from '../RemoteAccessTab';
import { AccessCard, ReadOnlyCard, TokenCard } from '../security/AccessCards';
import { AgentReadsCard, AgentReadsLatest } from '../security/AgentReadsCard';
import { AuditCard, AuditLatest } from '../security/AuditCard';
import { ServersCard } from '../security/ServersCard';
import { TerminalCard } from '../security/TerminalCard';
import { useHubOnlyHidden } from '../../../lib/server-scope';
import { sectionLabel } from '../settingsGroups';
import { SettingsSection, type GroupScreenProps } from './Section';

/**
 * Settings → Access & safety (docs/plans/settings-ia.md §6.8): who may use this wrapper and what
 * they may do, and the logs of what was done. Everything here administers the guard itself, so a
 * mistake locks the person out of their own wrapper: the pieces that can do that ask first. The two
 * logs show their latest rows here; each detail owns its filters.
 */
export function Access({ detail }: GroupScreenProps<'access'>) {
  const { t } = useTranslation(['config']);
  const auth = useQuery({ queryKey: keys.securityAuth, queryFn: api.securityAuth });
  // Held here and not in the card, which is remounted from every saved copy: once the CORS warning has
  // shown, a save that ends it keeps its room, and one that brings it back fills it
  const [warned, setWarned] = useState(false);
  if (auth.data?.corsWildcardIgnored && !warned) setWarned(true);
  // The sign-in cards and the LAN and tunnel cards describe the hub's own door: not drawn in a remote's Settings (plan D7)
  const hideAccess = useHubOnlyHidden('/settings/access#access');
  const hideRemote = useHubOnlyHidden('/settings/access#remote');
  const hideServers = useHubOnlyHidden('/settings/access#servers');

  if (detail === 'audit') {
    return (
      <div className="settings-group settings-cards" data-setting="audit.log">
        <AuditCard />
      </div>
    );
  }
  if (detail === 'agent-reads') {
    return (
      <div className="settings-group settings-cards" data-setting="agent-reads.log">
        <AgentReadsCard />
      </div>
    );
  }

  return (
    <div className="settings-group settings-cards">
      {!hideAccess && (
      <SettingsSection id="access" title={t(sectionLabel('access'))}>
        <ErrorBox error={auth.error} />
        {auth.isLoading && <Skeleton rows={6} />}
        {auth.data && (
          <>
            {/* Remounted from the server's copy whenever it changes, so the draft never outlives it */}
            <AccessCard key={JSON.stringify(auth.data)} auth={auth.data} warned={warned} />
            <TokenCard auth={auth.data} />
            <ReadOnlyCard auth={auth.data} />
          </>
        )}
        <p className="small muted">{t('security.footnote')}</p>
      </SettingsSection>
      )}
      <SettingsSection id="hosts" title={t(sectionLabel('hosts'))}>
        <HostsSettings />
      </SettingsSection>
      {!hideRemote && (
      <SettingsSection id="remote" title={t(sectionLabel('remote'))}>
        {/* The tab marks its own blocks: `lan.*` on the local network card's rows, `remote.tunnel` on the tunnel's */}
        <RemoteAccessTab />
      </SettingsSection>
      )}
      {!hideServers && (
      <SettingsSection id="servers" title={t(sectionLabel('servers'))}>
        <ServersCard />
      </SettingsSection>
      )}
      <SettingsSection id="secrets" title={t(sectionLabel('secrets'))}>
        <div className="settings-block" data-setting="secrets.storage">
          <SecretsCard />
        </div>
      </SettingsSection>
      <SettingsSection id="guards" title={t(sectionLabel('guards'))}>
        <div className="settings-block" data-setting="guards.rules">
          <GuardsCard readOnly={auth.data?.readOnly ?? false} />
        </div>
      </SettingsSection>
      <SettingsSection id="terminal" title={t(sectionLabel('terminal'))}>
        <div className="settings-block" data-setting="terminal.enabled">
          <TerminalCard />
        </div>
      </SettingsSection>
      <SettingsSection id="audit" title={t(sectionLabel('audit'))}>
        <AuditLatest />
      </SettingsSection>
      <SettingsSection id="agent-reads" title={t(sectionLabel('agent-reads'))}>
        <AgentReadsLatest />
      </SettingsSection>
    </div>
  );
}
