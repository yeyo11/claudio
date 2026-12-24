import { useQuery } from '@tanstack/react-query';
import type { TelemetryState } from '@claudio/shared';
import { HUB_API } from '@claudio/ui/lib/server-scope';
import { useEffect } from 'react';
import { requestAt } from '../api';
import { useAuthChallenge, useAuthSettled, useHostRefusal } from '../lib/auth';
import { telemetry } from '../lib/telemetry';

/** Whatever changes the consent invalidates this, and the page follows without a reload */
export const TELEMETRY_KEY = ['telemetry'] as const;

/** Reads this installation's consent once the person is in, and hands it to the page's telemetry */
export function TelemetryHost() {
  const challenge = useAuthChallenge();
  const settled = useAuthSettled();
  const refusal = useHostRefusal();
  const { data } = useQuery({
    queryKey: TELEMETRY_KEY,
    // Always this server's, whichever device's pages are on show
    queryFn: ({ signal }) => requestAt<TelemetryState>(HUB_API, '/telemetry', { signal }),
    enabled: settled && !challenge && !refusal,
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    // An answer that is not a state (a proxy's page, an older server) turns nothing on
    if (data && typeof data.level === 'string') void telemetry.configure(data);
  }, [data]);
  return null;
}
