import { DeviceMark } from '@claudio/ui/components/marks';
import { isEnrolled, useMeshStatus, useMyDevices } from '../../lib/api/me';

/**
 * The mark of one of the person's own devices, with its kind (a laptop, a desktop, a server) read
 * from the device list, so a device wears one glyph wherever it is named. An id the list does not
 * know, such as another member's device, keeps the generic screen.
 */
export function MyDeviceMark({ device, name, size, className }: { device: string; name: string; size: number; className?: string }) {
  const enrolled = isEnrolled(useMeshStatus().data);
  const kind = useMyDevices(enrolled).data?.find((d) => d.device === device)?.kind ?? 'unknown';
  return <DeviceMark device={device} name={name} kind={kind} size={size} className={className} />;
}
