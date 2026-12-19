import { Laptop, Monitor, Server, Smartphone, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Monogram, monogramLetters } from './icons';

/*
 * The marks of the mesh (docs/design-system.md, "Devices and people"): a device is the project's
 * `.monogram` tile with its kind's glyph in its hue (decision X1 C), a person is a round monogram,
 * the gradient one being the person using Claudio here (X2 B). Both restyle `Monogram`; neither draws
 * a tile of its own.
 */

/**
 * The hues a mark may wear, by name. None is a status hue (ok green, warn amber, bad red, live cyan),
 * which would read as a state. Servers' colour tokens are these (apps/web/src/lib/servers-model.ts).
 */
export const MARK_HUES = {
  blue: 225,
  violet: 265,
  magenta: 310,
  rose: 345,
  orange: 28,
  lime: 85,
  teal: 175,
  sky: 200,
} as const;

const HUE_LIST: readonly number[] = Object.values(MARK_HUES);

/**
 * A stable hue for an id: a device or a person keeps it on every screen and every device, since the
 * id is the same everywhere. Never a status hue.
 */
export function markHue(id: string): number {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return HUE_LIST[hash % HUE_LIST.length] ?? MARK_HUES.blue;
}

/** What kind of machine a device is; `unknown` until the device says, drawn as a desktop screen */
export type DeviceKind = 'desktop' | 'laptop' | 'server' | 'phone' | 'unknown';

const KIND_GLYPH: Record<DeviceKind, LucideIcon> = {
  desktop: Monitor,
  laptop: Laptop,
  server: Server,
  phone: Smartphone,
  unknown: Monitor,
};

/**
 * A device: its kind's glyph inside the monogram tile, tinted by the device's hue. The glyph replaces
 * the initials, so the name always goes beside the mark, never the mark alone. `revoked` dims it.
 */
export function DeviceMark({ device, name, kind = 'unknown', size = 32, revoked = false, className }: { device: string; name: string; kind?: DeviceKind; size?: number; revoked?: boolean; className?: string }) {
  const classes = ['device-mark', revoked ? 'is-revoked' : '', className ?? ''].filter(Boolean).join(' ');
  return <Monogram name={name} size={size} hue={markHue(device)} glyph={KIND_GLYPH[kind]} className={classes} />;
}

/**
 * A person: a round monogram in their hue, one letter. `me` is the person using Claudio here, on the
 * brand's gradient as the active account's avatar is; it counts as one of the screen's two gradient
 * surfaces.
 */
export function PersonMark({ person, name, size = 28, me = false, className }: { person: string; name: string; size?: number; me?: boolean; className?: string }) {
  const classes = ['person-mark', me ? 'is-me' : '', className ?? ''].filter(Boolean).join(' ');
  return <Monogram name={name} size={size} hue={markHue(person)} letters={monogramLetters(name).slice(0, 1) || '?'} className={classes} />;
}

/**
 * The quiet word that says another person wrote this, where their text reaches a transcript
 * ("Ana · miembro"). Lists of people do not use it: there the round mark and the role say it.
 */
export function MemberWord() {
  const { t } = useTranslation('primitives');
  return <span className="member-word">{t('marks.member')}</span>;
}
