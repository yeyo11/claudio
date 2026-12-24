import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ICON_SM } from '@claudio/ui/components/icons';

export const PRIVACY_DOCS = 'https://github.com/yeyo11/claudio/blob/main/docs/telemetry.md';

const SENT = ['error', 'logs', 'timings', 'build', 'id', 'usage'] as const;
const NEVER = ['content', 'names', 'identity'] as const;

/** What leaves an installation and what never does, in words: the public notice has the full text */
export function WhatIsSent({ inDialog = false }: { inDialog?: boolean }) {
  const { t } = useTranslation('telemetry');
  return (
    <div className="telemetry-explain">
      {/* A dialog opens on the first words, not scrolled down to its one link */}
      <h3 className="telemetry-explain-title" {...(inDialog ? { tabIndex: -1, 'data-autofocus': true } : {})}>
        {t('explain.sentTitle')}
      </h3>
      <ul>
        {SENT.map((item) => (
          <li key={item}>{t(`explain.sent.${item}`)}</li>
        ))}
      </ul>
      <h3 className="telemetry-explain-title">{t('explain.neverTitle')}</h3>
      <ul>
        {NEVER.map((item) => (
          <li key={item}>{t(`explain.never.${item}`)}</li>
        ))}
      </ul>
      <p className="small muted">{t('explain.way')}</p>
      <a className="telemetry-docs small" href={PRIVACY_DOCS} target="_blank" rel="noopener noreferrer">
        {t('explain.full')}
        <ExternalLink {...ICON_SM} aria-hidden />
        <span className="sr-only"> ({t('explain.newTab')})</span>
      </a>
    </div>
  );
}
