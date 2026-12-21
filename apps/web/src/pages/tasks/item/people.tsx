import type { WorkItemActor, WorkItemAssignee } from '@claudio/shared';
import { useTranslation } from 'react-i18next';
import { Monogram } from '@claudio/ui/components/icons';
import { PersonMark } from '@claudio/ui/components/marks';
import { useMeshStatus } from '../../../lib/api/me';
import { useMemberName } from '../../../lib/api/mesh-projects';
import { useRoleName } from '../../team/RoleAvatar';
import { usePersonName } from './hooks';

/*
 * Who a person on a work item is (docs/mesh-shared-board.md, decision X2 B): in a shared project an
 * actor, an assignee or a criterion's checker carries the member's person id whenever it is not the
 * person here, so the item page and the board name them from the shared projects' members, never as
 * "tú". An id no shared project knows (the mesh off, a member gone) is "Un miembro", still not the
 * person here.
 */

export interface PersonView {
  name: string;
  /** What a sentence calls them: "you" for the person here, the name for a member */
  label: string;
  /** The person using Claudio here */
  me: boolean;
  /** Another member's person id; null for the person here */
  person: string | null;
}

/** A person by id: the person here (no id, or their own), or another member by name */
export function usePersonView(): (person: string | null | undefined) => PersonView {
  const { t } = useTranslation('sharedWork');
  const myName = usePersonName();
  const myId = useMeshStatus().data?.identity?.person ?? null;
  const memberName = useMemberName();
  return (person) => {
    if (!person || person === myId) return { name: myName, label: t('board.you'), me: true, person: null };
    const name = memberName(person) ?? t('board.someone');
    return { name, label: name, me: false, person };
  };
}

export interface ActorView extends PersonView {
  /** The team role an agent acted as */
  role: string | null;
  kind: WorkItemActor['kind'];
}

/** Who did something: a person (the person here or a member), an agent by its role, or Claudio */
export function useActorName(): (actor: WorkItemActor) => ActorView {
  const { t } = useTranslation('workItem');
  const roleName = useRoleName();
  const view = usePersonView();
  return (actor) => {
    if (actor.kind === 'person') return { ...view(actor.person), role: null, kind: 'person' };
    const name = actor.kind === 'agent' ? (actor.role ? roleName(actor.role) : t('actor.agent')) : t('actor.system');
    return { name, label: name, me: false, person: null, role: actor.kind === 'agent' ? (actor.role ?? null) : null, kind: actor.kind };
  };
}

/** A person's round mark: the person here on their monogram, another member in their own hue (X2) */
export function PersonFace({ view, size }: { view: PersonView; size: number }) {
  return view.me || !view.person ? <Monogram name={view.name} size={size} /> : <PersonMark person={view.person} name={view.name} size={size} />;
}

/** The people among assignees, in order: the person here without an id, a member by theirs */
export const assignedPersons = (assignees: readonly WorkItemAssignee[]): Array<string | null> => assignees.flatMap((a) => (a.kind === 'person' ? [a.person ?? null] : []));

/**
 * What an `assignees` change holds: the list as `WorkItemAssignee`s, where entries written before the
 * single assignee joined it are bare person ids.
 */
export function assigneesIn(value: unknown): WorkItemAssignee[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): WorkItemAssignee[] => {
    if (typeof entry === 'string') return [{ kind: 'person', person: entry }];
    if (entry && typeof entry === 'object' && 'kind' in entry) {
      const a = entry as { kind: unknown; person?: unknown; role?: unknown };
      if (a.kind === 'role' && typeof a.role === 'string') return [{ kind: 'role', role: a.role }];
      if (a.kind === 'person') return [typeof a.person === 'string' ? { kind: 'person', person: a.person } : { kind: 'person' }];
    }
    return [];
  });
}
