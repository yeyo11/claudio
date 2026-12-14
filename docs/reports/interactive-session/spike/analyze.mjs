#!/usr/bin/env node
// Turns <name>.events.jsonl into the numbers of the decision doc: how far the transcript lags behind
// the hooks for the same fact, and a conversation rebuilt from hooks + transcript alone.
// Usage: node analyze.mjs <events.jsonl> [...]
import { readFileSync } from 'node:fs';

const pct = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const stats = (xs) => ({ n: xs.length, min: xs.length ? Math.min(...xs) : null, p50: pct(xs, 50), p90: pct(xs, 90), max: xs.length ? Math.max(...xs) : null });

for (const file of process.argv.slice(2)) {
  const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const hooks = rows.filter((r) => r.kind === 'hook');
  const lines = rows.filter((r) => r.kind === 'transcript');
  const content = (l) => l.line.message?.content;
  const lag = { prompt: [], toolUse: [], toolResult: [], finalText: [] };
  const used = new Set();
  for (const h of hooks) {
    const e = h.event;
    const n = e.hook_event_name;
    let match;
    if (n === 'UserPromptSubmit') {
      match = lines.find((l) => !used.has(l) && l.line.type === 'user' && typeof content(l) === 'string' && e.prompt.trim().startsWith(content(l).trim().slice(0, 30)));
      if (match) lag.prompt.push(match.t - h.t);
    } else if (n === 'PreToolUse' && e.tool_use_id) {
      match = lines.find((l) => l.line.type === 'assistant' && Array.isArray(content(l)) && content(l).some((c) => c.type === 'tool_use' && c.id === e.tool_use_id));
      if (match) lag.toolUse.push(match.t - h.t);
    } else if (n === 'PostToolUse' && e.tool_use_id) {
      match = lines.find((l) => l.line.type === 'user' && Array.isArray(content(l)) && content(l).some((c) => c.type === 'tool_result' && c.tool_use_id === e.tool_use_id));
      if (match) lag.toolResult.push(match.t - h.t);
    } else if (n === 'Stop' && e.last_assistant_message) {
      const want = e.last_assistant_message.trim().slice(0, 40);
      match = lines.find((l) => !used.has(l) && l.line.type === 'assistant' && Array.isArray(content(l)) && content(l).some((c) => c.type === 'text' && c.text.trim().startsWith(want)));
      if (match) lag.finalText.push(match.t - h.t);
    }
    if (match) used.add(match);
  }
  // The conversation as Claudio would draw it, from the transcript's user/assistant lines only
  const convo = [];
  for (const l of lines) {
    const c = content(l);
    if (l.line.type === 'user' && typeof c === 'string') convo.push(`user: ${c.slice(0, 70)}`);
    else if (l.line.type === 'user' && Array.isArray(c)) for (const x of c) if (x.type === 'tool_result') convo.push(`  tool_result ${x.tool_use_id?.slice(-6)}: ${JSON.stringify(x.content).slice(0, 60)}`);
    if (l.line.type === 'assistant' && Array.isArray(c)) for (const x of c) {
      if (x.type === 'text') convo.push(`assistant: ${x.text.slice(0, 70)}`);
      if (x.type === 'thinking') convo.push(`  thinking (${(x.thinking ?? '').length} chars)`);
      if (x.type === 'tool_use') convo.push(`  tool_use ${x.name} ${x.id.slice(-6)} ${JSON.stringify(x.input).slice(0, 60)}`);
    }
  }
  const counts = {};
  for (const h of hooks) counts[h.event.hook_event_name] = (counts[h.event.hook_event_name] ?? 0) + 1;
  const lineTypes = {};
  for (const l of lines) lineTypes[l.line.type] = (lineTypes[l.line.type] ?? 0) + 1;
  const md = hooks.filter((h) => h.event.hook_event_name === 'MessageDisplay');
  const summary = rows.find((r) => r.kind === 'summary');
  const cost = lines.filter((l) => l.line.type === 'cost-state').pop()?.line.totalCostUSD ?? null;
  console.log(JSON.stringify({ file, lagMs: Object.fromEntries(Object.entries(lag).map(([k, v]) => [k, stats(v)])), hookCounts: counts, transcriptLineTypes: lineTypes, messageDisplayCalls: md.length, ptyBytesDrainedNotRead: summary?.ptyBytes, costUSD: cost }, null, 2));
  console.log(convo.join('\n'));
}
