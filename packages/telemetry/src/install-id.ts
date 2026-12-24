import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UUID } from './patterns.ts';

/**
 * The random id error reports carry, so that ten reports of one broken installation do not read as
 * ten installations. It is not `instance.json`'s `instanceId`: that one is this server's identity to
 * every paired device, so sharing it would tie reports to a person's devices, and it could never be
 * renewed without breaking their pairings.
 */

/** `<data dir>/telemetry.json` */
export const INSTALL_ID_FILE = 'telemetry.json';

export interface InstallIdentity {
  installId: string;
  createdAt: string;
}

/** The id this installation has, or undefined when it has none yet: showing it must not create it. */
export function readInstallIdentity(dataDir: string): InstallIdentity | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(dataDir, INSTALL_ID_FILE), 'utf8')) as Partial<Record<keyof InstallIdentity, unknown>> | null;
    if (typeof parsed?.installId !== 'string' || !UUID.test(parsed.installId)) return undefined;
    return { installId: parsed.installId, createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : '' };
  } catch {
    return undefined;
  }
}

/** A new identity written whole beside its file, for the caller to move into place */
function draft(dataDir: string): { identity: InstallIdentity; tmp: string } {
  const identity: InstallIdentity = { installId: randomUUID(), createdAt: new Date().toISOString() };
  mkdirSync(dataDir, { recursive: true });
  const tmp = join(dataDir, `${INSTALL_ID_FILE}.${String(process.pid)}.${randomUUID()}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });
  return { identity, tmp };
}

/**
 * The installation's id, made on the first call. Only call it with telemetry on: an installation that
 * turned it off is never given an id. The desktop's window and its server start side by side on one
 * data dir, so the first file in place wins and the other process reads that one. A file that cannot
 * be read is replaced, unlike `instance.json`: nothing depends on this id.
 */
export function ensureInstallIdentity(dataDir: string): InstallIdentity {
  const known = readInstallIdentity(dataDir);
  if (known) return known;
  const file = join(dataDir, INSTALL_ID_FILE);
  const { identity, tmp } = draft(dataDir);
  try {
    // A link fails when the name is taken, where a rename would replace the other process's id
    linkSync(tmp, file);
    return identity;
  } catch {
    const other = readInstallIdentity(dataDir);
    if (other) return other;
    // Taken by a file nobody can read, or a filesystem without links
    renameSync(tmp, file);
    return identity;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** A new id, unlinked from every report sent before. The caller also drops what is waiting to be sent. */
export function regenerateInstallIdentity(dataDir: string): InstallIdentity {
  const { identity, tmp } = draft(dataDir);
  try {
    renameSync(tmp, join(dataDir, INSTALL_ID_FILE));
    return identity;
  } finally {
    rmSync(tmp, { force: true });
  }
}
