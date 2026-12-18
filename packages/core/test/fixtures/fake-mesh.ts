import type { ClaimMessage, ClaimRefusedMessage, MeshSigner, MeshTransport, ReceivedMessage, WakeMessage } from '../../src/coordination/transport.ts';

/**
 * An in-memory mesh for the coordination tests: devices that publish to each other through a queue
 * the test drains with `flush()`, can be cut off and come back (a new session on both sides), and
 * whose wake messages are acked when the recipient's handler returns. Signatures are what the
 * transport promises: a message reaches a handler under the signer that sent it.
 */
export class FakeMesh {
  private readonly devices = new Map<string, FakeDevice>();
  private readonly queue: Array<{ to: FakeDevice; received: ReceivedMessage }> = [];

  device(signer: MeshSigner): FakeDevice {
    const device = new FakeDevice(this, signer);
    this.devices.set(signer.device, device);
    return device;
  }

  /** Drops a device, as a core that died: its handlers are gone */
  remove(device: string): void {
    this.devices.delete(device);
  }

  others(from: FakeDevice): FakeDevice[] {
    return [...this.devices.values()].filter((d) => d !== from && d.online && from.online);
  }

  enqueue(to: FakeDevice, received: ReceivedMessage): void {
    this.queue.push({ to, received });
  }

  /** Delivers everything queued, including what the deliveries send in turn */
  flush(): void {
    for (let guard = 0; this.queue.length > 0; guard++) {
      if (guard > 10_000) throw new Error('the fake mesh does not settle');
      const next = this.queue.shift();
      if (next?.to.online) next.to.deliver(next.received);
    }
  }

  /** Cuts a device off: nothing reaches it or leaves it, and no claim is freed for it */
  cut(device: string): void {
    const d = this.devices.get(device);
    if (d) d.online = false;
  }

  /** Brings it back: every pair of devices that can talk now opens a new session */
  restore(device: string): void {
    const d = this.devices.get(device);
    if (!d) return;
    d.online = true;
    for (const other of this.others(d)) {
      d.session(other.self);
      other.session(d.self);
    }
  }

  byPerson(person: string, from: FakeDevice): FakeDevice[] {
    return this.others(from).filter((d) => d.self.person === person);
  }
}

export class FakeDevice implements MeshTransport {
  online = true;
  readonly published: Array<ClaimMessage | ClaimRefusedMessage> = [];
  readonly sent: WakeMessage[] = [];
  private readonly handlers = new Set<(received: ReceivedMessage) => void>();
  private readonly sessions = new Set<(peer: { person: string; device: string }) => void>();

  constructor(
    private readonly mesh: FakeMesh,
    readonly self: MeshSigner,
  ) {}

  publish(_project: string, message: ClaimMessage | ClaimRefusedMessage): void {
    this.published.push(message);
    for (const other of this.mesh.others(this)) this.mesh.enqueue(other, { message, signer: this.self });
  }

  send(to: { person: string }, message: WakeMessage): Promise<void> {
    this.sent.push(message);
    const targets = this.mesh.byPerson(to.person, this);
    if (targets.length === 0) return Promise.reject(new Error('no device of the recipient is reachable'));
    // Acked once a recipient's handler returned: what reached its inbox
    for (const target of targets) target.deliver({ message, signer: this.self });
    return Promise.resolve();
  }

  onMessage(handler: (received: ReceivedMessage) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onSession(handler: (peer: { person: string; device: string }) => void): () => void {
    this.sessions.add(handler);
    return () => this.sessions.delete(handler);
  }

  deliver(received: ReceivedMessage): void {
    for (const handler of this.handlers) handler(received);
  }

  session(peer: MeshSigner): void {
    for (const handler of this.sessions) handler({ person: peer.person, device: peer.device });
  }
}

export const signer = (person: string, device: string): MeshSigner => ({ person, personName: person.toUpperCase(), device, deviceName: `PC-${device}` });
