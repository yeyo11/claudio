import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router-dom';
import { useHubOnlyHidden } from '../../../lib/server-scope';
import { AppearanceTab } from '../AppearanceTab';
import { CliCard } from '../CliCard';
import { InstallTab } from '../InstallTab';
import { NotificationsTab } from '../NotificationsTab';
import { PrefRows } from '../PrefRow';
import { PrivacySection } from '../PrivacySection';
import { sectionLabel, settingsHref } from '../settingsGroups';
import { TelemetryDetail } from '../TelemetryDetail';
import { UpdatesCard } from '../UpdatesCard';
import { SettingsSection, type GroupScreenProps } from './Section';

/**
 * Settings → General (docs/plans/settings-ia.md §6.1): how this browser looks and tells, which
 * Claudio and which Claude Code run, and the app on this device. Every choice here saves at once.
 */
export function General({ detail }: GroupScreenProps<'general'>) {
  const { t } = useTranslation(['config']);
  // Inside another device's Settings, what it sends is its own to decide, and it refuses to say
  const hidePrivacy = useHubOnlyHidden('/settings/general#privacy');
  if (detail === 'telemetry') return hidePrivacy ? <Navigate to={settingsHref('general')} replace /> : <TelemetryDetail />;
  return (
    <div className="settings-group">
      <SettingsSection id="appearance" title={t(sectionLabel('appearance'))}>
        <AppearanceTab />
      </SettingsSection>
      <SettingsSection id="notifications" title={t(sectionLabel('notifications'))}>
        <NotificationsTab />
      </SettingsSection>
      <SettingsSection id="updates" title={t(sectionLabel('updates'))}>
        <PrefRows>
          <UpdatesCard />
          <CliCard />
        </PrefRows>
      </SettingsSection>
      {!hidePrivacy && (
        <SettingsSection id="privacy" title={t(sectionLabel('privacy'))}>
          <PrivacySection />
        </SettingsSection>
      )}
      <SettingsSection id="install" title={t(sectionLabel('install'))}>
        <InstallTab />
      </SettingsSection>
    </div>
  );
}
