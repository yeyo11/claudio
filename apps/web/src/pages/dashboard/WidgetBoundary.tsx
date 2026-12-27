import { Component, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorBox } from '@claudio/ui/components/ui';
import { isChunkLoadError, noticeStaleChunk } from '../../lib/reload';
import { telemetry } from '../../lib/telemetry';
import { ReloadButton, useChunkFailedHint } from '../../components/ReloadOffer';

/**
 * What a widget shows in place of itself. A chunk that would not load is not a bug in the widget, so
 * it says so in the person's language, never with the browser's own English message, and speaks of
 * an update only when the reload offer is up (`useChunkFailedHint`).
 */
export function WidgetFailure({ title, error }: { title: string; error: unknown }) {
  const { t } = useTranslation('home');
  const hint = useChunkFailedHint();
  const heading = t('dashboard.widgetFailed', { title });
  const chunk = isChunkLoadError(error);
  // Its words end in "Reload to try again": the Reload is in the cell, quiet, as the cells may be several
  return <ErrorBox error={chunk ? hint : error} title={heading} action={chunk ? <ReloadButton quiet /> : undefined} />;
}

/** A widget whose code would not load, in its own cell: the same sentence as a chunk error caught below. */
export function WidgetGone({ title }: { title: string }) {
  const { t } = useTranslation('home');
  return <ErrorBox error={useChunkFailedHint()} title={t('dashboard.widgetFailed', { title })} action={<ReloadButton quiet />} />;
}

/** One widget failing to render (or to load its chunk) takes its own cell down, not the dashboard. */
export class WidgetBoundary extends Component<{ title: string; children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidCatch(error: unknown) {
    // A side effect, so it lives here and not in render: the offer is what turns the cell's message into a Reload
    if (isChunkLoadError(error)) noticeStaleChunk(error);
    else telemetry.report(error);
  }

  render() {
    return this.state.error ? <WidgetFailure title={this.props.title} error={this.state.error} /> : this.props.children;
  }
}
