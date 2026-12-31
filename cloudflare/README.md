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

1. **Deploy.** Add one repository secret on GitHub, `CLOUDFLARE_API_TOKEN`: a token from Cloudflare's *Edit Cloudflare Workers* template with *Account · Containers · Edit* added. Limit it to the one account Liftoff goes to, since that's how the deploy knows which. From then on every change to `main` is deployed (*Actions* → *Deploy to Cloudflare*, which also has *Run workflow*). Or, on a computer with Docker: `cd cloudflare && npm ci && npx wrangler deploy`.
2. **The secret.** Cloudflare → *Workers & Pages* → *liftoff* → *Settings* → *Variables and Secrets* → add `LIFTOFF_CLOUD_SECRET` as a secret. It must be exactly the one the server has on Render, or stored keys can't be read.

Liftoff's other settings come over with its data, below. To change one later, add it in the same place under the same name ([the list](../cloud/README.md)): what's set there wins, and deploys keep it.

## Moving from Render

**A test copy**, with Render still serving everyone. In the Render service's *Shell*:

```
node cloudflare/move-data.mjs https://liftoff.<you>.workers.dev
```

It copies the data and settings, starts the copy and says when it answers. On Render it only reads. The copy can't act on real accounts: it has no AI, payments, watching or alerts, and doesn't renew one-click connections. GitHub and Google send people back to the live site, so sign in there with an emailed code. Run it again for a fresh copy.

**The move**, about 10 minutes offline:

1. **Before the day**: add the domain to the same Cloudflare account, check that every DNS record it has now is there (the email ones too), set the records that point to Render to *DNS only*, then change the nameservers where the domain was bought. The site stays on Render.
2. On Render, turn on *Maintenance Mode* in the service's settings, so nobody can buy or change anything while it's copied. Stripe retries events it can't deliver, so none are lost.
3. In the service's *Shell*, the same command with `--live` at the end. It replaces the test copy and starts the real thing.
4. Suspend both Render services, so watching and Pilot don't run twice.
5. Cloudflare → *liftoff* → *Settings* → *Domains & Routes* → add `getliftoff.app` and `www.getliftoff.app` as custom domains, replacing the records that point to Render.
6. Leave bot challenges, Access and firewall rules off `/billing/stripe-webhook`: Stripe has to reach it, and its signature covers the exact bytes.

The privacy page then names Cloudflare instead of Render, dated the day of the move. Once Liftoff is live there, nothing can be copied over it, unless `LIFTOFF_MOVE` is set to `1` on the Worker.

**Going back**: resume the Render services, turn maintenance mode off and point the domain at Render again. What changed on Cloudflare in between stays there, so do this early or not at all. Delete the Render services and their disk only when you're sure: the disk is the last copy there.

## Working on it

```
npm ci
npm test         # saving and restoring, on Node alone
npm run dev      # the whole thing on this computer, with Docker
npm run check    # what a deploy would send, without sending it
```

`wrangler dev` has no stand-in for tracing: remove `otlp` from the config, or add `"remote": true` to send real traces.
