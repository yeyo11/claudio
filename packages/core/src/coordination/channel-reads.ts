import type { DatabaseSync } from 'node:sqlite';
import { compareNodes, type ChannelPosition } from './channel.ts';

/*
 * Where a person read a shared project's channel up to, on this device (docs/mesh-channel.md#unread):
 * one row per person and shared project in `channel_reads`. The position only moves forward, in the
 * log's order (clock, then op id), so a late post with an old clock never moves it back.
 */
export class ChannelReads {
  constructor(private readonly sql: DatabaseSync) {}

  /** The position, or null before this person first looked at the channel here */
  get(person: string | null, meshProject: string): ChannelPosition | null {
    const row = this.sql.prepare('SELECT op, at_ms FROM channel_reads WHERE person = ? AND mesh_project = ?').get(person ?? '', meshProject) as
      | { op: string | null; at_ms: number }
      | undefined;
    return row ? { op: row.op, atMs: row.at_ms } : null;
  }

  /** The first look: the position is set where the channel ends, unless another call set it meanwhile */
  start(person: string | null, meshProject: string, position: ChannelPosition): ChannelPosition {
    this.sql
      .prepare('INSERT INTO channel_reads (person, mesh_project, op, at_ms, seen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (person, mesh_project) DO NOTHING')
      .run(person ?? '', meshProject, position.op, position.atMs, new Date().toISOString());
    return this.get(person, meshProject) ?? position;
  }

  /** Moves the position to `position` when it is further on; answers where it stands */
  advance(person: string | null, meshProject: string, position: ChannelPosition & { op: string }): ChannelPosition {
    const current = this.get(person, meshProject);
    if (current && current.op !== null && compareNodes({ atMs: position.atMs, op: position.op }, { atMs: current.atMs, op: current.op }) <= 0) return current;
    this.sql
      .prepare(
        'INSERT INTO channel_reads (person, mesh_project, op, at_ms, seen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (person, mesh_project) DO UPDATE SET op = excluded.op, at_ms = excluded.at_ms, seen_at = excluded.seen_at',
      )
      .run(person ?? '', meshProject, position.op, position.atMs, new Date().toISOString());
    return position;
  }
}
