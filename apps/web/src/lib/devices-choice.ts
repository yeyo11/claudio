import { useSearchParams } from 'react-router-dom';
import { activeDeviceId } from '@claudio/ui/lib/server-scope';
import { isEnrolled, useMeshStatus, useMyDevices } from './api/me';
import { hasOtherDevices } from './devices-model';

/** The address parameter of the choice, so a list of every device can be linked to and survives Back */
const PARAM = 'devices';

/**
 * Whether the list shows this device or all of the person's devices (decision 3.1 A). Offered only on
 * this device's own pages, to a person whose device is enrolled and who has another one: inside another
 * device's scope the lists are that device's.
 */
export function useDevicesChoice(): { offered: boolean; all: boolean; set: (all: boolean) => void } {
  const [params, setParams] = useSearchParams();
  const here = activeDeviceId() === null;
  const status = useMeshStatus(here);
  const enrolled = here && isEnrolled(status.data);
  const devices = useMyDevices(enrolled);
  const offered = enrolled && hasOtherDevices(devices.data);
  const all = offered && params.get(PARAM) === 'all';
  const set = (on: boolean) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (on) next.set(PARAM, 'all');
        else next.delete(PARAM);
        return next;
      },
      { replace: true },
    );
  return { offered, all, set };
}
