import type { DatabaseSync } from 'node:sqlite';
import type { ChannelPosition } from './channel.ts';

/*
 * Where a person read a shared project's channel up to, on this device (docs/mesh-channel.md#unread):
 * one row per person and shared project in `channel_reads`. Which position follows from reading a post
 * is `readUpTo`'s to say (channel.ts); here it is only kept.
 */
export class ChannelReads {
  constructor(private readonly sql: DatabaseSync) {}

  /** The position, or null before this person first looked at the channel here */
  get(person: string | null, meshProject: string): ChannelPosition | null {
    const row = this.sql.prepare('SELECT op, at_ms, ahead FROM channel_reads WHERE person = ? AND mesh_project = ?').get(person ?? '', meshProject) as
      | { op: string | null; at_ms: number; ahead: string }
      | undefined;
    return row ? { op: row.op, atMs: row.at_ms, ahead: new Set(JSON.parse(row.ahead) as string[]) } : null;
  }

  /** The first look: the position is set where the channel ends, unless another call set it meanwhile */
  start(person: string | null, meshProject: string, position: ChannelPosition): ChannelPosition {
    this.sql
      .prepare('INSERT INTO channel_reads (person, mesh_project, op, at_ms, seen_at, ahead) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (person, mesh_project) DO NOTHING')
      .run(person ?? '', meshProject, position.op, position.atMs, new Date().toISOString(), JSON.stringify([...(position.ahead ?? [])]));
    return this.get(person, meshProject) ?? position;
  }

  /** Keeps `position`, which `readUpTo` made of the one held now */
  set(person: string | null, meshProject: string, position: ChannelPosition): void {
    this.sql
      .prepare(
        'INSERT INTO channel_reads (person, mesh_project, op, at_ms, seen_at, ahead) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (person, mesh_project) DO UPDATE SET op = excluded.op, at_ms = excluded.at_ms, seen_at = excluded.seen_at, ahead = excluded.ahead',
      )
      .run(person ?? '', meshProject, position.op, position.atMs, new Date().toISOString(), JSON.stringify([...(position.ahead ?? [])]));
  }
}
