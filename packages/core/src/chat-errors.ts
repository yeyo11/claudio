// The refusals the chat runtime and service throw, typed so a caller decides by class and status,
// never by reading the message: the OpenAI-compatible routes answer each kind with its own status.

/** A request the chat runtime refuses on purpose; `statusCode` is the HTTP answer it stands for. */
export class ChatRefusal extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 404 | 409 | 503 = 400,
  ) {
    super(message);
  }
}

/**
 * What the page asked to do about a message or a call waiting in a chat, which the agent's state no
 * longer allows: `not-running`, the call is no foreground call the turn waits on; `taken`, the agent
 * has already read the message; `unsupported`, its provider cannot. A 409 whose `code` names it.
 */
export class DeliveryRefusal extends ChatRefusal {
  constructor(
    message: string,
    readonly reason: 'not-running' | 'taken' | 'unsupported',
  ) {
    super(message, 409);
  }
}

/** The chat a call names is not one Claudio knows. */
export class ChatNotFoundError extends ChatRefusal {
  readonly code = 'chat-not-found';
  constructor(message = 'chat not found') {
    super(message, 404);
  }
}

/**
 * Every run slot (`maxConcurrentRuns`) is taken. Still a 400 for the REST API, as it always was; the
 * OpenAI routes answer it with a 429 a client retries by itself, since a slot frees within moments.
 */
export class RunSlotRefusal extends ChatRefusal {
  readonly code = 'run-slot';
  constructor(readonly limit: number) {
    super(`Concurrent run limit reached (${String(limit)})`);
  }
}

/**
 * The machine is short of memory: a chat started now could be the one the kernel kills. A 409, and
 * like a full slot it passes: what waits for room retries it rather than counting it a failure.
 */
export class MemoryRefusal extends ChatRefusal {
  readonly code = 'memory';
  constructor(message: string) {
    super(message, 409);
  }
}

/** A worker's start gave way to a person's that was refused a place a moment ago (its words start with `QUEUE_YIELD_PREFIX`). */
export class QueueYieldRefusal extends ChatRefusal {
  readonly code = 'queue-yield';
  constructor(message: string) {
    super(message, 409);
  }
}

/**
 * The chat's session is still driven by a CLI process the chat does not hold: most often its own last
 * one, stopped a moment ago and still winding down its MCP servers and background work. A second
 * process would carry the same conversation on beside it, so the start is refused; the process ends
 * within seconds, so it passes like a full slot does (the incident of 2026-12-17 in
 * docs/reports/limit-no-rotation-2026-12-17.md: taken as final, it ended a wait for good).
 */
export class SessionHeldRefusal extends ChatRefusal {
  readonly code = 'session-held';
  constructor(
    readonly sessionId: string,
    readonly holders: readonly number[],
  ) {
    super(
      `session ${sessionId} is still running in process ${holders.join(', ')}, which this chat does not track; ` +
        'a second process would carry on the same conversation beside it. Wait for it to finish, or stop it first.',
      409,
    );
  }
}

/**
 * A refusal that clears by itself within moments: a run slot, the machine's memory, a place kept for
 * a person, a session another process is still letting go of. A caller that can wait tries again;
 * anything else is a failure to report.
 */
export function isTransientRefusal(err: unknown): err is RunSlotRefusal | MemoryRefusal | QueueYieldRefusal | SessionHeldRefusal {
  return err instanceof RunSlotRefusal || err instanceof MemoryRefusal || err instanceof QueueYieldRefusal || err instanceof SessionHeldRefusal;
}
