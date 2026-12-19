import type { UpdateMeshSettingsRequest } from '@claudio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Collapsible } from '@claudio/ui/components/controls/Collapsible';
import { useToast } from '@claudio/ui/components/Toast';
import { ErrorBox, Skeleton } from '@claudio/ui/components/ui';
import { meApi, meKeys, useMeshSettings, useMeshStatus } from '../../lib/api/me';
import { PrefRow, PrefRows, ReservedLabel } from '../config/PrefRow';
import { SettingChange } from '../config/SettingChange';

/**
 * Avanzado (decision 1.9 A): the relay that carries this device's mesh off the LAN, and the access
 * token of the person's own relay (plan §12 question 6). The token is write-only: the field never
 * shows the saved one, left empty it keeps it, and only "Forget token" removes it. Folded, since
 * nobody should need it more than once per device.
 */
export function AdvancedFold() {
  const { t } = useTranslation('me');
  return (
    <section className="me-advanced" aria-label={t('advanced.title')} data-testid="me-advanced">
      <Collapsible className="me-fold" title={t('advanced.title')}>
        <AdvancedFields />
      </Collapsible>
    </section>
  );
}

/** The fields themselves, exported for the page test (a closed fold renders nothing) */
export function AdvancedFields() {
  const { t } = useTranslation('me');
  const toast = useToast();
  const queryClient = useQueryClient();
  const saved = useMeshSettings();
  // A vault without a key refuses the token (it would be kept in clear): the field is not offered
  const status = useMeshStatus();
  const tokenBlocked = status.data?.unavailable?.reason === 'vault-unsealed';
  // null: the field still shows what is saved
  const [relay, setRelay] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const refresh = () => queryClient.invalidateQueries({ queryKey: meKeys.all });
  const done = (message: string) => {
    setRelay(null);
    setToken('');
    void refresh();
    toast.success(message);
  };
  const save = useMutation({
    mutationFn: (body: UpdateMeshSettingsRequest) => meApi.updateSettings(body),
    onSuccess: () => done(t('advanced.saved')),
  });
  const forget = useMutation({
    mutationFn: () => meApi.updateSettings({ relayToken: null }),
    onSuccess: () => done(t('advanced.forgotten')),
  });

  if (saved.isLoading) return <Skeleton rows={2} height={18} />;
  if (!saved.data) return <ErrorBox error={saved.error} title={t('advanced.loadFailed')} />;

  const view = saved.data;
  const defaultRelay = view.relayToken ? view.ownRelay : 'n0';
  const address = relay ?? view.settings.relay ?? '';
  const relayChanged = relay !== null && relay.trim() !== (view.settings.relay ?? '');
  const tokenTyped = !tokenBlocked && token.trim() !== '';
  const canSave = relayChanged || tokenTyped;
  const busy = save.isPending || forget.isPending;
  const submit = () => {
    const body: UpdateMeshSettingsRequest = {};
    if (relayChanged) body.relay = address.trim() === '' ? null : address.trim();
    if (tokenTyped) body.relayToken = token.trim();
    save.mutate(body);
  };

  return (
    <form
      className="me-advanced-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave && !busy) submit();
      }}
    >
      <PrefRows>
        <PrefRow
          id="me-relay-row"
          setting="me.relay"
          title={t('advanced.relay')}
          hint={
            <>
              {t('advanced.inUse')} <span className="mono">{view.effectiveRelay}</span>
            </>
          }
          change={
            <SettingChange
              setting="me.relay"
              label={t('advanced.relay')}
              state={{ changed: view.settings.relay !== null, source: view.settings.relay !== null ? 'stored' : 'default' }}
              defaultText={defaultRelay}
              onReset={async () => {
                setRelay(null);
                await meApi.updateSettings({ relay: null });
                await refresh();
              }}
            />
          }
        >
          <input
            className="mono"
            type="text"
            inputMode="url"
            aria-label={t('advanced.relay')}
            value={address}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            placeholder={defaultRelay}
            onChange={(event) => setRelay(event.target.value)}
            data-testid="me-relay"
          />
        </PrefRow>
        <PrefRow id="me-relay-token-row" setting="me.relay-token" title={t('advanced.token')} hint={t(tokenBlocked ? 'advanced.tokenNeedsKey' : view.relayToken ? 'advanced.tokenKept' : 'advanced.tokenHint')}>
          {tokenBlocked ? null : (
            <input
              className="mono"
              type="password"
              aria-label={t('advanced.token')}
              value={token}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              onChange={(event) => setToken(event.target.value)}
              data-testid="me-relay-token"
            />
          )}
        </PrefRow>
      </PrefRows>
      <div className="me-card-actions">
        <button type="submit" className="btn btn-small" disabled={busy || !canSave} aria-busy={save.isPending || undefined} data-testid="me-relay-save">
          <ReservedLabel states={[t('advanced.save'), t('advanced.saving')]} shown={save.isPending ? 1 : 0} />
        </button>
        {view.relayToken && (
          <button type="button" className="btn btn-small btn-danger" disabled={busy} aria-busy={forget.isPending || undefined} onClick={() => forget.mutate()} data-testid="me-relay-forget">
            <ReservedLabel states={[t('advanced.forget'), t('advanced.forgetting')]} shown={forget.isPending ? 1 : 0} />
          </button>
        )}
      </div>
      <ErrorBox error={save.error ?? forget.error} title={t('advanced.failed')} />
    </form>
  );
}
