// Which GitHub token Liftoff uses for a person, and what happens when GitHub
// turns one down ("Bad credentials": it expired, or was deleted or revoked on
// GitHub). A token GitHub refused is set aside, so the next one is used: a
// token added under Accounts first, then the GitHub sign-in's. When none is
// left, the person is asked to sign in to GitHub again (or add a new token).
import crypto from 'node:crypto';
import { HttpError } from './http.mjs';

// Short and one-way: errors say which token was refused without carrying it.
export const tokenId = (token) => crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 16);

function open(store, box) {
  if (!box) return null;
  try {
    return store.decrypt(box);
  } catch {
    return null;
  }
}

// Every GitHub token stored for this person, best first, refused or not.
function stored(store, uid, secrets = store.getSecrets(uid)) {
  const out = [];
  const rec = secrets.accounts?.github;
  const added = open(store, rec?.values?.GITHUB_TOKEN);
  if (added) out.push({ token: added, from: 'token', refused: !!rec.refused });
  const signin = open(store, secrets.github);
  if (signin) out.push({ token: signin, from: 'signin', refused: !!secrets.githubRefused });
  return out;
}

// The tokens GitHub still takes, best first.
export function githubTokens(store, uid) {
  return stored(store, uid).filter((t) => !t.refused).map(({ token, from }) => ({ token, from }));
}

export function githubToken(store, uid) {
  return githubTokens(store, uid)[0]?.token || null;
}

// What's wrong when there's no token left to use: 'signin' (GitHub turned the
// sign-in down) or 'token' (only a token added under Accounts, and it was
// turned down). null when a token works, or none was ever given.
export function githubProblem(store, uid) {
  const all = stored(store, uid);
  if (!all.length || all.some((t) => !t.refused)) return null;
  return all.some((t) => t.from === 'signin') ? 'signin' : 'token';
}

// Whether an error is GitHub turning a token down.
export const isRefusal = (err) => !!err?.githubAuth;

// The error GitHub's 401 becomes (lib/github.mjs). Its own words are kept in
// the log line only; the person sees what to do.
export function refusalError(token) {
  const err = new HttpError(403, 'GitHub turned down Liftoff’s access to your account. Sign in to GitHub again, then try once more.');
  err.githubAuth = true;
  err.action = 'github-signin';
  err.tokenId = token ? tokenId(token) : null;
  return err;
}

// Set aside the token a refusal was about. Returns where it came from
// ('token' or 'signin'), or null when the error wasn't a refusal or the token
// isn't stored any more (it was replaced in the meantime).
export function noteRefusal(store, uid, err) {
  if (!isRefusal(err) || !err.tokenId) return null;
  const secrets = store.getSecrets(uid);
  const hit = stored(store, uid, secrets).find((t) => tokenId(t.token) === err.tokenId);
  if (!hit) return null;
  if (hit.refused) return hit.from;
  const at = new Date().toISOString();
  if (hit.from === 'token') {
    secrets.accounts.github.refused = { at };
    secrets.accounts.github.check = { ok: false, detail: 'GitHub turned this token down. It may have expired or been deleted. Add a new one, or disconnect it to use your GitHub sign-in.', at };
  } else secrets.githubRefused = { at };
  store.saveSecrets(uid, secrets);
  console.warn(`[liftoff-cloud] GitHub turned down the ${hit.from === 'token' ? 'token added under Accounts' : 'sign-in token'} of ${uid}`);
  return hit.from;
}

// What to tell the person once GitHub has turned a token down: try again (a
// token is left), sign in again, or add a new token (no sign-in to redo).
export function refusalReply(ctx, uid) {
  const { store, github } = ctx;
  if (githubToken(store, uid)) {
    return new HttpError(409, 'GitHub turned down the token you added under Accounts, so Liftoff uses your GitHub sign-in from now on. Try again.');
  }
  const canSignIn = !!github?.oauthEnabled && !!store.getSecrets(uid).github;
  const err = canSignIn
    ? new HttpError(403, 'GitHub stopped accepting Liftoff’s access to your account. It was taken back or ran out on GitHub. Sign in to GitHub again, then try once more.')
    : new HttpError(403, 'GitHub turned down the token you added under Accounts. It may have expired or been deleted. Add a new one there, then try again.');
  err.action = canSignIn ? 'github-signin' : 'github-token';
  return err;
}

// Run fn(token) with the person's best GitHub token. When GitHub turns it
// down, it's set aside and the next one is tried. With `anonymous`, a last
// try goes without a token, which still opens a public repository. When
// nothing works, the error says to sign in again.
export async function withGitHub(ctx, uid, fn, { anonymous = false } = {}) {
  const tokens = githubTokens(ctx.store, uid);
  // No token ever given: as before, without one. Every token turned down
  // earlier: straight to the last try, then the sign-in-again answer.
  if (!tokens.length && !githubProblem(ctx.store, uid)) return fn(null);
  for (const { token } of tokens) {
    try {
      return await fn(token);
    } catch (e) {
      if (!isRefusal(e)) throw e;
      noteRefusal(ctx.store, uid, e);
    }
  }
  if (anonymous) {
    try {
      return await fn(null);
    } catch (e) {
      // Not found without a token: likely private, so signing in again is the fix.
      if (e?.status !== 404 && !isRefusal(e)) throw e;
    }
  }
  throw refusalReply(ctx, uid);
}
