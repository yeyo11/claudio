import { Check } from 'lucide-react';
import { cloneElement, useState, type ReactElement, type ReactNode } from 'react';
import { Menu, Sheet } from '@claudio/ui/components/controls';
import { ICON_SM } from '@claudio/ui/components/icons';
import { NARROW, useMediaQuery } from '@claudio/ui/lib/media';
import { useReadOnly } from '../board/shared';

export interface PickerOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  /** Why it cannot be picked, said beside it rather than hiding it */
  reason?: string;
}

/**
 * One field of a work item picked in place: a menu by the field on a desktop, a sheet of big
 * buttons on a phone, where a dropdown's rows are too small for a finger (design system, "⋯ menus
 * as a Sheet"). `trigger` is the button that shows the current value; it opens either form.
 */
export function Picker<T extends string>({
  label,
  value,
  options,
  onPick,
  trigger,
  align = 'start',
  checked,
}: {
  /** Names the menu or the sheet */
  label: string;
  value: T | null;
  options: ReadonlyArray<PickerOption<T>>;
  onPick: (value: T) => void;
  trigger: ReactElement;
  align?: 'start' | 'end';
  /** Several values at once (the assignees): which are on; a pick then toggles, and `value` is ignored */
  checked?: (value: T) => boolean;
}) {
  const narrow = useMediaQuery(NARROW);
  const [open, setOpen] = useState(false);
  const readOnly = useReadOnly() !== null;
  const isOn = (option: T) => (checked ? checked(option) : option === value);
  const pick = (next: T) => (checked || next !== value) && onPick(next);
  // An item that takes no writes now shows the value as words, with nothing to press (the page's line says why)
  if (readOnly) {
    const props = trigger.props as { children?: ReactNode };
    return <span className="workitem-static">{props.children}</span>;
  }
  if (!narrow) {
    return (
      <Menu
        label={label}
        align={align}
        trigger={trigger}
        entries={options.map((option) => ({
          id: option.value,
          label: option.label,
          checked: isOn(option.value),
          disabled: option.disabled,
          disabledReason: option.reason,
          onSelect: () => pick(option.value),
        }))}
      />
    );
  }
  return (
    <>
      {cloneElement(trigger as ReactElement<Record<string, unknown>>, { onClick: () => setOpen(true), 'aria-haspopup': 'dialog' })}
      <Sheet open={open} onOpenChange={setOpen} title={label} side="bottom">
        <div className="sheet-actions workitem-picker">
          {options.map((option) => {
            const on = isOn(option.value);
            return (
              <button
                key={option.value}
                type="button"
                className="btn btn-block workitem-picker-option"
                aria-pressed={on}
                disabled={option.disabled}
                onClick={() => {
                  setOpen(false);
                  pick(option.value);
                }}
              >
                <span className="workitem-picker-label">{option.label}</span>
                {option.disabled && option.reason && <span className="workitem-picker-why">{option.reason}</span>}
                {on && <Check {...ICON_SM} />}
              </button>
            );
          })}
        </div>
      </Sheet>
    </>
  );
}
