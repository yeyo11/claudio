import { useMemo } from 'react';
import { useOpenTaskCount, useSchedules } from '../../api';
import { useProjectScope } from '../../lib/project-scope';
import { moreNotes, type MoreNote } from '../../lib/shell-live';
import { useUsageNow } from '../../lib/usage-now';
import { isEnrolled, useMeshDevices, useMeshStatus } from '../../lib/api/me';

/**
 * The figures beside the More sheet's sections. It is called from inside the open sheet, so the
 * list only the sheet needs (schedules) is read while it is open, through
 * the query keys their pages use: a page opened from here finds its data already there, and the
 * sheet opened from that page asks for nothing. Projects and today's cost come from the overview
 * and the usage query the shell already keeps.
 */
export function useMoreNotes(): Record<string, MoreNote> {
  const now = useUsageNow();
  const overview = now.overview.data;
  const schedules = useSchedules();
  // The sidebar's own figure, from the same board entry: the sheet asks for nothing new
  const { project, settled } = useProjectScope();
  const tasks = useOpenTaskCount(project, settled);

  // The Me page's list, read only while the mesh runs here and this device belongs to a person
  const mesh = useMeshStatus();
  const devices = useMeshDevices(isEnrolled(mesh.data));
  const deviceCount = devices.data?.devices.filter((d) => !d.revoked).length;

  const scheduleCount = schedules.data?.length;
  return useMemo(
    () =>
      moreNotes({
        tasks,
        projects: overview?.counts.projects,
        schedules: scheduleCount,
        todayCost: now.todayCost,
        devices: deviceCount,
      }),
    [tasks, overview, scheduleCount, now.todayCost, deviceCount],
  );
}
