# Liftoff Cloud on Cloudflare

The same server as [`cloud/`](../cloud/README.md), run by Cloudflare instead of Render. Nothing in the app changes: a Worker is the front door, the server runs in one container, and its test browser ([`proof/`](../proof/README.md)) in a second one that only runs while it's used.

```
visitor ─▶ Worker ─▶ LiftoffApp (Durable Object) ─▶ server container, always on
                       │  Liftoff's data: SQLite, plus R2 for apps' code
                       └▶ ProofBrowser ─▶ test browser container, stops after 5 idle minutes
```

| File | What it does |
| --- | --- |
| `worker.mjs` | The Worker, the two Durable Objects that own the containers, and the private addresses the containers call (`*.liftoff.internal`) |
| `ledger.mjs` | Liftoff's saved files, as rows in the Durable Object's SQLite |
| `persist.mjs` | Inside the container: notices every write to the data folder and saves it |
| `start.mjs` | Starts the server in the container: puts the data back on the disk, then runs `cloud/server.mjs` |
| `move-data.mjs` | Copies the data folder over from Render |
| `wrangler.jsonc`, `Dockerfile` | The deploy |

## Why the data is safe

A container's disk is gone when it stops, and Cloudflare stops containers for its own maintenance. So the disk is only a working copy.

- **Every write is saved within a fraction of a second**, and a page that changes something (a purchase, a sign-in, a setting) answers only after it's saved. If it can't be saved, the request fails instead of saying it worked. Pages that only read don't wait.
- **One server.** The Durable Object starts one container and gives it a one-time token to save with. If that container is ever replaced, its token stops working, so an old server can't overwrite newer data. Billing relies on this.
- **A new container puts everything back** before it answers. Small files come from SQLite; each app's code is one compressed object in R2, named by its checksum and checked on the way back.
- **Backups**: Cloudflare can restore the SQLite storage to any minute of the last 30 days.
- **A safety net**: every 10 minutes the server compares its disk with what was saved, and saves and logs anything `persist.mjs` missed.

Every start reads all apps' code back, which is quick for hundreds of small apps. With many gigabytes of code, load it when it's needed instead.

## Staying on

Watching, check-ups and the digest run on timers inside the server, so it never sleeps: a schedule on the Worker checks it every minute, starts it if it's down, and replaces it if it stops answering for three minutes. After a deploy or a settings change, the next request or check swaps the server: the old one finishes saving, then the new one starts. Requests wait those few seconds.

## Tracing

Pilot's runs show in Cloudflare's dashboard under *Agents*, following [Cloudflare's agent tracing setup](https://developers.cloudflare.com/agent-setup/tracing.md): one trace per turn, with its model requests and tool calls. `cloud/lib/trace.mjs` builds the spans, and the Worker's `OTLP` binding records them.

- **Recorded**: times, token counts, model and tool names, launch step names, whether something failed, and the run's id.
- **Never recorded**: messages, commands, tool arguments and results, app names, people, keys. This is Cloudflare's *Metadata only* choice.
- Traces are kept 7 days, in your own Cloudflare account. They count toward the 50 GB of logs and traces a month the paid plan includes.
- Agent tracing has to be turned on once for the account: dashboard → *Observability* → *Settings*. Until then traces are dropped and runs aren't affected.

On Render nothing is traced.

## What it costs

Cloudflare's prices on 2026-12-31, for one month (730 hours):

| | Used | Included | Price |
| --- | --- | --- | --- |
| Workers Paid plan | | | $5.00 |
| Server memory, 1 GiB | 730 GiB-hours | 25 | $6.35 |
| Server disk, 5 GB | 3,650 GB-hours | 200 | $0.87 |
| Server CPU, only while it works | an estimated 1 to 5% of a CPU | 375 minutes | $0.10 to $2.20 |
| Test browser | per test | | about $0.01 |
| R2, the Durable Objects, logs and traces | small | | $0 |

So **about $12 to $15 a month**. The server's half CPU working nonstop all month would add $25.80, about $38 in all. Sources: [Containers](https://developers.cloudflare.com/containers/platform/pricing/), [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [R2](https://developers.cloudflare.com/r2/pricing/), [Observability](https://developers.cloudflare.com/observability/pricing/). What Pilot costs at Anthropic is the same on either host.

Two parts are still in public beta at Cloudflare: the container scheduling this uses (`durable_object`; the older policy is deprecated) and container snapshots, which this doesn't use.

## Set it up

You need a Cloudflare account on the **Workers Paid** plan with **R2** turned on.

1. **Deploy.** GitHub → *Actions* → *Deploy to Cloudflare* → *Run workflow*. It needs one repository secret, `CLOUDFLARE_API_TOKEN`: a token from Cloudflare's *Edit Cloudflare Workers* template with *Account · Containers · Edit* added. Limit the token to the one account Liftoff goes to, since that's how the deploy knows which. Or, on a computer with Docker: `cd cloudflare && npm ci && npx wrangler deploy`. Until step 2 the address answers "Liftoff isn't set up here yet".
2. **Settings.** Cloudflare → *Workers & Pages* → *liftoff* → *Settings* → *Variables and Secrets*. Add the settings the server has on Render under the same names ([the list](../cloud/README.md)), as secrets where they are secret. `LIFTOFF_CLOUD_SECRET` must be exactly the same, or stored keys can't be read. Leave out `NODE_VERSION`, `NODE_ENV`, `LIFTOFF_DATA_DIR`, `LIFTOFF_PROOF_URL` and `LIFTOFF_PROOF_SECRET`: the Worker takes care of those. Deploys keep what you set here.

## Moving from Render

**Rehearsal**, with Render still serving everyone:

1. Set `LIFTOFF_MOVE` to `1` on the Worker, and `PUBLIC_URL` to its `workers.dev` address. Set `LIFTOFF_WATCH`, `LIFTOFF_CHECKUPS` and `LIFTOFF_AI` to `0`, so this copy doesn't send people alerts or run Pilot twice.
2. In the Render service's *Shell*: `node cloudflare/move-data.mjs https://liftoff.<you>.workers.dev`. It only reads Render's disk.
3. Remove `LIFTOFF_MOVE`. The copy starts. GitHub and Google send people back to `getliftoff.app`, so check sign-in with an emailed code, or add the `workers.dev` address to the sign-in app first.

**The move**, about 10 minutes offline:

1. Set `LIFTOFF_MOVE` to `1` again. On Render, turn on the service's maintenance mode, so nobody can buy or change anything while it's copied, then run `move-data.mjs` once more in its *Shell*. It replaces the rehearsal's copy. Stripe retries events it can't deliver, so none are lost.
2. Set `PUBLIC_URL` to `https://getliftoff.app`, remove `LIFTOFF_WATCH`, `LIFTOFF_CHECKUPS` and `LIFTOFF_AI` (or put back what Render had), and remove `LIFTOFF_MOVE`.
3. Suspend the Render service, so watching doesn't run twice.
4. Point the domain: *liftoff* → *Settings* → *Domains & Routes* → add `getliftoff.app` and `www.getliftoff.app`. The domain has to be in this Cloudflare account first, with every DNS record it has now, the email ones too.
5. Leave bot challenges, Access and firewall rules off `/billing/stripe-webhook`: Stripe has to reach it, and its signature covers the exact bytes.
6. Set `LIFTOFF_LEGAL_UPDATED` to the day of the move: the privacy page names Cloudflare instead of Render.

**Going back**: unsuspend Render and point the domain at it again. What changed on Cloudflare in between stays there, so do this early or not at all.

## Working on it

```
npm ci
npm test         # saving and restoring, on Node alone
npm run dev      # the whole thing on this computer, with Docker
npm run check    # what a deploy would send, without sending it
```

`wrangler dev` has no stand-in for tracing: remove `otlp` from the config, or add `"remote": true` to send real traces.
