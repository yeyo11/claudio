import { createContext, Fragment, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { StepCall, StepPart } from '../lib/chat-steps';
import { callMedia, isPicture, isServed, stepMedia, type CallMedia } from '../lib/tool-media';
import { FileChip, Thumb } from './Attachments';
import { MediaViewer, type MediaItem } from './MediaViewer';

/** Where the transcript being drawn serves an image or a PDF of a tool result from, credential included */
export type ToolMediaUrl = (toolUseId: string, index: number) => string;

const UrlContext = createContext<ToolMediaUrl | null>(null);
/** Given around a transcript by the page that knows whose it is: a chat's, a subagent's or a copy's */
export const ToolMediaSource = UrlContext.Provider;

interface StepViewer {
  urlOf: ToolMediaUrl;
  open: (media: CallMedia) => void;
}
const ViewerContext = createContext<StepViewer | null>(null);

function mediaName(media: CallMedia, t: TFunction<'chat'>): string {
  const name = media.name ?? (isPicture(media) ? t('attachments.imageTitle') : t('attachments.document'));
  return media.ordinal === null ? name : `${name} (${media.ordinal})`;
}

const same = (a: CallMedia, b: CallMedia) => a.toolUseId === b.toolUseId && a.index === b.index;

/** The viewer of a step: whatever is opened in it has every other image and PDF of its calls beside it. */
export function StepMedia({ parts, children }: { parts: readonly StepPart[]; children: ReactNode }) {
  const { t } = useTranslation('chat');
  const urlOf = useContext(UrlContext);
  const [at, setAt] = useState<number | null>(null);
  const shown = useMemo(() => stepMedia(parts).filter(isServed), [parts]);
  const items = useMemo<MediaItem[]>(
    () => (urlOf ? shown.map((m) => ({ name: mediaName(m, t), mediaType: m.mediaType, sizeBytes: m.sizeBytes, url: urlOf(m.toolUseId, m.index) })) : []),
    [shown, urlOf, t],
  );
  const open = useCallback((media: CallMedia) => setAt(shown.findIndex((m) => same(m, media))), [shown]);
  const viewer = useMemo(() => (urlOf ? { urlOf, open } : null), [urlOf, open]);
  return (
    <ViewerContext.Provider value={viewer}>
      {children}
      {at !== null && at >= 0 && <MediaViewer items={items} index={at} onIndex={setAt} onClose={() => setAt(null)} />}
    </ViewerContext.Provider>
  );
}

/** What a call gave back beside its text: a thumbnail per image, a chip per PDF, each opening the step's viewer. */
export function ResultMedia({ call }: { call: StepCall }) {
  const { t } = useTranslation('chat');
  const viewer = useContext(ViewerContext);
  const media = useMemo(() => callMedia(call), [call]);
  if (media.length === 0) return null;
  return (
    <div className="attachments">
      {media.map((m) => {
        const name = mediaName(m, t);
        // A type the server does not hand over (an SVG can carry a script), or a transcript drawn where nothing serves its bytes
        if (!viewer || !isServed(m)) {
          return (
            <Fragment key={m.index}>
              <FileChip name={name} mediaType={m.mediaType} sizeBytes={m.sizeBytes} />
              <span className="attachment-note">{t('attachments.notShown')}</span>
            </Fragment>
          );
        }
        return isPicture(m) ? (
          <Thumb key={m.index} name={name} url={viewer.urlOf(m.toolUseId, m.index)} onOpen={() => viewer.open(m)} />
        ) : (
          <FileChip key={m.index} name={name} mediaType={m.mediaType} sizeBytes={m.sizeBytes} onOpen={() => viewer.open(m)} />
        );
      })}
    </div>
  );
}
