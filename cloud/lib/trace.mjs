// Pilot's runs as traces, for Cloudflare's Agents view: one trace per turn,
// with a span for the turn (invoke_agent), each model request (chat) and each
// tool call (execute_tool), in OpenTelemetry's GenAI names. Runs happen at
// Anthropic, so the spans are built from the session's events as they arrive.
//
// Times, token counts, model and tool names, outcomes: nothing else. Messages,
// commands, tool arguments and results, app names and people stay out, since
// they hold people's code and sometimes their keys. That's Cloudflare's
// "Metadata only" choice (developers.cloudflare.com/agent-setup/tracing.md).
//
// Off unless LIFTOFF_TRACE_URL is set, which only the Cloudflare setup does
// (cloudflare/worker.mjs passes the spans on). A trace that can't be sent is
// dropped; tracing never holds up or fails a run.
import crypto from 'node:crypto';

const SEND_MS = 2000;
const MAX_QUEUE = 1000;

const sha = (s, n) => crypto.createHash('sha256').update(s).digest('hex').slice(0, n);
const nano = (at) => `${Math.max(0, Date.parse(at) || Date.now())}000000`;
const count = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

function attributes(o) {
  return Object.entries(o)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([key, v]) => ({ key, value: typeof v === 'number' ? { intValue: String(Math.round(v)) } : { stringValue: String(v).slice(0, 200) } }));
}

// Cached tokens count as input too, as OpenTelemetry has it.
const tokens = (u = {}) => ({
  'gen_ai.usage.input_tokens': count(u.input_tokens) + count(u.cache_read_input_tokens) + count(u.cache_creation_input_tokens),
  'gen_ai.usage.output_tokens': count(u.output_tokens),
  'gen_ai.usage.cache_read.input_tokens': count(u.cache_read_input_tokens),
  'gen_ai.usage.cache_creation.input_tokens': count(u.cache_creation_input_tokens),
});

export class Tracer {
  constructor(config, { token = null, fetch = globalThis.fetch, sendMs = SEND_MS } = {}) {
    this.url = config.traceUrl || null;
    this.agent = config.assistant;
    Object.assign(this, { token, fetch, sendMs });
    this.open = new Map(); // run id → { models, tools } started and not finished
    this.queue = [];
    this.timer = null;
    this.warned = false;
  }

  get on() {
    return !!this.url;
  }

  // One session event of a run (lib/runs.mjs onEvent). The turn it belongs to
  // is kept on the run (run.turn), so a restart carries on the same trace.
  event(run, ev, at) {
    if (!this.on) return;
    try {
      this.read(run, ev, at);
    } catch (e) {
      this.warn(e);
    }
  }

  read(run, ev, at) {
    const over = ev.type === 'session.status_terminated' || (ev.type === 'session.status_idle' && ev.stop_reason?.type !== 'requires_action');
    if (!run.turn) {
      if (over || !/^(user\.message|agent\.|span\.|session\.status_running)/.test(ev.type)) return;
      run.turn = { id: ev.id || at, at };
    }
    if (!this.open.has(run.id)) this.open.set(run.id, { models: new Map(), tools: new Map() });
    const { models, tools } = this.open.get(run.id);
    switch (ev.type) {
      case 'span.model_request_start':
        models.set(ev.id, at);
        break;
      case 'span.model_request_end': {
        const from = models.get(ev.model_request_start_id) || at;
        models.delete(ev.model_request_start_id);
        this.span(run, 'chat', { id: ev.id, name: `chat ${run.model}`, from, to: at, error: ev.is_error, more: { 'gen_ai.response.model': run.model, ...tokens(ev.model_usage) } });
        break;
      }
      case 'agent.tool_use':
      case 'agent.custom_tool_use':
      case 'agent.mcp_tool_use':
        tools.set(ev.id, { name: ev.name, at });
        break;
      case 'agent.tool_result':
      case 'agent.mcp_tool_result':
      case 'user.custom_tool_result': {
        const id = ev.tool_use_id || ev.custom_tool_use_id || ev.mcp_tool_use_id;
        const t = tools.get(id);
        if (!t) break;
        tools.delete(id);
        this.span(run, 'execute_tool', { id, name: `execute_tool ${t.name}`, from: t.at, to: at, error: ev.is_error, more: { 'gen_ai.tool.name': t.name, 'gen_ai.tool.call.id': id } });
        break;
      }
      default:
        break;
    }
    if (!over) return;
    const why = ev.stop_reason?.type || 'terminated';
    this.span(run, 'invoke_agent', { name: `invoke_agent ${this.agent}`, from: run.turn.at, to: at, error: !['end_turn', 'budget_reached'].includes(why), more: { 'gen_ai.response.finish_reasons': why, 'liftoff.mode': run.tier, 'liftoff.kind': run.checkup ? 'check-up' : run.fix ? 'fix' : 'launch', 'liftoff.steps': (run.steps || []).join(',') } });
    this.open.delete(run.id);
    run.turn = null;
  }

  // The turn's own span has no id: its children name it as their parent.
  span(run, operation, { id = null, name, from, to, error, more }) {
    const turn = `${run.id}:${run.turn.id}`;
    this.push({
      traceId: sha(turn, 32),
      spanId: sha(id ? `${turn}:${id}` : `${turn}:turn`, 16),
      ...(id ? { parentSpanId: sha(`${turn}:turn`, 16) } : {}),
      name,
      from,
      to,
      error,
      attributes: { 'gen_ai.operation.name': operation, 'gen_ai.agent.name': this.agent, 'gen_ai.agent.id': 'pilot', 'gen_ai.conversation.id': run.id, 'gen_ai.provider.name': 'anthropic', 'gen_ai.request.model': run.model, ...more },
    });
  }

  // One answer from the help chat (lib/help.mjs): a turn with one model request (a message it acts on has two).
  help({ model, usage, from, to = new Date().toISOString(), error = false }) {
    if (!this.on) return;
    const traceId = crypto.randomBytes(16).toString('hex');
    const parentSpanId = crypto.randomBytes(8).toString('hex');
    const base = { 'gen_ai.agent.name': 'Assistant cofounder', 'gen_ai.agent.id': 'help', 'gen_ai.provider.name': 'anthropic', 'gen_ai.request.model': model };
    this.push({ traceId, spanId: crypto.randomBytes(8).toString('hex'), parentSpanId, name: `chat ${model}`, from, to, error, attributes: { 'gen_ai.operation.name': 'chat', ...base, 'gen_ai.response.model': model, ...tokens(usage) } });
    this.push({ traceId, spanId: parentSpanId, name: 'invoke_agent Assistant cofounder', from, to, error, attributes: { 'gen_ai.operation.name': 'invoke_agent', ...base } });
  }

  push({ from, to, error, attributes: a, ...ids }) {
    if (this.queue.length >= MAX_QUEUE) this.queue.shift();
    this.queue.push({ ...ids, kind: 1, startTimeUnixNano: nano(from), endTimeUnixNano: nano(to), attributes: attributes(a), status: { code: error ? 2 : 1 } });
    this.timer ||= setTimeout(() => this.flush(), this.sendMs);
    this.timer.unref?.();
  }

  async flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.on || !this.queue.length) return;
    const spans = this.queue.splice(0);
    const body = JSON.stringify({ resourceSpans: [{ resource: { attributes: attributes({ 'service.name': 'liftoff-cloud' }) }, scopeSpans: [{ scope: { name: 'liftoff' }, spans }] }] });
    try {
      const res = await this.fetch(this.url, { method: 'POST', body, headers: { 'content-type': 'application/json', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) }, signal: AbortSignal.timeout(10_000) });
      await res.arrayBuffer();
      if (!res.ok) throw new Error(`the trace gateway answered ${res.status}`);
    } catch (e) {
      this.warn(e);
    }
  }

  warn(e) {
    if (!this.warned) console.warn(`[liftoff-cloud] Tracing: ${e.message}. Runs carry on without it.`);
    this.warned = true;
  }
}
