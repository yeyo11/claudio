import type { TelemetryLedgerEntry, TelemetryLevel, TelemetryState, UpdateTelemetryRequest } from '@claudio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { HUB_API } from '@claudio/ui/lib/server-scope';
import { keys, requestAt } from '../../api';

/*
 * The client of `/telemetry` (docs/plans/telemetry.md). Every call names this server's own `/api`,
 * never the page's scope: another device's consent and way out are its own, and it refuses these
 * routes to us.
 */

/** Whatever changes the consent writes or invalidates this, and the page follows without a reload */
export const TELEMETRY_KEY = ['telemetry'] as const;
const SENT_KEY = [...TELEMETRY_KEY, 'sent'] as const;
/** How often the ledger is read again while it is on screen: reports are queued without an event */
const LEDGER_REFRESH_MS = 5_000;

export const readTelemetry = (signal?: AbortSignal): Promise<TelemetryState> => requestAt<TelemetryState>(HUB_API, '/telemetry', { signal });

/** An answer that is not a state (a proxy's page, an older server) is no answer */
export const isTelemetryState = (value: TelemetryState | undefined): value is TelemetryState => typeof value?.level === 'string';

export const errorsOn = (level: TelemetryLevel): boolean => level !== 'off';
export const usageOn = (level: TelemetryLevel): boolean => level === 'all';
/** The one level behind the two switches: usage is only ever counted with error reports on */
export const levelFor = (errors: boolean, usage: boolean): TelemetryLevel => (!errors ? 'off' : usage ? 'all' : 'errors');

/** A notice is owed while something is being sent that nobody has been told about */
export const noticeDue = (state: TelemetryState): boolean => !state.noticeSeen && state.level !== 'off';

/**
 * Whether the setup assistant asks. A level the machine holds at off has nothing to ask about; one a
 * deploy fixed at on is still told, with its switches held.
 */
export const setupAsks = (state: TelemetryState): boolean => !state.noticeSeen && (state.forcedBy === undefined || (state.forcedBy === 'env' && state.level !== 'off'));

export function useTelemetry() {
  const query = useQuery({ queryKey: TELEMETRY_KEY, queryFn: ({ signal }) => readTelemetry(signal), retry: false, staleTime: 60_000 });
  return { ...query, data: isTelemetryState(query.data) ? query.data : undefined };
}

export function useUpdateTelemetry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateTelemetryRequest) => requestAt<TelemetryState>(HUB_API, '/telemetry', { method: 'PUT', body }),
    onSuccess: (next) => {
      queryClient.setQueryData(TELEMETRY_KEY, next);
      void queryClient.invalidateQueries({ queryKey: keys.appSettings });
      void queryClient.invalidateQueries({ queryKey: keys.settingsState });
    },
  });
}

export function useRegenerateInstallId() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => requestAt<TelemetryState>(HUB_API, '/telemetry/install-id', { method: 'POST' }),
    onSuccess: (next) => {
      queryClient.setQueryData(TELEMETRY_KEY, next);
      // What waited under the old id is now marked as not sent
      void queryClient.invalidateQueries({ queryKey: SENT_KEY });
    },
  });
}

export function useSentReports() {
  return useQuery({
    queryKey: SENT_KEY,
    queryFn: async ({ signal }) => {
      const entries = await requestAt<TelemetryLedgerEntry[]>(HUB_API, '/telemetry/sent', { signal });
      return Array.isArray(entries) ? entries : [];
    },
    refetchInterval: LEDGER_REFRESH_MS,
  });
}
