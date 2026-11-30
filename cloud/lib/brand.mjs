// What people see of the AI behind Liftoff Cloud. The assistant goes by a
// Liftoff name (Pilot unless LIFTOFF_ASSISTANT_NAME says otherwise), runs
// come in two modes instead of model names (MODELS in agent.mjs), and what
// runs use is counted in tokens, Liftoff's own unit, instead of dollars.
//
// Dollars stay on the server: Anthropic budgets sessions in dollars, the
// Launch Pass is a dollar charge on Stripe, and the admin-only run records
// keep the real cost. Everything a signed-in person sees goes through here.
export const DEFAULT_ASSISTANT = 'Pilot';
// 100 tokens for each dollar of model spend: one token is one cent.
export const DEFAULT_TOKENS_PER_USD = 100;

// Letters, digits, spaces and a little punctuation, so the name is safe in
// the system prompt, a page title and a Stripe description alike.
export function assistantName(value) {
  const name = String(value || '').replace(/[^\p{L}\p{N} .'-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 24).trim();
  return name || DEFAULT_ASSISTANT;
}

export function tokensPerUsd(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TOKENS_PER_USD;
}

// Dollars of model spend → tokens (whole tokens), and back.
export const toTokens = (usd, rate) => {
  if (usd === null || usd === undefined || usd === '') return null;
  const n = Number(usd);
  return Number.isFinite(n) ? Math.round(n * rate) : null;
};
export const fromTokens = (tokens, rate) => Number(tokens) / rate;

// "5,000 tokens", "1 token".
export const tokenWord = (n) => {
  const v = Math.round(Number(n) || 0);
  return `${v.toLocaleString('en-US')} token${v === 1 ? '' : 's'}`;
};

// Errors from the AI service behind runs and help, before a person sees
// them: no provider, product or model names, and no links to its pages.
// Only for text that came from that service: the user's own code, repo
// names and Pilot's messages can mention these names for their own reasons.
const AI_NAMES = [
  // "For details, see <link>", "See <link> for more information": the whole phrase goes.
  [/(?:\bfor (?:more )?(?:details|information|info),?\s+)?(?:\b(?:see|visit|read|go to|check)\s+)?https?:\/\/[\w.-]*anthropic\.com(?:\/[^\s)]*[^\s).,;:!?])?(?:\s+for (?:more )?(?:details|information|info))?/gi, ''],
  [/\b[\w.-]*anthropic\.com(?:\/[^\s)]*[^\s).,;:!?])?/gi, 'the AI service'],
  [/\bClaude Code\b/gi, 'the AI service'],
  [/\banthropic-[a-z][\w-]*/gi, 'request'],
  [/\b(?:(?:us|eu|apac|global)\.)?anthropic\.claude-[\w.:-]+/gi, 'the model'],
  [/\bclaude-[a-z0-9][\w.-]*/gi, 'the model'],
  [/\bClaude(?:\s+\d+(?:\.\d+)?)?\s+(?:Fable|Opus|Sonnet|Haiku)(?:\s+\d+(?:\.\d+)?)?/gi, 'the model'],
  [/\b(?:Fable|Opus|Sonnet|Haiku)\s+\d+(?:\.\d+)?/gi, 'the model'],
  [/\bAnthropic(['’]s)\b/gi, 'the AI service$1'],
  [/\bAnthropic(?:\s+(?:API|Console|Platform))?\b/gi, 'the AI service'],
];
export function scrubAi(text, name = DEFAULT_ASSISTANT) {
  let s = String(text ?? '');
  for (const [re, to] of AI_NAMES) s = s.replace(re, to);
  return s
    .replace(/\b(the)\s+the AI service/gi, '$1 AI service')
    .replace(/\bClaude\b/gi, name)
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([.,;:!?)])/g, '$1')
    .replace(/([.!?])[.,;:]+/g, '$1')
    .trim();
}

// The sandbox's own account shows up in some command output: the owner in
// `ls -l`, a shell prompt, a home folder. It's the machine's name, not the
// app's or Pilot's, so people see "pilot" there. Branch and repo names that
// happen to contain the word are left alone.
export function scrubSandbox(text) {
  return String(text ?? '')
    .replace(/\/home\/claude\b/g, '/home/pilot')
    .replace(/\bclaude@/g, 'pilot@')
    .replace(/(^|[\s:])claude(?=\s+(?:claude|ubuntu|root|users|staff|wheel|nogroup)\b)/gm, '$1pilot')
    .replace(/(\s\d+\s+pilot\s+)claude\b/g, '$1pilot');
}

// An error the AI service's client threw (it has a status and headers),
// as opposed to one from GitHub, the store or Liftoff's own rules.
export const isAiError = (e) => typeof e?.status === 'number' && e?.headers !== undefined;

// One line a person can act on, for an error from the AI service.
export function aiProblem(e, name = DEFAULT_ASSISTANT) {
  const status = Number(e?.status);
  const raw = String(e?.error?.error?.message || e?.message || e || '');
  if (status === 401 || status === 403) return `${name} can’t work right now: the server’s AI key was refused.`;
  if (status === 429 || status === 529 || /overloaded|rate.?limit/i.test(raw)) return `${name} is very busy right now. Try again in a few minutes.`;
  if (/credit balance|billing|spend limit/i.test(raw)) return `${name} isn’t available right now. Try again later.`;
  return scrubAi(raw, name) || 'Something went wrong.';
}
