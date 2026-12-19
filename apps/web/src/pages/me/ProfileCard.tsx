import type { MeshProfileItemView, MeshProfileOutcome, MeshProfileView } from '@claudio/shared';
import { CircleAlert, CircleCheck, CircleDashed, CircleMinus, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Collapsible } from '@claudio/ui/components/controls/Collapsible';
import { ICON_SM } from '@claudio/ui/components/icons';
import { ErrorBox, Skeleton } from '@claudio/ui/components/ui';
import { formatNumber } from '@claudio/ui/lib/format';
import { ApiRequestError } from '../../api';
import { itemName, outcomeTone, profileCut, sortProfile } from '../../lib/me-model';
import { meErrorWords } from './words';

const TONE_ICON: Record<ReturnType<typeof outcomeTone>, LucideIcon> = {
  ok: CircleCheck,
  warn: TriangleAlert,
  bad: CircleAlert,
  muted: CircleMinus,
};

/** Known kinds of a profile item, for their words; another daemon's kind shows as written */
const KINDS = ['plugin', 'marketplace', 'mcp', 'file', 'settings', 'claudio', 'signin', 'secret'] as const;
type Kind = (typeof KINDS)[number];
const isKind = (kind: string): kind is Kind => (KINDS as readonly string[]).includes(kind);
const OUTCOMES: ReadonlySet<MeshProfileOutcome> = new Set(['applied', 'unchanged', 'switched-off', 'not-installed', 'hook-missing', 'needs-confirmation', 'needs-secret', 'canary-failed', 'canary-pending', 'refused', 'failed']);

/** One item of the profile: its name (a literal), its kind and where it came from, and what happened to it here (decision 1.7 B). Never its value */
function ProfileRow({ item }: { item: MeshProfileItemView }) {
  const { t } = useTranslation('me');
  const outcome = item.on ? (item.result?.outcome ?? null) : 'switched-off';
  const tone = outcomeTone(outcome);
  const Icon = outcome === null ? CircleDashed : TONE_ICON[tone];
  const kind = isKind(item.kind) ? t(`profile.kind.${item.kind}`) : item.kind;
  const from = item.from?.deviceName;
  const word = outcome && OUTCOMES.has(outcome) ? t(`profile.outcome.${outcome}`) : t('profile.outcome.none');
  return (
    <li className="me-item" data-testid="me-profile-item" data-outcome={outcome ?? 'none'}>
      <span className="me-item-main">
        {/* The item's name is what the CLI calls it: a plugin, a server id, a file */}
        <code className="mono me-item-name" title={itemName(item.item)}>
          {itemName(item.item)}
        </code>
        <span className="small muted">{from ? t('profile.kindFrom', { kind, device: from }) : kind}</span>
      </span>
      <span className={`me-word ${tone === 'muted' ? '' : `tone-${tone}`}`.trim()} title={item.result?.detail ?? undefined}>
        <Icon {...ICON_SM} />
        {word}
      </span>
    </li>
  );
}

/** Lo que te sigue: every item of the person's profile with its outcome here, what needs the person first */
export function ProfileCard({ profile, error, thisDevice, noKey: withoutKey = false }: { profile: MeshProfileView | undefined; error: unknown; thisDevice: string; noKey?: boolean }) {
  const { t } = useTranslation('me');
  const noKey = withoutKey || (error instanceof ApiRequestError && (error.code === 'mesh-no-profile-key' || error.code === 'mesh-not-enrolled'));
  const items = profile ? sortProfile(profile.items) : [];
  const cut = profileCut(items);
  const shown = items.slice(0, cut);
  const rest = items.slice(cut);

  return (
    <section className="card me-card me-profile" aria-labelledby="me-profile-title" data-testid="me-profile">
      <div className="card-head">
        <h2 id="me-profile-title">{t('profile.title', { device: thisDevice })}</h2>
        {profile && <span className="me-count tnum">{formatNumber(items.length)}</span>}
      </div>
      {noKey ? (
        <p className="small muted me-card-note" data-testid="me-profile-no-key">
          {t('profile.noKey')}
        </p>
      ) : error ? (
        <ErrorBox error={error} title={meErrorWords(t, error) ?? t('profile.failed')} />
      ) : !profile ? (
        <Skeleton rows={3} height={16} />
      ) : (
        <>
          {profile.blocked.map((block) => (
            <p key={block.kind} className="me-problem tone-warn small">
              <TriangleAlert {...ICON_SM} />
              <span>{t('profile.blocked', { kind: isKind(block.kind) ? t(`profile.kindPlural.${block.kind}`) : block.kind })}</span>
            </p>
          ))}
          {items.length === 0 ? (
            <p className="small muted me-card-note">{t('profile.empty')}</p>
          ) : (
            <ul className="me-items">
              {shown.map((item) => (
                <ProfileRow key={item.item} item={item} />
              ))}
            </ul>
          )}
          {rest.length > 0 && (
            <Collapsible className="me-fold" title={t('profile.more', { n: formatNumber(rest.length) })}>
              <ul className="me-items">
                {rest.map((item) => (
                  <ProfileRow key={item.item} item={item} />
                ))}
              </ul>
            </Collapsible>
          )}
        </>
      )}
    </section>
  );
}
