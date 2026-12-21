import type { RemoteAgentEnd } from '@claudio/shared';

/*
 * Messages between agents of different devices or people (docs/mesh-coordination.md,
 * docs/mesh-agent-card.md). A received one reaches the transcript as a user line in Claudio's fenced
 * envelope, under the message's id; a sent one is this chat's `mesh_send` call. Who sent or received
 * either is never read from the text: the page hands it over from Claudio's own records (the chat's
 * inbox and outbox), keyed by the message's id. Pure, so what a line turns into is unit tested.
 */

/** The envelope's first words, as `packages/core/src/coordination/envelope.ts` writes them */
export const MESH_MESSAGE_PREFIX = 'Message from another agent, delivered by Claudio.';

/** The tool a chat sends another agent a message with, on Claudio's own MCP server */
export const MESH_SEND_TOOL = 'mcp__claudio__mesh_send';

/** A fence of three or more backticks, its info string, the one line of JSON, and the same fence */
const FENCED_BODY = /\n(`{3,})json[^\n]*\n([^\n]*)\n\1(?:\n|$)/;

/**
 * The sender's words inside a received envelope, or null when the line is not one. Only the words:
 * the header around them is Claudio's for the model, and who sent them comes from the record.
 */
export function readMeshEnvelope(text: string): { body: string } | null {
  if (!text.trimStart().startsWith(MESH_MESSAGE_PREFIX)) return null;
  const fenced = FENCED_BODY.exec(text);
  if (!fenced?.[2]) return { body: '' };
  try {
    const value = JSON.parse(fenced[2]) as { text?: unknown };
    return { body: typeof value.text === 'string' ? value.text : '' };
  } catch {
    return { body: '' };
  }
}

/** What one `mesh_send` call asked for, and the id it answered (null while it runs, or when it failed) */
export interface MeshSentCall {
  to: string;
  toChat: string | null;
  text: string;
  id: string | null;
  failed: boolean;
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** The call's input and its result's `{ id, acked }`, read without trusting either's shape */
export function meshSentOf(input: unknown, result: { content: string; isError: boolean } | null): MeshSentCall {
  const args = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  let id: string | null = null;
  if (result && !result.isError) {
    const match = /"id"\s*:\s*"([^"]+)"/.exec(result.content);
    id = match?.[1] ?? null;
  }
  return { to: str(args.to) ?? '', toChat: str(args.toChat), text: str(args.text) ?? '', id, failed: result?.isError === true };
}

/**
 * Who a sent message is for: the outbox's name once its row exists, else the project's member the
 * call's `to` (a person id) names, so the card reads "Ana" from the moment the call runs. Null when
 * neither knows the person.
 */
export function recipientName(view: Pick<MeshSentView, 'to'> | null, to: string, member: ((person: string) => string | null) | undefined): string | null {
  return view?.to.name || (to ? (member?.(to) ?? null) : null);
}

/** Where a message this chat sent stands, as the outbox and the recipient's presence say (10.3 A, 10.4 B) */
export type MeshDeliveryState = 'queued' | 'sent' | 'delivered';

export interface MeshSentView {
  to: { person: string; name: string };
  state: MeshDeliveryState;
  /** The recipient's devices that are off, when none of theirs is on */
  offline: Array<{ device: string; name: string }>;
}

/** A received message as Claudio recorded it: the sender as the mesh established it, and the words */
export interface MeshReceivedView {
  from: RemoteAgentEnd;
  text: string;
}

/**
 * The delivery word's parts: `delivered` is one word ("Delivered"), a message whose recipient has no
 * device on waits ("Queued · PC-Ana off"), and one the log does not hold yet is only "Queued". Waking
 * the agent is not told apart from delivering (decision 10.4 B).
 */
export function deliveryWords(view: MeshSentView): { tone: 'ok' | 'neutral'; key: 'delivered' | 'queued' | 'queuedOff'; device: string | null } {
  if (view.state === 'delivered') return { tone: 'ok', key: 'delivered', device: null };
  const off = view.state === 'sent' ? view.offline[0]?.name ?? null : null;
  return { tone: 'neutral', key: off ? 'queuedOff' : 'queued', device: off };
}
