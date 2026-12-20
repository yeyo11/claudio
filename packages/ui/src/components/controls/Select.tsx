import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { ICON_SM } from '../icons';
import { LAYER_ATTR, layerCollisionPadding } from './layer';

// Radix reserves the empty string to clear the selection, so "" options travel under this value
const EMPTY = '__empty__';
const encode = (value: string) => (value === '' ? EMPTY : value);
const decode = (value: string) => (value === EMPTY ? '' : value);

export interface SelectOption<T extends string> {
  value: T;
  label: ReactNode;
  /** Secondary line shown in the menu only */
  hint?: ReactNode;
  disabled?: boolean;
}

/**
 * Radix names an option by its ItemText alone, which leaves a hint the option shows out of its name.
 * An option with a hint is named by all it shows instead (label, then hint), so a voice user can
 * say the words they see; the trigger still shows the ItemText only.
 */
export function nameFromContent(hint: ReactNode): { 'aria-labelledby'?: undefined } {
  return hint ? { 'aria-labelledby': undefined } : {};
}

/** Themed replacement for a native <select>. `""` is a valid option value (e.g. "Default"). */
export function Select<T extends string>({
  value,
  onChange,
  options,
  placeholder,
  disabled,
  className = '',
  id,
  invalid,
  'aria-label': ariaLabel,
}: {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<SelectOption<T>>;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  invalid?: boolean;
  'aria-label'?: string;
}) {
  // `""` with no such option is "nothing chosen yet": Radix shows the placeholder for its own empty value only
  const chosen = value === '' && !options.some((option) => option.value === '') ? '' : encode(value);
  return (
    <RadixSelect.Root value={chosen} onValueChange={(v) => onChange(decode(v) as T)} disabled={disabled}>
      <RadixSelect.Trigger id={id} aria-label={ariaLabel} className={`select-trigger ${invalid ? 'is-invalid' : ''} ${className}`}>
        <span className="select-value">
          <RadixSelect.Value placeholder={placeholder} />
        </span>
        <RadixSelect.Icon className="select-chevron">
          <ChevronDown {...ICON_SM} />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content {...LAYER_ATTR} className="menu select-menu" position="popper" sideOffset={6} collisionPadding={layerCollisionPadding()}>
          <RadixSelect.Viewport className="menu-viewport">
            {options.map((option) => (
              <RadixSelect.Item key={option.value} value={encode(option.value)} disabled={option.disabled} className="menu-item" {...nameFromContent(option.hint)}>
                <span className="menu-item-text">
                  <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
                  {option.hint && <> <span className="menu-item-hint">{option.hint}</span></>}
                </span>
                <RadixSelect.ItemIndicator className="menu-item-check">
                  <Check {...ICON_SM} />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}
