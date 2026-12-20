import type { OrchestrationPlacementCandidate, OrchestrationPlacementMode, OrchestrationTaskPlacement, OrchestrationTaskState } from '@claudio/shared';
import { CircleCheck, Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Collapsible, Select } from '@claudio/ui/components/controls';
import { FullText } from '@claudio/ui/components/FullText';
import { ICON_SM } from '@claudio/ui/components/icons';
import { DeviceMark } from '@claudio/ui/components/marks';
import { Field, Segmented } from '@claudio/ui/components/ui';
import { formatPercent } from '@claudio/ui/lib/format';
import { isEnrolled, useMeshDevices, useMeshStatus, useMyDevices } from '../lib/api/me';
import { usePlacementSetting } from '../lib/api/mesh-projects';
import type { MeshDeviceKind } from '@claudio/shared';
import { kindOf } from '../lib/me-model';

/*
 * Where a graph's tasks run (docs/mesh-placement.md; decisions 5.1–5.6 in
 * docs/design-system/mesh-previews/decisions.md). What runs here, which is most of it, shows nothing
 * new: a task that left this device carries its device's mark (5.2 A), a disclosure says who else was
 * weighed and why each lost (5.3 B), and a task whose device went off is the interrupted row with
 * "Retry here" (5.5 A, in OrchestrationBoard).
 */

/** The task left this device and its record still says where: not a task that came back to run here */
export function placedElsewhere(task: Pick<OrchestrationTaskState, 'placement'>): task is { placement: OrchestrationTaskPlacement } {
  return Boolean(task.placement && task.placement.state !== 'returned');
}

/** The task was interrupted where it ran, on another device: running it again runs it here (5.5 A) */
export function lostPlacement(task: Pick<OrchestrationTaskState, 'status' | 'placement'>): task is Pick<OrchestrationTaskState, 'status'> & { placement: OrchestrationTaskPlacement } {
  return task.status === 'interrupted' && task.placement?.state === 'lost';
}

/** Why it was: the device went off mid-task, or a restart here cut the hand-over before the device said it took it */
export function useLostWords(): (placement: OrchestrationTaskPlacement) => string {
  const { t } = useTranslation('mesh');
  return (placement) => t(placement.remoteOrchestrationId === null ? 'placement.handOverRow' : 'placement.lostRow', { name: placement.deviceName });
}

/** The kind of one of the person's devices, for its mark: a placement's record names none */
function useDeviceKind(device: string): MeshDeviceKind | 'unknown' {
  const { devices } = useMyMeshDevices();
  return devices.find((d) => d.device === device)?.kind ?? 'unknown';
}

/** The device's mark and name on a task that left this device (5.2 A); a pinned one says so */
export function PlacementMark({ placement }: { placement: OrchestrationTaskPlacement }) {
  const { t } = useTranslation('mesh');
  const kind = useDeviceKind(placement.device);
  const said = placement.pinned ? t('placement.pinnedTo', { name: placement.deviceName }) : t('placement.runsOn', { name: placement.deviceName });
  // The row's name comes first: the mark gives way, its name cut with the whole of it in the tooltip
  // for a pointer and in words for a screen reader
  return (
    <span className={`placement-mark ${placement.pinned ? 'is-pinned' : ''}`.trim()}>
      <DeviceMark device={placement.device} name={placement.deviceName} kind={kind} size={18} />
      <FullText className="placement-mark-name" full={said}>
        <span aria-hidden>{placement.deviceName}</span>
        <span className="sr-only">{said}</span>
      </FullText>
      {placement.pinned && <Lock {...ICON_SM} aria-hidden />}
    </span>
  );
}

/** Why a candidate did not get the task, in the person's words, from its code */
function useCandidateWord() {
  const { t } = useTranslation('mesh');
  return (candidate: OrchestrationPlacementCandidate, pinned: boolean): string => {
    if (candidate.chosen) {
      if (pinned) return t('placement.why.chosenPinned');
      return candidate.score === null ? t('placement.why.chosen') : t('placement.why.chosenRoom', { room: formatPercent(candidate.score * 100) });
    }
    switch (candidate.code) {
      case 'outscored':
        return candidate.score === null ? t('placement.why.outscored') : t('placement.why.outscoredRoom', { room: formatPercent(candidate.score * 100) });
      case null:
        return t('placement.why.outscored');
      default:
        return t(`placement.why.code.${candidate.code}`);
    }
  };
}

/**
 * "Why PC-Rati" (5.3 B): the devices placement weighed, the chosen one first, each with why it won
 * or lost. A placement made before the candidates were recorded says its one line only.
 */
export function PlacementWhy({ placement }: { placement: OrchestrationTaskPlacement }) {
  const { t } = useTranslation('mesh');
  const word = useCandidateWord();
  const candidates = placement.candidates ?? [];
  // Each candidate's kind, from the person's own device list (the placement record names no kind)
  const { devices } = useMyMeshDevices();
  const kinds = new Map(devices.map((d) => [d.device, d.kind] as const));
  return (
    <Collapsible className="fold placement-why" title={t('placement.why.title', { name: placement.deviceName })}>
      {/* A lost task already says it in its status box */}
      {placement.state !== 'lost' && <p className="small muted placement-why-state">{t(`placement.state.${placement.state}`, { name: placement.deviceName })}</p>}
      {candidates.length > 0 ? (
        <ul className="placement-candidates">
          {candidates.map((candidate) => (
            <li key={candidate.device} className={`placement-candidate ${candidate.chosen ? 'is-chosen' : ''}`.trim()}>
              <DeviceMark device={candidate.device} name={candidate.name} kind={kinds.get(candidate.device) ?? 'unknown'} size={18} />
              <FullText className="placement-candidate-name">
                {candidate.name}
                {candidate.self && <span className="muted"> · {t('placement.thisDevice')}</span>}
              </FullText>
              <span className={`placement-candidate-why ${candidate.chosen ? 'text-ok' : 'muted'}`}>
                {candidate.chosen && <CircleCheck size={12} strokeWidth={2} aria-hidden />}
                {word(candidate, placement.pinned)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">{t('placement.why.noCandidates')}</p>
      )}
    </Collapsible>
  );
}

/** The person's other devices placement can use: only an enrolled device with more than itself has any */
function useMyMeshDevices(enabled = true) {
  const status = useMeshStatus(enabled);
  const enrolled = isEnrolled(status.data);
  const devices = useMeshDevices(enabled && enrolled);
  // Each device's kind comes from GET /me/devices, the list the device mark reads everywhere
  const mine = useMyDevices(enabled && enrolled);
  const list = (devices.data?.devices ?? []).filter((d) => !d.revoked).map((d) => ({ ...d, kind: kindOf(d, mine.data) }));
  return { devices: list, usable: enrolled && list.length > 1 };
}

/**
 * The launch form's switch (5.1 C): "Only here · On my devices", for this graph, starting from this
 * device's setting. Absent from the form while there is nowhere else to go.
 */
export function PlacementSwitch({ value, onChange }: { value: OrchestrationPlacementMode | null; onChange: (mode: OrchestrationPlacementMode) => void }) {
  const { t } = useTranslation('mesh');
  const { usable } = useMyMeshDevices();
  const setting = usePlacementSetting(usable);
  if (!usable) return null;
  const current: OrchestrationPlacementMode = value ?? (setting.data?.enabled ? 'devices' : 'here');
  return (
    <Field label={t('placement.switch.label')} hint={t('placement.switch.hint')}>
      <Segmented<OrchestrationPlacementMode>
        className="placement-switch"
        label={t('placement.switch.label')}
        value={current}
        onChange={onChange}
        options={[
          { value: 'here', label: t('placement.switch.here') },
          { value: 'devices', label: t('placement.switch.devices') },
        ]}
      />
    </Field>
  );
}

/**
 * "Run on" in the graph editor (5.4 A): Automatic, this device, or one of the person's devices, the
 * ones that are off dimmed. A pin is a condition: a device that cannot take it fails the task with
 * its reason, and it never goes to another one.
 */
export function RunOnField({ value, onChange, taskLabel }: { value: string | undefined; onChange: (device: string | undefined) => void; taskLabel: string }) {
  const { t } = useTranslation('mesh');
  const { devices, usable } = useMyMeshDevices();
  // A pin the form was opened with stays visible even where it cannot be chosen again
  if (!usable && !value) return null;
  const self = devices.find((d) => d.self);
  const others = devices.filter((d) => !d.self).sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  const known = devices.some((d) => d.device === value || d.name === value);
  const options = [
    { value: '', label: t('placement.runOn.auto') },
    ...(self ? [{ value: self.device, label: <DeviceOption device={self.device} name={t('placement.thisDevice')} kind={self.kind} /> }] : []),
    ...others.map((d) => ({
      value: d.device,
      label: <DeviceOption device={d.device} name={d.name} kind={d.kind} />,
      hint: d.online ? undefined : t('placement.runOn.off'),
      disabled: !d.online && d.device !== value,
    })),
    ...(value && !known ? [{ value, label: value }] : []),
  ];
  const selected = value ? (devices.find((d) => d.name === value)?.device ?? value) : '';
  return (
    <div className="form-grid form-grid-3">
      <Field label={t('placement.runOn.label')} hint={<span className={selected ? undefined : 'field-hint-reserved'}>{t('placement.runOn.hint')}</span>}>
        <Select<string> aria-label={t('placement.runOn.labelOf', { task: taskLabel })} value={selected} onChange={(next) => onChange(next || undefined)} options={options} />
      </Field>
    </div>
  );
}

function DeviceOption({ device, name, kind = 'unknown' }: { device: string; name: string; kind?: MeshDeviceKind | 'unknown' }) {
  return (
    <span className="placement-option">
      <DeviceMark device={device} name={name} kind={kind} size={16} />
      {name}
    </span>
  );
}

/** "from PC-Yeyo" on a graph another of the person's devices placed here (5.6 A) */
export function PlacedFromLine({ device, name }: { device: string; name: string }) {
  const { t } = useTranslation('mesh');
  const kind = useDeviceKind(device);
  return (
    <span className="placement-from">
      <DeviceMark device={device} name={name} kind={kind} size={14} />
      {t('placement.from', { name })}
    </span>
  );
}
