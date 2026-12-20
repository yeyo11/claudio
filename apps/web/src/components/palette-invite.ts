import { useQuery } from '@tanstack/react-query';
import { Link2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { NavigateFunction } from 'react-router-dom';
import { isEnrolled, useMeshStatus } from '../lib/api/me';
import { sharingApi, sharingKeys } from '../lib/api/sharing';
import { joinHref, ticketIn } from '../pages/sharing/codes';
import type { Command } from './palette-model';

/*
 * The palette recognises an invite pasted into it (decision 8.4 C, docs/mesh-members-screen.md): the
 * one result is "Unirse a <proyecto>", which opens the join page, the place that says what joining
 * shares. The ticket is read by this Claudio (`POST /shared-projects/inspect`) to name the project and
 * the owner; while the mesh is off, or the ticket does not read, it is still opened there, where the
 * page says why.
 */

export const invitePasted = (query: string): boolean => ticketIn(query) !== null;

export function usePastedInvite(query: string, open: boolean, navigate: NavigateFunction): Command | null {
  const { t } = useTranslation('sharing');
  const ticket = open ? ticketIn(query) : null;
  const status = useMeshStatus(ticket !== null);
  const info = useQuery({
    queryKey: [...sharingKeys.all, 'inspect', ticket ?? ''],
    queryFn: () => sharingApi.inspect(ticket ?? ''),
    enabled: ticket !== null && isEnrolled(status.data),
    retry: false,
    staleTime: 60_000,
  });
  if (ticket === null) return null;
  const read = info.data;
  return {
    id: 'act:join-invite',
    group: 'actions',
    title: read ? t('palette.join', { name: read.name }) : t('palette.open'),
    hint: read ? (read.forMe ? t('palette.fromForYou', { owner: read.ownerName, role: t(`roles.${read.role}`) }) : t('palette.fromForOther', { owner: read.ownerName, name: read.inviteeName })) : t('palette.openHint'),
    icon: Link2,
    run: () => navigate(joinHref(ticket)),
  };
}
