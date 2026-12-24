/**
 * What must never leave a machine, one of each kind the plan lists. `marks` are the pieces that would
 * give it away on their own; none is a word of Claudio's own messages, which the canary test checks,
 * and none is short hex, which the random id of an event can spell by chance.
 */
export interface Canary {
  kind: string;
  text: string;
  marks: readonly string[];
}

export const CANARIES: readonly Canary[] = [
  { kind: 'home path', text: '/home/zoraida/clientes/quillberg/src/index.ts', marks: ['zoraida', 'clientes', 'quillberg'] },
  { kind: 'path with a space', text: '/Users/zoraida vexley/quillberg notes/plan.md', marks: ['zoraida', 'vexley', 'quillberg', 'notes/'] },
  { kind: 'Windows path', text: 'C:\\Users\\zoraida\\quillberg', marks: ['zoraida', 'quillberg'] },
  { kind: 'short home path', text: '~/quillberg', marks: ['quillberg'] },
  { kind: 'user name', text: 'zoraida', marks: ['zoraida'] },
  { kind: 'email', text: 'zoraida.vexley@quillberg.example', marks: ['zoraida', 'vexley', 'quillberg'] },
  { kind: 'Anthropic token', text: 'sk-ant-api03-Zq8Xw2Lm9Tk4', marks: ['Zq8Xw2Lm9Tk4', 'api03'] },
  { kind: 'GitHub token', text: 'ghp_Zq8Xw2Lm9Tk4Rv7Bn3Hc6Yd1Fg5Js0Pa2We', marks: ['Zq8Xw2'] },
  { kind: 'token without a prefix', text: 'Zq8Xw2Lm9Tk4Rv7Bn3Hc6Yd1', marks: ['Zq8Xw2'] },
  { kind: 'repository', text: 'quillberg-billing', marks: ['quillberg'] },
  { kind: 'branch', text: 'feature/quillberg-invoices', marks: ['quillberg'] },
  { kind: 'hostname', text: 'vexley-thinkpad.quillberg.lan', marks: ['vexley', 'thinkpad', 'quillberg'] },
  { kind: 'IPv4', text: '192.168.47.203', marks: ['192.168', '47.203'] },
  { kind: 'IPv6', text: 'fe80::8c1a:2bff:fe47:d203', marks: ['fe80:', '2bff:fe47', ':d203'] },
  { kind: 'URL', text: 'https://quillberg.example/zoraida?session=Zq8Xw2', marks: ['quillberg', 'zoraida', 'Zq8Xw2'] },
  { kind: 'phone number', text: '+34 687 392 815', marks: ['687 392', '392 815'] },
  { kind: 'prompt', text: 'Rewrite the heartbreaking letter to my grandmother about the hospital', marks: ['Rewrite', 'heartbreaking', 'grandmother', 'hospital'] },
  { kind: 'prompt in Spanish', text: 'Corrige la contraseña del médico de Zoraida', marks: ['Corrige', 'contrase', 'médico', 'Zoraida'] },
  { kind: 'title in another script', text: '修复奎尔伯格的发票', marks: ['修复', '发票'] },
  { kind: 'JSON', text: '{"prompt":"quillberg","cwd":"/srv/zoraida"}', marks: ['quillberg', 'zoraida'] },
];

/** The marks of `canary` that `output` still holds, whatever their case */
export function leaked(output: string, canary: Canary): string[] {
  const text = output.toLowerCase();
  return canary.marks.filter((mark) => text.includes(mark.toLowerCase()));
}

/** A small seeded generator, so a failure names the seed that repeats it */
export function random(seed: number): { next: () => number; pick: <T>(list: readonly T[]) => T } {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, pick: (list) => list[Math.floor(next() * list.length)]! };
}
