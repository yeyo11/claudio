import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { isTelemetryState, readTelemetry, TELEMETRY_KEY } from '../lib/api/telemetry';
import { useAuthChallenge, useAuthSettled, useHostRefusal } from '../lib/auth';
import { telemetry } from '../lib/telemetry';

export { TELEMETRY_KEY };

/** Reads this installation's consent once the person is in, and hands it to the page's telemetry */
export function TelemetryHost() {
  const challenge = useAuthChallenge();
  const settled = useAuthSettled();
  const refusal = useHostRefusal();
  const { data } = useQuery({
    queryKey: TELEMETRY_KEY,
    // Always this server's, whichever device's pages are on show
    queryFn: ({ signal }) => readTelemetry(signal),
    enabled: settled && !challenge && !refusal,
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    // An answer that is not a state turns nothing on
    if (isTelemetryState(data)) void telemetry.configure(data);
  }, [data]);
  return null;
}
