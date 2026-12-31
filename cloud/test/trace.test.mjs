// Pilot's runs as traces (lib/trace.mjs): what goes out, and what never does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tracer } from '../lib/trace.mjs';

const run = () => ({ id: 'r_abc123', uid: 'u_secret', slug: 'my-secret-app', model: 'claude-sonnet-5-5', tier: 'cruise', steps: ['payments'] });
const at = (s) => `2026-12-31T10:00:${String(s).padStart(2, '0')}.000Z`;
const EVENTS = [
  { type: 'user.message', id: 'e1', content: [{ type: 'text', text: 'PRIVATE brief' }] },
  { type: 'span.model_request_start', id: 'm1' },
  { type: 'span.model_request_end', id: 'm2', model_request_start_id: 'm1', is_error: false, model_usage: { input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 5, output_tokens: 7 } },
  { type: 'agent.message', id: 'e2', content: [{ type: 'text', text: 'PRIVATE words' }] },
  { type: 'agent.tool_use', id: 't1', name: 'bash', input: { command: 'echo PRIVATE sk_live_123' } },
  { type: 'agent.tool_result', id: 't2', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: 'PRIVATE output' }] },
  { type: 'session.status_idle', id: 's0', stop_reason: { type: 'requires_action' } },
  { type: 'agent.custom_tool_use', id: 'c1', name: 'liftoff_verify', input: { only: ['PRIVATE'] } },
  { type: 'user.custom_tool_result', id: 'c2', custom_tool_use_id: 'c1', is_error: false },
  { type: 'session.status_idle', id: 's1', stop_reason: { type: 'end_turn' } },
];

function tracer({ status = 204 } = {}) {
  const sent = [];
  const t = new Tracer({ traceUrl: 'http://traces.test/v1/traces', assistant: 'Pilot' }, { token: 'tok', sendMs: 60_000, fetch: async (url, init) => (sent.push({ url, init }), new Response(null, { status })) });
  t.warn = (e) => sent.push(e);
  return { t, sent, spans: () => sent.flatMap((s) => (s.init ? JSON.parse(s.init.body).resourceSpans[0].scopeSpans[0].spans : [])) };
}
const attr = (span, key) => {
  const v = span.attributes.find((a) => a.key === key)?.value;
  return v?.stringValue ?? (v ? Number(v.intValue) : undefined);
};

test('a turn becomes one trace: the turn, its model request and its tools, with no content', async () => {
  const { t, sent, spans } = tracer();
  const r = run();
  EVENTS.forEach((ev, i) => t.event(r, ev, at(i)));
  await t.flush();
  const all = spans();
  assert.deepEqual(all.map((s) => [attr(s, 'gen_ai.operation.name'), s.name]), [['chat', 'chat claude-sonnet-5-5'], ['execute_tool', 'execute_tool bash'], ['execute_tool', 'execute_tool liftoff_verify'], ['invoke_agent', 'invoke_agent Pilot']]);
  const [chat, bash, , turn] = all;
  assert.equal(new Set(all.map((s) => s.traceId)).size, 1);
  assert.match(turn.traceId, /^[a-f0-9]{32}$/);
  assert.equal(turn.parentSpanId, undefined);
  assert.ok(all.slice(0, 3).every((s) => s.parentSpanId === turn.spanId));
  assert.ok(all.every((s) => attr(s, 'gen_ai.agent.name') === 'Pilot' && attr(s, 'gen_ai.conversation.id') === 'r_abc123'));
  assert.equal(attr(chat, 'gen_ai.usage.input_tokens'), 105);
  assert.equal(attr(chat, 'gen_ai.usage.output_tokens'), 7);
  assert.equal(BigInt(chat.endTimeUnixNano) - BigInt(chat.startTimeUnixNano), 1_000_000_000n);
  assert.equal(bash.status.code, 2);
  assert.equal(turn.startTimeUnixNano, `${Date.parse(at(0))}000000`);
  assert.equal(sent[0].init.headers.authorization, 'Bearer tok');
  assert.doesNotMatch(sent[0].init.body, /PRIVATE|sk_live|my-secret-app|u_secret/);
  assert.equal(r.turn, null);
});

test('a restart in the middle of a turn carries on the same trace', async () => {
  const a = tracer();
  const r = run();
  EVENTS.slice(0, 3).forEach((ev, i) => a.t.event(r, ev, at(i)));
  await a.t.flush();
  const b = tracer();
  const saved = JSON.parse(JSON.stringify(r)); // read back from the run's file
  EVENTS.slice(3).forEach((ev, i) => b.t.event(saved, ev, at(i + 3)));
  await b.t.flush();
  assert.equal(b.spans().at(-1).traceId, a.spans()[0].traceId);
  assert.equal(b.spans().at(-1).spanId, a.spans()[0].parentSpanId);
});

test('off without an address, and a refusal never reaches the run', async () => {
  const off = new Tracer({ traceUrl: null, assistant: 'Pilot' }, { fetch: () => assert.fail('sent') });
  const r = run();
  EVENTS.forEach((ev) => off.event(r, ev, at(1)));
  off.help({ model: 'm' });
  await off.flush();
  assert.equal(r.turn, undefined);

  const { t, sent } = tracer({ status: 502 });
  t.help({ model: 'claude-haiku-5-5', usage: { input_tokens: 3, output_tokens: 4 }, from: at(1), to: at(2) });
  await t.flush();
  assert.equal(sent.length, 2, 'sent once, then a warning');
  t.event(r, null, at(1)); // even a broken event
});
