// What the assistant cofounder (lib/help.mjs) can do in Liftoff for someone.
// This list is the whole of it: the model picks one of these by name, and
// anything not here can't happen, whatever it was told or read. On purpose
// nothing here changes code, starts or answers a run, or checks an app
// (scan, Verify, the browser tests, reports, watching). Nor does it touch
// keys, payments, deleting an app or the account. test/help-actions.test.mjs
// holds this file to that, down to what it imports.
//
// Each action is something the person could click on a page, done to their
// own records with the same rules. Two kinds:
//   - done at once, and one tap puts it back (`undo`): ticks, to-dos, "Does
//     this apply?", the theme, the weekly digest;
//   - asked first (`ask`): what can't be put back as it was, says where
//     Liftoff looks or raises what runs use. The model only proposes it. It
//     happens when the person presses the button, which calls perform() here.
import { CHECKLIST, PAPERWORK_SHORT, checklistFor } from '../../lib/catalog.mjs';
import { FEATURES, FEATURE_IDS, featuresOf } from '../../lib/profile.mjs';
import { addTask, removeTask, setAudience, setCheck, setConfig, setFeature, setTaskDone, CONFIG_KEYS } from '../../lib/state.mjs';
import { TIERS, modelFor, tierOf } from './agent.mjs';
import { HttpError } from './http.mjs';
import { isSlug } from './store.mjs';
import { provableFor, setLiveUrl, validateLiveUrl, validateSetting } from './tools.mjs';

const no = (why, status = 400) => { throw new HttpError(status, why); };
const clip = (s, n = 90) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const flag = (v, name) => (typeof v === 'boolean' ? v : no(`${name} is true or false.`));
const taskName = (t) => `“${clip((t.key && PAPERWORK_SHORT[t.key]) || t.title)}”`;
const PLACES = {
  overview: '#', add: '#!add', accounts: '#accounts', 'account-settings': '#!settings',
  launch: '', checks: '/checks', report: '/report', live: '/live', plan: '/plan', 'app-settings': '/settings',
};
const PLACE_WORD = { overview: 'the Overview', add: 'Add an app', accounts: 'Accounts', 'account-settings': 'Account settings', launch: 'Launch', checks: 'Checks', report: 'Report', live: 'Live', plan: 'Plan', 'app-settings': 'Settings' };

// The person's own app. The slug is looked up under their id, so no answer
// can reach someone else's.
function appOf(ctx, uid, input) {
  const state = isSlug(input.app) ? ctx.store.loadApp(uid, input.app) : null;
  return state || no('No such app. Use an app address from the page details.', 404);
}
const save = (ctx, uid, state, fn) => ctx.store.updateApp(uid, state.slug, fn);
const taskOf = (state, id) => state.tasks.find((t) => t.id === id) || no('That to-do isn’t on the list any more.', 404);

function checkOf(ctx, uid, state, id) {
  const item = CHECKLIST.find((c) => c.id === id);
  if (!item || !state.checklist?.[id] || !checklistFor(state.platforms, featuresOf(state)).some((c) => c.id === id)) no('That check isn’t part of this app’s launch.', 404);
  // What Liftoff proves, only Verify or the code scan ticks (lib/verify.mjs canProve).
  if (provableFor(ctx, uid, state)(id)) no(`Liftoff proves “${item.title}” itself, so nobody can tick it by hand. It turns green when the person presses Verify on the Checks tab, or Rescan after a fix in the code.`);
  return item;
}

const APP = { type: 'string', description: 'The app, by its address in the page details (like "myapp" from #myapp).' };
const tool = (description, properties, run, more = {}) => ({ description, properties, run, ...more });

// run(ctx, uid, input) checks everything and returns { label, ask, did, undo,
// go(), theme } without changing anything; `go` then does it.
const ACTIONS = {
  mark_todo: tool('Tick a to-do under Needs you, or untick it. Use it when the person says they did it.', {
    app: APP, id: { type: 'string', description: 'The to-do’s id from the page details.' }, done: { type: 'boolean' },
  }, (ctx, uid, input) => {
    const state = appOf(ctx, uid, input);
    const done = flag(input.done, 'done');
    const t = taskOf(state, input.id);
    if (!!t.done === done) return { already: `${taskName(t)} is already ${done ? 'done' : 'open'}.` };
    return {
      did: `${done ? 'Marked' : 'Reopened'} ${taskName(t)}${done ? ' done' : ''}`,
      undo: { tool: 'mark_todo', input: { app: state.slug, id: t.id, done: !done } },
      go: () => save(ctx, uid, state, (s) => setTaskDone(s, t.id, done)),
    };
  }),

  mark_check: tool('Tick or untick an item on Your own checklist (checks Liftoff can’t prove). Checks Liftoff proves itself are refused.', {
    app: APP, id: { type: 'string', description: 'The check’s id from the page details.' }, done: { type: 'boolean' },
  }, (ctx, uid, input) => {
    const state = appOf(ctx, uid, input);
    const done = flag(input.done, 'done');
    const item = checkOf(ctx, uid, state, input.id);
    if (!!state.checklist[item.id].done === done) return { already: `“${clip(item.title)}” is already ${done ? 'ticked' : 'open'}.` };
    return {
      did: `${done ? 'Ticked' : 'Unticked'} “${clip(item.title)}” on your own checklist`,
      undo: { tool: 'mark_check', input: { app: state.slug, id: item.id, done: !done } },
      go: () => save(ctx, uid, state, (s) => setCheck(s, item.id, done, 'you')),
    };
  }),

  add_todo: tool('Add a to-do to an app’s Needs you list.', {
    app: APP, title: { type: 'string', description: 'What to do, in a few plain words.' }, blocks_release: { type: 'boolean', description: 'true only if the person says it must happen before launch.' },
  }, (ctx, uid, input) => {
    const state = appOf(ctx, uid, input);
    const title = String(input.title ?? '').replace(/\s+/g, ' ').trim();
    if (!title) no('A to-do needs a title.');
    if (title.length > 200) no('Keep a to-do under 200 characters.');
    if (state.tasks.some((t) => !t.done && t.title === title)) return { already: `“${clip(title)}” is already on the list.` };
    const act = {
      did: `Added “${clip(title)}” to ${clip(state.name, 40)}’s to-dos`,
      go: () => save(ctx, uid, state, (s) => {
        const t = addTask(s, title, { blocksRelease: input.blocks_release === true });
        act.undo = { tool: 'remove_todo', input: { app: state.slug, id: t.id } };
      }),
    };
    return act;
  }, { optional: ['blocks_release'] }),

  remove_todo: tool('Remove a to-do for good. The person confirms it. To say one is done, use mark_todo instead.', {
    app: APP, id: { type: 'string', description: 'The to-do’s id from the page details.' },
  }, (ctx, uid, input) => {
    const state = appOf(ctx, uid, input);
    const t = taskOf(state, input.id);
    return { ask: `Remove ${taskName(t)} from the list?`, button: 'Remove', did: `Removed ${taskName(t)}`, go: () => save(ctx, uid, state, (s) => removeTask(s, t.id)) };
  }),

  set_applies: tool('Answer “Does this apply?” for an app: whether it takes payments, has sign-in and so on. Steps, to-dos and checks follow. “unset” goes back to Liftoff’s suggestion.', {
    app: APP, feature: { type: 'string', enum: FEATURE_IDS }, answer: { type: 'string', enum: ['yes', 'no', 'unset'] },
  }, (ctx, uid, input) => {
    const state = appOf(ctx, uid, input);
    const f = FEATURES.find((x) => x.id === input.feature) || no('No such question.');
    const on = { yes: true, no: false, unset: null }[input.answer];
    if (on === undefined) no('answer is yes, no or unset.');
    const before = state.profile?.set?.[f.id] ?? null;
    if (before === on) return { already: `“${f.label}” already has that answer.` };
    return {
      did: `${f.label}: ${on === null ? 'back to Liftoff’s suggestion' : on ? 'yes' : 'no'}`,
      undo: { tool: 'set_applies', input: { app: state.slug, feature: f.id, answer: before === null ? 'unset' : before ? 'yes' : 'no' } },
      go: () => save(ctx, uid, state, (s) => setFeature(s, f.id, on)),
    };
  }),

  set_audience: tool('Answer “Who is it for?” for an app: other people, or just its owner. “unset” goes back to Liftoff’s guess.', {
    app: APP, who: { type: 'string', enum: ['customers', 'personal', 'unset'] },
  }, (ctx, uid, input) => {
    const state = appOf(ctx, uid, input);
    if (!['customers', 'personal', 'unset'].includes(input.who)) no('who is customers, personal or unset.');
    const who = input.who === 'unset' ? null : input.who;
    const before = state.profile?.audience ?? null;
    if (before === who) return { already: '“Who is it for?” already has that answer.' };
    return {
      did: `Who it’s for: ${{ customers: 'other people', personal: 'just you' }[who] || 'back to Liftoff’s guess'}`,
      undo: { tool: 'set_audience', input: { app: state.slug, who: before || 'unset' } },
      go: () => save(ctx, uid, state, (s) => setAudience(s, who)),
    };
  }),

  set_live_address: tool('Set the address where an app is live. An empty url removes it. The person confirms it. Only use an address they gave.', {
    app: APP, url: { type: 'string', description: 'Like https://myapp.com.' },
  }, (ctx, uid, input) => {
    const state = appOf(ctx, uid, input);
    const url = validateLiveUrl(input.url);
    if ((state.liveUrl || null) === url) return { already: url ? `The live address is already ${url}.` : 'There’s no live address to remove.' };
    return {
      ask: url ? `Set ${clip(state.name, 40)}’s live address to ${url}?${state.liveUrl ? ' What Liftoff proved on the old one is taken back.' : ''}` : `Remove ${clip(state.name, 40)}’s live address? What Liftoff proved there is taken back.`,
      button: url ? 'Set address' : 'Remove',
      did: url ? `Live address set to ${url}` : 'Live address removed',
      go: () => save(ctx, uid, state, (s) => setLiveUrl(s, url)),
    };
  }),

  set_setting: tool(`Fill in one of an app’s service settings, or clear it with an empty value. The person confirms it. Never for keys or passwords. The settings: ${Object.entries(CONFIG_KEYS).map(([k, v]) => `${k} (${v})`).join('; ')}.`, {
    app: APP, key: { type: 'string', enum: Object.keys(CONFIG_KEYS) }, value: { type: 'string' },
  }, (ctx, uid, input) => {
    const state = appOf(ctx, uid, input);
    const key = String(input.key ?? '');
    const value = validateSetting(key, input.value);
    const before = state.config?.[key] || '';
    if (before === value) return { already: value ? `${key} is already ${value}.` : `${key} is already empty.` };
    return {
      ask: value ? `Set ${key} to ${clip(value, 120)} for ${clip(state.name, 40)}?` : `Clear ${key} for ${clip(state.name, 40)}?`,
      button: value ? 'Save' : 'Clear',
      did: value ? `${key} set to ${clip(value, 120)}` : `${key} cleared`,
      undo: { tool: 'set_setting', input: { app: state.slug, key, value: before } },
      go: () => save(ctx, uid, state, (s) => setConfig(s, key, value || null)),
    };
  }),

  set_digest: tool('Turn the weekly digest (one message a week to their Slack or Discord) on or off.', { on: { type: 'boolean' } }, (ctx, uid, input) => {
    const on = flag(input.on, 'on');
    if (!!ctx.digest.view(uid).on === on) return { already: `The weekly digest is already ${on ? 'on' : 'off'}.` };
    return { did: `Weekly digest ${on ? 'on' : 'off'}`, undo: { tool: 'set_digest', input: { on: !on } }, go: () => ctx.digest.setOn(uid, on) };
  }),

  set_theme: tool('Switch how Liftoff looks for the person: light, dark, or matching their device.', { theme: { type: 'string', enum: ['light', 'dark', 'system'] } }, (ctx, uid, input) => {
    const theme = ['light', 'dark', 'system'].includes(input.theme) ? input.theme : no('theme is light, dark or system.');
    const user = ctx.store.getUser(uid);
    const before = ['light', 'dark'].includes(user.prefs?.theme) ? user.prefs.theme : 'system';
    if (before === theme) return { already: 'Liftoff already looks like that.' };
    return {
      did: { light: 'Switched to light mode', dark: 'Switched to dark mode', system: 'Liftoff now matches your device' }[theme],
      theme,
      undo: { tool: 'set_theme', input: { theme: before } },
      go: () => ctx.store.saveUser({ ...user, prefs: { ...user.prefs, theme } }),
    };
  }),

  set_default_mode: tool('Change the mode new runs start in. The person confirms it. Boost uses about twice the tokens of Cruise. This starts nothing.', { mode: { type: 'string', enum: TIERS.map((t) => t.id) } }, (ctx, uid, input) => {
    const tier = TIERS.find((t) => t.id === input.mode) || no(`mode is ${TIERS.map((t) => t.id).join(' or ')}.`);
    const user = ctx.store.getUser(uid);
    const before = tierOf(user.prefs?.model);
    if (before === tier.id) return { already: `New runs already start in ${tier.label}.` };
    return {
      ask: `Start new runs in ${tier.label}?${tier.id === 'boost' ? ' It uses about twice the tokens.' : ''}`,
      button: `Use ${tier.label}`,
      did: `New runs start in ${tier.label}`,
      go: () => ctx.store.saveUser({ ...user, prefs: { ...user.prefs, model: modelFor(tier.id) } }),
    };
  }),

  open_page: tool('Take the person to a page. Use it when they ask to go somewhere. launch, checks, report, live, plan and app-settings are an app’s tabs and need app.', {
    place: { type: 'string', enum: Object.keys(PLACES) }, app: APP,
  }, (ctx, uid, input) => {
    const at = Object.hasOwn(PLACES, input.place) ? PLACES[input.place] : no('No such page.');
    if (at.startsWith('#')) return { did: `Opened ${PLACE_WORD[input.place]}`, open: at, go: () => {} };
    const state = appOf(ctx, uid, input);
    return { did: `Opened ${clip(state.name, 40)}, ${PLACE_WORD[input.place]}`, open: `#${encodeURIComponent(state.slug)}${at}`, go: () => {} };
  }, { optional: ['app'] }),
};

export const ACTION_NAMES = Object.keys(ACTIONS);

// The same bytes on every request: they're cached with the guide.
export const TOOLS = Object.entries(ACTIONS).map(([name, a]) => ({
  name,
  description: a.description,
  input_schema: { type: 'object', properties: a.properties, required: Object.keys(a.properties).filter((k) => !a.optional?.includes(k)), additionalProperties: false },
}));

function plan(ctx, uid, name, input) {
  const a = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
  if (!a) no('This chat can’t do that.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) no('That action is missing its details.');
  // Only the fields the action names go any further.
  const clean = Object.fromEntries(Object.keys(a.properties).filter((k) => k in input).map((k) => [k, input[k]]));
  try {
    return { act: a.run(ctx, uid, clean), input: clean };
  } catch (e) {
    throw e instanceof HttpError ? e : new HttpError(400, e.message); // a rule in lib/state.mjs
  }
}

function finish(act) {
  try {
    act.go();
  } catch (e) {
    throw e instanceof HttpError ? e : new HttpError(400, e.message);
  }
  return { state: 'done', label: act.did, ...(act.undo ? { undo: act.undo } : {}), ...(act.open ? { open: act.open } : {}), ...(act.theme ? { theme: act.theme } : {}) };
}

// What the model asked for: done, proposed, or refused with why. `text` goes
// back to the model, `card` to the person.
export function propose(ctx, uid, name, input) {
  try {
    const { act, input: clean } = plan(ctx, uid, name, input);
    if (act.already) return { text: `Nothing to change: ${act.already}` };
    if (act.ask) return { text: `Not done yet. The person sees a card that asks: ${act.ask} It happens only if they press ${act.button}.`, card: { state: 'ask', label: act.ask, button: act.button, tool: name, input: clean } };
    const card = finish(act);
    return { text: `Done: ${card.label}.`, card };
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    return { text: `Not done: ${e.message}`, error: true };
  }
}

// The person pressed a card's button, or Undo.
export function perform(ctx, uid, name, input) {
  const { act } = plan(ctx, uid, name, input);
  return act.already ? { state: 'done', label: act.already } : finish(act);
}
