import { availableParallelism, freemem, loadavg, totalmem } from 'node:os';
import { errorMessage } from '@claudio/shared';
import type { MeshCapacityReading } from './protocol.ts';

/*
 * What this device can take on (plan §7.5, "Resources"): a reading of its CPUs, load, memory and
 * free run slots, reported to the daemon, which sends it to the person's other devices with the
 * presence heartbeat (`presence.list` shows each one's latest as `capacity`). Only the person's own
 * devices see it: it rides their admitted sessions and nothing else.
 */

/** The runs this core lets run at once, and those running now */
export interface RunSlots {
  slots: number;
  active: number;
}

export function readCapacity(runs: RunSlots): MeshCapacityReading {
  const clamp = (n: number): number => Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));
  const total = totalmem();
  return {
    cpus: Math.max(1, availableParallelism()),
    load1: Math.max(0, loadavg()[0] ?? 0),
    memTotalBytes: total,
    memAvailableBytes: Math.min(total, freemem()),
    runSlots: clamp(runs.slots),
    runsActive: clamp(runs.active),
  };
}

export interface CapacityReporterOptions {
  /** Sends a reading to the daemon (`MeshService.reportCapacity`) */
  report(reading: MeshCapacityReading): Promise<unknown>;
  /** The core's run slots, read at each report */
  runs(): RunSlots;
  /** 5 s by default: the heartbeat carries a change within a second of it */
  intervalMs?: number;
  /** The reading; `readCapacity` by default (a test hands its own) */
  read?(runs: RunSlots): MeshCapacityReading;
  log?(message: string): void;
}

/** Reports this device's capacity now and then while started; a failed report waits for the next */
export class CapacityReporter {
  private timer: NodeJS.Timeout | null = null;
  private failing = false;

  constructor(private readonly opts: CapacityReporterOptions) {}

  start(): void {
    if (this.timer) return;
    void this.reportNow();
    this.timer = setInterval(() => void this.reportNow(), this.opts.intervalMs ?? 5_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One report now: after a run starts or ends, so the other devices see it at the next heartbeat */
  async reportNow(): Promise<void> {
    const reading = (this.opts.read ?? readCapacity)(this.opts.runs());
    try {
      await this.opts.report(reading);
      this.failing = false;
    } catch (error) {
      // The mesh may be stopped or restarting: said once, not at every tick
      if (!this.failing) this.opts.log?.(`mesh capacity: not reported: ${errorMessage(error)}`);
      this.failing = true;
    }
  }
}
