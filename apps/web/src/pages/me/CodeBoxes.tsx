import { useRef, type ClipboardEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CODE_DIGITS, cleanDigits } from '../../lib/me-model';

/**
 * The six digits the new device shows, typed one per box (decision 1.3 A): a digit moves to the next
 * box, Backspace on an empty box goes back, the arrows move, and a paste anywhere fills them all. The
 * boxes are 16 px text on a 44 px target, so a phone neither zooms nor misses them. `value` is the
 * digits typed so far, left to right.
 */
export function CodeBoxes({ value, onChange, invalid = false, disabled = false, label }: { value: string; onChange: (next: string) => void; invalid?: boolean; disabled?: boolean; label: string }) {
  const { t } = useTranslation('me');
  const boxes = useRef<Array<HTMLInputElement | null>>([]);
  const focus = (index: number) => boxes.current[Math.max(0, Math.min(CODE_DIGITS - 1, index))]?.focus();

  const setAt = (index: number, digit: string) => {
    const chars = value.padEnd(CODE_DIGITS, ' ').split('');
    chars[index] = digit || ' ';
    // A gap left by a deleted digit closes, so what is sent is always the digits in order
    onChange(cleanDigits(chars.join('')));
  };

  const onInput = (index: number, text: string) => {
    const digits = cleanDigits(text);
    if (digits.length > 1) {
      // A paste or a phone's one-time-code fill lands in one box: it is the whole code
      onChange(cleanDigits(value.slice(0, index) + digits));
      focus(index + digits.length);
      return;
    }
    setAt(index, digits);
    if (digits) focus(index + 1);
  };

  const onKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace' && !value[index]) {
      event.preventDefault();
      setAt(index - 1, '');
      focus(index - 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      focus(index - 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      focus(index + 1);
    }
  };

  const onPaste = (index: number, event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    onInput(index, event.clipboardData.getData('text'));
  };

  return (
    <div className="me-code-boxes" role="group" aria-label={label} data-testid="me-code-boxes">
      {Array.from({ length: CODE_DIGITS }, (_, index) => (
        <input
          key={index}
          ref={(el) => {
            boxes.current[index] = el;
          }}
          className={`me-code-box ${index === CODE_DIGITS / 2 ? 'is-second' : ''}`.trim()}
          value={value[index] ?? ''}
          onChange={(e) => onInput(index, e.target.value)}
          onKeyDown={(e) => onKeyDown(index, e)}
          onPaste={(e) => onPaste(index, e)}
          onFocus={(e) => e.target.select()}
          inputMode="numeric"
          autoComplete={index === 0 ? 'one-time-code' : 'off'}
          pattern="[0-9]*"
          maxLength={CODE_DIGITS}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-label={t('approve.digit', { n: index + 1, of: CODE_DIGITS })}
          data-autofocus={index === Math.min(value.length, CODE_DIGITS - 1) ? true : undefined}
          data-testid={`me-code-${index}`}
        />
      ))}
    </div>
  );
}
