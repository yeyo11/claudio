import * as RadixPopover from '@radix-ui/react-popover';
import { Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LAYER_ATTR, layerCollisionPadding } from '@claudio/ui/components/controls/layer';
import { ICON_SM } from '@claudio/ui/components/icons';
import { MORE_REACTIONS, QUICK_REACTIONS } from './model';

/**
 * The short picker (decision C4): the four quick emoji, and the rest behind "+". The emoji are the
 * system's own glyphs, never images. `purpose` names each button: a reaction, or an emoji to insert.
 */
export function EmojiGrid({ onPick, purpose, className = '' }: { onPick: (emoji: string) => void; purpose: 'react' | 'insert'; className?: string }) {
  const { t } = useTranslation('channel');
  const [more, setMore] = useState(false);
  const name = (emoji: string) => (purpose === 'react' ? t('reaction.with', { emoji }) : t('reaction.insert', { emoji }));
  return (
    <div className={`ch-picker ${className}`.trim()} role="group" aria-label={t('reaction.picker')}>
      <div className="ch-picker-row">
        {QUICK_REACTIONS.map((emoji) => (
          <button key={emoji} type="button" className="ch-quick" aria-label={name(emoji)} onClick={() => onPick(emoji)}>
            <span aria-hidden>{emoji}</span>
          </button>
        ))}
        {!more && (
          <button type="button" className="ch-quick" aria-label={t('reaction.more')} aria-expanded={false} onClick={() => setMore(true)}>
            <Plus {...ICON_SM} />
          </button>
        )}
      </div>
      {more && (
        <div className="ch-picker-row ch-picker-more">
          {MORE_REACTIONS.map((emoji) => (
            <button key={emoji} type="button" className="ch-quick" aria-label={name(emoji)} onClick={() => onPick(emoji)}>
              <span aria-hidden>{emoji}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The picker in a popover by its trigger: the "+" under a message, the floating bar's button, the composer's */
export function PickerPopover({ trigger, onPick, purpose, onOpenChange }: { trigger: ReactNode; onPick: (emoji: string) => void; purpose: 'react' | 'insert'; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const change = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  return (
    <RadixPopover.Root open={open} onOpenChange={change}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content {...LAYER_ATTR} className="menu ch-picker-pop" side="top" align="end" sideOffset={6} collisionPadding={layerCollisionPadding()}>
          <EmojiGrid
            purpose={purpose}
            onPick={(emoji) => {
              change(false);
              onPick(emoji);
            }}
          />
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
