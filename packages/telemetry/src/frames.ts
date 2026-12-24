/** What a file that is not Claudio's own is called: its name can hold a home, a user or a project */
export const EXTERNAL = '<external>';

/** Node's own modules, such as `node:internal/process/task_queues` */
const NODE_INTERNAL = /^node:[a-z_]+(?:\/[a-z_]+)*$/;

/**
 * The files Claudio ships, relative to where it is installed: a bundle or a web chunk, a module of a
 * dependency staged beside it, or a source file in a checkout. The folders are named rather than
 * free, so a person's folder that ended up inside the install directory is not one of them.
 */
const SHIPPED = [
  /^(?:(?:app\.asar|dist|assets)\/){0,3}[\w@.-]{1,100}\.[mc]?js$/,
  /^(?:(?:app\.asar|dist)\/){0,2}node_modules\/node-pty\/(?:[\w-]+\/){0,3}[\w.-]{1,60}\.js$/,
  /^(?:packages\/(?:accounts|chat-ui|core|mcp|shared|telemetry|ui)|apps\/(?:api|desktop|web))\/src\/(?:[\w-]+\/){0,5}[\w.-]{1,80}\.tsx?$/,
  // The mesh daemon's panic: its own sources, or a dependency's by name and version
  /^crates\/(?:claudio-mesh|[a-z][a-z0-9_-]{0,40}-\d+\.\d+\.\d+)\/src\/(?:[\w-]+\/){0,5}[\w-]{1,60}\.rs$/,
];

const shipped = (path: string): string | undefined => (!path.includes('..') && SHIPPED.some((shape) => shape.test(path)) ? `app:///${path}` : undefined);

/**
 * A file of Claudio's own as `app:///<path>`, the name its source map is uploaded under, or undefined
 * for any other file. `roots` are where this process's files are: a directory, or the web's origin.
 * An `app:///` name is accepted as it is, because the server reads events another process rebuilt.
 */
export function appFile(file: string, roots: readonly string[]): string | undefined {
  // In a message a file is followed by its position (`index.js:1:2204`)
  const plain = file.replace(/[?#].*$/, '').replace(/(?::\d+){1,2}$/, '');
  if (plain.startsWith('app:///')) return shipped(plain.slice('app:///'.length));
  const path = plain.startsWith('file://') ? decoded(plain.slice('file://'.length)) : plain;
  for (const root of roots) {
    const base = root.replace(/[\\/]+$/, '');
    // An empty root would make every absolute path Claudio's own
    if (base !== '' && path.startsWith(`${base}/`)) return shipped(path.slice(base.length + 1));
  }
  return undefined;
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export const frameFile = (file: string, roots: readonly string[]): string => (NODE_INTERNAL.test(file) ? file : (appFile(file, roots) ?? EXTERNAL));
