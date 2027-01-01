# Liftoff Cloud

Liftoff as a web app. People sign in, bring their app (a GitHub repo or a zip), and get the same Flight Board the plugin shows. Then Claude runs the launch steps in a private cloud sandbox, using the plugin's own skills, while they watch, answer questions and approve anything risky from the browser.

```
Sign in with GitHub ─▶ Add an app ─▶ Flight Board ─▶ Run with Claude ─▶ Pull request
                     (repo or zip)   (scan, checklist,   (live activity,     (or a patch
                                      tasks, verify)      approvals)          for zips)
```

It lives next to the plugin and reuses it: the same detection, launch steps, readiness checklist, App Store pre-scan, leaked-key scan, `verify`, Pulse, next action and the Flight Board front end (`lib/` and `dashboard/` at the repo root). The plugin keeps working on its own.

## What it does

- **The launch page** (`/`, for anyone not signed in; signed in, `/` is the app): what Liftoff checks, how it works, prices and common questions, with *Scan your app free* going to sign-in. `lib/home.mjs` builds it from the sample report, the check catalog and this server's prices, and it only offers what a visitor can do today: until payments are live it says so, and says what's free meanwhile. `/#<app>` links opened signed out still go to sign-in.
- **Sign-in** (`/login`): GitHub, marked *Recommended* (Liftoff imports repos and opens pull requests through it), then Google, Apple and an emailed code where they're set up ([Signing in without GitHub](#signing-in-without-github)), or the one-click local sign-in in development, on the left, a quiet picture of Liftoff at work on the right, which drops away on phones. "What Liftoff can see on GitHub" spells out the OAuth scopes in plain words.
- **The welcome tour** for a new account with no apps, in four steps: what Liftoff does; add an app (search your GitHub repos, paste a link or upload a zip) and see what the free scan found; connect the services that app uses (optional); and what's free, what Watch adds and what the Launch Pass adds. It covers the whole window and opens by itself once. Finishing or skipping it saves `prefs.onboarded` on the account, and Account settings has *Start tour* to see it again.
- **Add an app** from a GitHub link (public, or private once you sign in with GitHub), from a list of your repos, or by uploading a zip. The code is unpacked safely (no `../` paths, no links, size and file limits), read with the plugin's detection, and scanned: App Store pre-scan and leaked keys.
- **Each app's own name and logo**, read from its code on every scan (`lib/identity.mjs`): the name it gives itself (Expo, Capacitor, Electron or React Native config, the web app manifest, Next.js metadata, the page `<title>`, the iOS and Android app names) and the icon it points at (Expo's icon, manifest icons, `<link rel="icon">`, `flutter_launcher_icons`) or keeps where apps do (`app/icon.png`, `public/apple-touch-icon.png`, `logo.svg`, the iOS AppIcon, Android's `ic_launcher.png`). Starter names ("Create Next App", "vite-project") and starter icons (the Next.js, Vite, React, Expo, Flutter, Capacitor, React Native, SvelteKit and T3 ones, matched by their bytes in `lib/starter-icons.mjs`) don't count; with no name of its own the repository or zip names the app. The logo shows in the sidebar, the app cards, the app page and on each launch report (copied in when the report is made); apps with none keep their letter tile.
- **The Flight Board** for every app: launch steps, your tasks, release readiness, deploys, Pulse and "do this next", plus where the code came from, what the scan found, and per-app settings. Each view is a browser history entry (`#<app>`, `#<app>/<tab>`, `#accounts`, `#!<view>`, and each step of the tour), so Back and Forward move around the app instead of leaving it.
- **An app's page, in tabs**: a header that stays on every tab (name, Rescan, Run with Pilot, the readiness numbers, which open the tab they count), then anything that can't wait (Pilot working or needing you, the live site down), then six tabs:
  - **Launch** (`#<app>`): what the app does (until confirmed), do this next, Needs you, the launch steps; beside them the Launch Pass in one line and the activity.
  - **Checks** (`/checks`): what the scan found, release readiness with Verify, and the purchase test.
  - **Report** (`/report`): the newest launch report, shown in the page as anyone with the link sees it (`/r/<id>?embed=1`, the only page Liftoff Cloud may frame, and only itself), with *Copy link* and *Public page*; beside it the score, *Make a new report*, the badge and earlier reports, which open in the same place.
  - **Live** (`/live`): watching (uptime, pull requests, weekly check-ups, Fix it), the deployments with the live address, and Pulse.
  - **Plan** (`/plan`): what's free first (the launch score and the top problems the scan and Verify found), then the monthly plans side by side (Watch and Pro, with *Switch to* once one is on), the Launch Pass (with Done for you) and where the receipts are. With payments off it says so, lists what's for sale at the configured prices, and shows admins the steps to turn payments on, instead of showing nothing.
  - **Settings** (`/settings`): the accounts this app uses, the service ids Verify and Pulse read (folded under *Service details*), and *Remove app*.
  A red dot on a tab means something there needs fixing. Coming back from Stripe lands on Plan, the digest's *Fix it* link on Live, and one-click connect on the tab it started from.
- **An app that's already live**: *Already live?* on the Deployments card takes its address (`myapp.com` means `https://myapp.com`), so the free Verify checks hosting, HTTPS and the legal pages without a run. Pilot's deploys set it too. Saving it empty removes it.
- **Accounts**: each person adds a key once and all their apps use it. The Accounts page logs every time Liftoff uses a key (what for, on which app, and which hosts it went to), and each service says when its key was last used. Where a service offers a key that can do less, the dialog says which to make, and a connected full-access Stripe or GitHub key is marked *Full access* (see [The key-use log](#the-key-use-log-and-safer-keys)). Vercel, Supabase, Sentry, Netlify and Polar can also connect in one click: sign in there, approve Liftoff, and come back connected, with no key to make (see [One-click connect](#one-click-connect)). Every service shows its own logo (served from `dashboard/logos.js`, so nothing loads from other sites, and black marks turn light in dark mode). Keys are encrypted at rest (AES-256-GCM) and never sent back to the browser. A key that can't be right (a Stripe publishable key, text with spaces, a GitHub token without its prefix) is turned away in the dialog with what the right one looks like, instead of showing Connected.
- **The menu under your picture** (top right; point at it, or press it): each tab of Account settings, *What's new* and *Sign out*.
- **Account settings**, in tabs with an address each (`#!settings`, `#!settings/preferences`, `/alerts`, `/purchases` while payments are on, `/admin` for admins): profile from GitHub, Light, Dark or Match device (saved to the account and in the browser, so the page never flashes the wrong theme; the sun and moon button in the top bar switches it too), the mode your runs start in, connections, signing out here or on every other device, and deleting the account. Deleting ends the person's Pro plans in Stripe at once (if Stripe can't be reached, nothing is deleted), removes the apps, imported code, run history and keys, deletes the person's Anthropic vault, and takes back Liftoff Cloud's GitHub access. It waits until no run is going. The anonymous run records stay (the dialog says so).
- **Verify and Pulse** run on the server against the live site and the connected services, through a fetch that refuses private and internal addresses. *Rescan* fetches the code again and then runs Verify, so the checks that read the code show a fix at once.
- **Liftoff runs the purchase test itself** for web apps on Stripe: its own browser signs up on the app's test-mode preview, buys Pro with Stripe's test card, checks Pro unlocks, cancels, and checks Pro locks again, with a screenshot of each step. Stripe's records for that checkout decide the result (see [The purchase test](#the-purchase-test)).
- **Launch reports and the "Launch certified" badge**: a dated page anyone with the link can open, with every check, the evidence and a score, and a badge for the app's own site that links to it. It says "Launch certified" only when every required check ran on Liftoff's server and passed (see [Launch reports](#launch-reports-and-the-badge)).
- **Watching and alerts**: once an app is live, Liftoff checks the site every 5 minutes, asks Stripe every hour about payment events the app's webhook didn't take, and runs every check again each day (plus the HTTPS certificate and the domain's expiry), opens an incident when something breaks and closes it when it's fixed, and tells the owner in Slack or Discord. For apps from GitHub it can also check each pull request before it merges. Once a week a digest sums up each watched app, and *Fix it* starts a run for Pilot on whatever broke (see [Watching and alerts](#watching-and-alerts)).
- **The Launch Pass**: one payment per app, through Liftoff's own Stripe account, opens cloud runs (with tokens included), the purchase test and launch reports, and comes with 30 days of watching. Importing, the scan, verify, Pulse and the launch score stay free. The tour's last step shows the price. Off until a Stripe key is set (see [The Launch Pass](#the-launch-pass)).
- **Watch**: $9 a month per app (`LIFTOFF_WATCH_USD`) for watching it without buying a pass: every check again each day (leaked keys and the security checks included), the live site every few minutes, Slack or Discord alerts, the weekly digest and the live badge. No runs, so it costs Liftoff almost nothing. It's for people still finding out whether anyone wants their app, who'd rather pay a little each month than for launch day up front (see [Watch](#watch)).
- **Pro**: $29 a month per app for watching it once the Launch Pass days are over (or without a pass), as a Stripe subscription on the same account, which also keeps the "Launch certified" badge live for as long as every required check passes, and, for apps from GitHub, gets a weekly check-up by Pilot that fixes what broke in a draft pull request (see [Weekly check-ups](#weekly-check-ups)). Added during those days, nothing is charged until they end. Cancel, keep and the card are on the app's Plan tab (see [Pro](#pro)).
- **Done for you**: the Launch Pass at a higher price with more tokens, for small and medium web apps from GitHub. Pilot does every step in one run, and if the app isn't Launch certified within 30 days, Liftoff refunds it by itself, as long as the owner merged Pilot's pull request. Off until its price is set (see [Done for you](#done-for-you)).
- **Run records**: every cloud run leaves an anonymous record of the stack, how each step ended, the checklist before and after, the cost and the errors, so Liftoff can learn what works for which stack. Admins see success rates by stack, step, mode and model, and what a step really costs in dollars (see [Run records](#run-records)).
- **Playbooks**: when Pilot gets past a problem, it leaves a short note on what went wrong and what fixed it. Liftoff marks a note as working only when its own checks see the fix hold. The app's next runs get its notes, and runs on apps with the same stack get the ones an admin shares, plus the checks and steps that often go wrong for that stack (see [Playbooks](#playbooks)).
- **A sample report**: a public page, `/sample`, linked from the sign-in page, that shows the launch report of a made-up app (Greenrow) before anyone signs in or connects code. `lib/sample.mjs` says what each check found; the score, what's required and the page come from the same code as a real report. It also lists why each check failed, which on a real app only the owner sees.
- **Launch results**: a public page, `/results`, with how many apps launched with Liftoff get certified within 30 days, how many after one run, and the median time it took, per stack, from real launches. A stack shows once it has enough of them, and the Launch Pass card shows the line for the app's own stack (see [Launch results](#launch-results)).
- **Cloud runs with Pilot.** Pick steps (or all that are left), pick a mode, add a note, start. Pilot works in its own sandbox with a copy of the code and follows the plugin's skills. The run page shows what it's doing live; questions and approval requests appear as cards. GitHub apps get a branch and a draft pull request. Zips get a patch and an updated zip to download.

## What people see: Pilot, modes and tokens

People never see model names or what runs cost in dollars. `lib/brand.mjs` and `MODELS` in `lib/agent.mjs` decide what they see instead:

- **Pilot**: the assistant goes by Liftoff's own name everywhere a person looks (the run thread, cards, buttons, the sign-in page, public reports). Set `LIFTOFF_ASSISTANT_NAME` to call it something else. Its prompt tells it the name, and to say plainly that it runs on Claude (made by Anthropic) if someone asks. Account settings says so in one line too, so no one is misled about what's underneath.
- **Modes, not models**: *Cruise* (Claude Sonnet 5.5, the default) and *Boost* (Claude Opus 5.5, "thinks harder, uses about twice the tokens"). The API only takes and returns mode ids (`cruise`, `boost`); model ids stay on the server. A finished run offers "Try again with Boost".
- **Tokens, not dollars**: Liftoff's own unit for what runs use. `LIFTOFF_TOKENS_PER_USD` (default 100) sets how many tokens make one dollar of model spend, so by default one token is one cent: the $15 run budget shows as 1,500 tokens, "add $10" as "Add 1,000 tokens", and the $50 on the Launch Pass as 5,000 tokens. Anthropic still gets dollars (in cents), and the Launch Pass price stays a real dollar charge on Stripe.
- **Admins** still see dollars and the real model ("Cruise · Claude Sonnet 5.5") on the run records page.

## How a run works

Runs use [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview): Anthropic runs the agent loop and a fresh sandbox per run, so people's code never runs on this server.

- **Model**: runs use Claude Sonnet 5.5 by default (shown as *Cruise*), which handles this setup and coding work well for about half the cost of Opus (*Boost*). Each person can make Boost their own default in Account settings and can pick either mode when they start a run. A finished or failed run offers "Try again with Boost" for the same steps. Both run at high effort. The choices are `MODELS` in `lib/agent.mjs`.
- **Engines, and Lite for light work**: what does the work behind a mode is its *engine* (`ENGINES` in `lib/agent.mjs`, routing in `lib/engine.mjs`). With `LIFTOFF_LITE=1`, Cruise hands light, short work to *Lite* (Claude Haiku 5.5, about a twentieth of Sonnet's price per token while a request's prompt stays under 100,000 tokens, and a fifth past that): a weekly check-up that found nothing broken, or a run of only light steps (analytics, crash tracking, uptime, landing page, growth basics; `LIFTOFF_LITE_STEPS` changes the list). Whole launches, Done for you, Fix it and heavy steps (payments, sign-in, hosting, …) stay in Cruise, and Boost is always Boost. What Lite didn't finish goes to Cruise next time: a step an earlier Lite run worked on that still isn't done, or a check-up after one that failed on Lite. People still see Cruise; only admins see the engine. Off by default, so nothing changes until it's turned on.
- **Testing engines**: admins get an *Engine* choice when they start a run, to run the same steps on Lite, Cruise or Boost (for example on Test Shop) and compare them on the run records page. Effort per engine: `LIFTOFF_LITE_EFFORT`, `LIFTOFF_CRUISE_EFFORT`, `LIFTOFF_BOOST_EFFORT` (default `high`).
- **Prompt caching** is automatic on Managed Agents: each turn reads the conversation so far from the cache at a twentieth of the input price (Sonnet and Opus 5.5) and writes only what's new. Cache entries last 5 minutes, and Managed Agents has no setting for longer, so an answer that comes later makes the next turn write the whole conversation again. The run records count those late answers. The prompt asks Pilot to keep command output short, since everything a command prints is read again on every later turn.
- **Code**: GitHub apps are mounted as a repository with the user's GitHub token, which also lets Claude push its branch. Zips are uploaded as a file.
- **Keys**: each person's connected accounts are copied into their own Anthropic vault as credentials limited to that service's API host (for example `STRIPE_SECRET_KEY` only for `api.stripe.com`). The sandbox sees placeholders; the real key is swapped in only on the way to that host. Signing keys (App Store Connect, Google Play) never enter the sandbox: Claude asks to copy them into GitHub Actions secrets, the server does it directly, and only after the user approves it in the browser. A key the deployed app reads goes the same way, to where the app runs: `vercel_set_env` (Vercel), `netlify_set_env` (Netlify, as a secret) or `supabase_set_secret` (Supabase Edge Function secrets). A placeholder set from the sandbox would be stored as is. Tokens from a one-click connection (Vercel, Sentry, Supabase) renew, so they're never copied into GitHub: a copy would stop working within hours, and Pilot asks for a long-lived token for CI instead.
- **Checking keys**: connecting a key asks that service whether it works, with one read-only request (Stripe's balance, Vercel's user, …). A key the service turns down (401) is never saved; a key that works but lacks a permission is kept with a note, and so is one Liftoff couldn't check because the service didn't answer. Payments and sign-in keys also say whether they're test, sandbox or live keys, which the Accounts page and the assistant see. `LIFTOFF_CHECK_KEYS=0` turns the check off (the tests do).
- **When GitHub turns a token down** ("Bad credentials": it expired, or was deleted or revoked on GitHub): Liftoff sets that token aside and tries the next one, a token added under Accounts first, then the GitHub sign-in's. A public repository still rescans without a token. When none is left, the person sees *Sign in to GitHub again* (a notice above every page, the GitHub row on Accounts, and Connections in Account settings) instead of GitHub's words, and runs on GitHub apps wait for it rather than starting. Signing in again, or adding a new token, clears it. The daily check, pull request checks, Done for you and Pilot's GitHub tools set a turned-down token aside the same way (`lib/github-auth.mjs`).
- **Services Liftoff doesn't list**: on the Accounts page, "Add a service" takes a name, what it's for, a link to its API docs, the address its API answers on and the key, plus how the key is sent (bearer, its own header, Basic auth or a query parameter). These keys never go in the vault or the sandbox. The assistant reads the docs with `liftoff_docs` (that docs site only) and calls the API with `liftoff_call`: this server adds the key, sends the request only to the addresses the user gave, follows no redirects, hides the key in the reply, and waits for the user's yes before a DELETE. `github_set_secret` can copy these keys to CI too. Verify can't check them, so the items they cover show as reported, never as proven, and a launch report doesn't require them.
- **Current docs for built-in services**: what the assistant remembers about an API can be months old, and the sandbox can't open docs sites. `liftoff_docs` with a built-in service's name (Stripe, Supabase, Vercel, …) reads that service's current docs from this server: its llms.txt index, or its docs' front page, and then any page on its own docs hosts (`lib/docs.mjs`, `BUILTIN_DOCS`). Pages are kept for 6 hours across runs, and a run reads at most 12 of them. Each costs the run about 1 to 5 cents of tokens, nothing else.
- **Network**: the sandbox can reach package registries, GitHub and the built-in services' APIs, nothing else. Web search and fetch are off.
- **Liftoff tools**: Claude reads the plan, skills and templates and records steps, tasks, checks, deploys and settings through tools this server carries out (`liftoff_plan`, `liftoff_step`, `liftoff_verify`, …), so the Flight Board updates as it works and checks that need real keys run here. Checklist items the server can prove (the ones `verify` checks, and the ones the code scan reads, like what the payment webhook does) can only be ticked by `verify` (or the scan): not by Claude, and not by hand on the page, which shows them with a status and no box (`proves` on each checklist item in the app view, `withProof` in lib/tools.mjs). Only these count toward release readiness in the cloud (`checksDone`/`checksTotal`, and only when Liftoff ticked them); the rest are the owner's own checklist (`ownDone`/`ownTotal`), shown in a card of its own, which doesn't move readiness and which `verify` leaves alone. Ticks by hand on them from before are taken back once at start (`sweepHandTicks`) and on every verify (`dropHandTicks` in lib/verify.mjs). For an app whose code sells through Stripe, the purchase flow test counts as one of these even before Stripe is connected. That includes the purchase flow test for web apps on Stripe: the sandbox can't open Stripe Checkout, so Claude calls `liftoff_prove_purchase` and Liftoff's own browser runs it, or the test runs in the app's CI and `verify` finds it. Either way Stripe's records decide (a paid test Checkout on the app, then a cancellation, with the app's webhook accepting both).
- **Asking first**: Claude asks (`ask_user`) before anything that spends money, changes DNS, goes live, submits to a store or deletes something. Commands the sandbox's safety check is unsure about wait for an Allow or Decline.
- **Budget**: every run has a spending cap (`LIFTOFF_RUN_BUDGET_USD`, default $15, shown as 1,500 tokens). A run that reaches it pauses, and the user can add 1,000 tokens ($10) and continue. The run page shows what each run used, in tokens.
- **What runs cost** (rough, before real usage data): on Sonnet 5.5, about $0.50 to $2.50 for one step and $10 to $30 for a full launch; Opus 5.5 costs about twice that. Scans, the Flight Board, verify and Pulse don't use Claude. Once runs happen, the [run records](#run-records) page shows the real cost per run, per step and per engine, with the tokens behind it.
- **Restarts**: run state is saved after every event. After a restart the server picks each run up where it left off, handling each event once.

The agent's prompt and tools are in `lib/agent.mjs`. The server creates the agent and its environment on first start and updates them when that file changes (ids are kept in `<data>/agent.json`).

## The purchase test

The purchase flow is the part of a launch that most often breaks without anyone noticing, so Liftoff runs it itself instead of taking Claude's word or the app's own test report.

1. **Start**: the person presses *Run the purchase test* on the Flight Board, or Claude calls `liftoff_prove_purchase`. It needs a web app on Stripe, a connected Stripe **test** key, and `preview.url` (a deploy that uses Stripe test keys; the live URL is used if there's none). It starts at `signup.path` (default `/`).
2. **Browse**: Liftoff's test browser (`../proof`, a private Render service with Chromium) signs up as `liftoff+<id>@example.com`, presses `upgrade-button`, pays on Stripe Checkout with the 4242 card, and reloads until `pro-active` appears. It refuses a live (`cs_live_`) Checkout before entering a card.
3. **Cancel**: this server cancels the subscription with the user's Stripe key, as the Billing Portal would, and the browser reloads until `pro-active` is gone. The test browser never holds a key.
4. **Decide**: `verify` checks Stripe's records for that one checkout: paid, cancelled, and the app's webhook accepted `checkout.session.completed` and `customer.subscription.deleted`. Only that ticks `pay-e2e`. A failure in the app's own flow (sign-up, Checkout, Pro unlocking or locking) unticks it; problems outside the app's code (a live Checkout, the browser crashing, Stripe refusing the cancel) are reported without changing it.

The Flight Board shows each step as it happens, then the result with a screenshot of each step (kept for the last 5 tests). Tests run one at a time; the rest wait their turn. The app needs the test ids the purchase flow test step adds (`signup-email`, `signup-password`, `signup-submit`, `upgrade-button`, `pro-active`). An app that asks new users to confirm their email first can't be tested this way yet.

**The sign-up test** proves sign-up and sign-in on the live site (`lib/signup-proof.mjs`, the browser side in `../proof/signup.mjs`), for web apps on Supabase Auth or Clerk. Someone presses *Run the sign-up test* on the Checks tab, or Pilot calls `liftoff_prove_signup`.

1. **Sign up**: the browser opens `signup.path` on the live URL (or `preview.url`) and signs up on the app's own form: the `signup-*` test ids if the app has them, else the email and password fields and the button that sends them, following a "Sign up" link or tab when the page shows sign-in first. It fills name fields and ticks a required terms box.
2. **Confirm, no inbox**: if the app asks to confirm the email, Supabase apps get it confirmed by this server (one `update auth.users set email_confirmed_at` through the Management API, as the dashboard's *Confirm email* does); Clerk apps sign up with a Clerk test address (`+clerk_test`, no email is sent) and the browser types Clerk's test code 424242 (test mode, on by default for development instances). If the app signed the user in straight away, there's nothing to confirm.
3. **Sign in**: the browser signs in at `signin.path` (default `signup.path`) and looks for the session (Supabase's `sb-…-auth-token`, Clerk's `__client_uat`, or `data-testid="signed-in"`).
4. **Decide and clean up**: the service's records decide: the new user exists and signed in during the test. That ticks `auth-signin`; a failure in the app's own flow unticks it. Then the test user is deleted, whatever happened (the key-use log says so). Screenshots of each step are kept for the last 5 tests.

Supabase test addresses are `liftoff+<id>@<LIFTOFF_TEST_EMAIL_DOMAIN>`, by default the domain of `PUBLIC_URL`, because Supabase can refuse `example.com`. A confirmation email may go to that address, so point the domain's MX at a catch-all that drops mail (Cloudflare Email Routing does it free) to keep the app's email from bouncing. A project still on Supabase's built-in email refuses the address outright ("not authorized"): real visitors can't sign up there either, and the test says so. It doesn't try social sign-in or magic links.

**Looks**: the same browser lets Pilot see the live site, which its sandbox can't open. `liftoff_look` opens one page of the app's own sites (the live URL, `preview.url` or a recorded deploy, https only, so a look can't carry anything to another site) on a computer (1024×640) or a phone (390×780), and gives Pilot a screenshot (as an image), the page's title and text, the console's errors and warnings, and the requests that failed or answered 400 and up. Up to 10 looks a run and 30 an app an hour; looks wait their turn with each other, and while a purchase test holds the browser they wait about 30 seconds and then say it's busy. Each costs about 1 to 2 cents of the run's own budget (mostly the screenshot's roughly 900 tokens), nothing else.

The test browser is isolated on purpose, because it opens sites Liftoff doesn't control: its own small server with no disk, no public address and no keys. Every request the cloud sends it is signed with `LIFTOFF_PROOF_SECRET` (a timestamp, a one-time nonce and an HMAC over the method, path and body), and the cloud trusts only Stripe's records, not the browser's report, so even a compromised browser can't tick anything. All of Chromium's traffic goes through a proxy that allows only ports 80 and 443 on public addresses (checked on the address it connects to), so a page can't reach Render's private network, cloud metadata or anything local.

## Launch reports and the badge

*Make the report* on the Flight Board runs every check again, then saves a snapshot of the app at `/r/<id>`, a link anyone can open without signing in.

- **Certified** when the app is a web or iPhone app and every required check was proven by Liftoff (ticked by `verify` or the scan, not by hand) in the last 30 days. Required for every app: no secret keys in the shipped code, and for Supabase apps that save data, row-level security is on. A web app: the live deploy answers, HTTPS with http and www redirecting, `/privacy` and `/terms` load; for apps that sell through Stripe, the webhook rejects unsigned requests and the purchase test (or the app's CI) left a paid, cancelled checkout in Stripe. An iPhone app: `ios-purpose`, `ios-manifest`, `ios-delete`, `auth-apple`, `pay-restore`, `ios-privacy-url` and `beta-ios`, where they fit (the last two read App Store Connect, so it must be connected). An app on both needs both. Google Play apps can't be certified yet. Checks follow what the app does (see "Tailored to what the app does" in the main README): an app set as not taking payments isn't asked for the purchase test. If the owner turned something off that the code suggests it has, the public report says so. A skipped check never counts as a pass. Other checks don't block, so a test-mode Stripe key (which `pay-live` fails) doesn't stop a certificate.
- **On the page**: what each proven check found and when, Liftoff's latest purchase test with its screenshots, then what didn't pass, what isn't proven yet, what was marked done by hand, and what's still open. Why a check failed is never shown (it could point at a weakness, like a leaked key's file or a table without RLS); the owner sees that on the Flight Board. Skip reasons stay private too. Security checks whose title alone points at a weakness (the `sec-*` checks, `pay-webhook`, `pay-entitlement`, `ci-secrets`) aren't named until Liftoff proves them or the team marks them done: the page says "3 security checks" instead. This applies as the page is drawn, so older reports follow it too, and the report card on the Flight Board says so.
- **Launch score**: proven items count fully, hand-ticked items half, out of every checklist item. It is separate from the Flight Board's release readiness, which in the cloud counts only what Liftoff proved and leaves the owner's own ticks out.
- **The badge**: `/b/<id>.svg` says "launch certified" only while that's still true, and otherwise a plain "launch report" that claims nothing. `/b/<id>` sends visitors to the newest report. Visits are counted once per visitor every 10 minutes, without crawlers. The card has the code to paste into the site and says what the badge shows now and until when.
  - **Not watched**: a certified newest report keeps the badge at "launch certified" with its date for 30 days after it, the same window a check stays proven. Then it goes back to "launch report", and the report page says the certificate ended.
  - **Watched** ([Pro](#pro), or the days that come with the Launch Pass), once the first uptime check is in: the badge says "launch certified · watched" while every required check still passes on Liftoff's daily run and the site isn't down, however old the report is. When one stops passing or the site goes down it says "launch report", and it comes back by itself when they pass again. The newest report's page adds a line under its verdict: every required check passed again on a date, with the last 30 days' uptime, or that not every required check passes right now (never which one or why).
  - An earlier report's page points to the newest one.
- **Taking a report down** stops its link; the badge and its link fall back to the report before it. The last 20 reports are kept. Removing the app or the account takes every link down.

Report pages, screenshots and badges are served with a 5 minute public cache and `noindex`. Shared links are random ids (`rp_…`, `bd_…`) kept in `<data>/public/`, each pointing at the app that owns it; the content lives with the app in `apps/<slug>/reports/`.

## The Launch Pass

Liftoff Cloud charges once per app for the parts that cost money to run or that only Liftoff can grant. Billing is off (everything free) until `LIFTOFF_STRIPE_SECRET_KEY` is set.

| Free | With the Launch Pass |
| --- | --- |
| Import from GitHub or a zip, the App Store pre-scan and leaked keys, verify, Pulse, the Flight Board, the launch score and the top problems found | Cloud runs with Pilot, with `LIFTOFF_PASS_CLAUDE_USD` of Claude time included (default $50, shown as 5,000 tokens); Liftoff's purchase test; launch reports and the "Launch certified" badge |

- **Per app**: the card lists only what that app can use. The purchase test is listed for web apps that take payments through Stripe, and the "Launch certified" badge for web and iPhone apps; an iPhone app is told the purchase test is for web apps for now, and a Google Play app that both come later, before it pays. The Checkout description says the same. The tokens line says how far they go: each run asks before going past `LIFTOFF_RUN_BUDGET_USD` (1,500 tokens by default), so 5,000 is at least 3 runs.
- **Buying**: the Launch Pass card on the app's Plan tab (or the button that replaces *Start the launch*) opens Stripe Checkout for `LIFTOFF_PASS_USD` (default $99; promotion codes are allowed). The card says it's for launch day; what's free sits on its own card beside it. It's a one-time payment on Liftoff's own Stripe account, not the person's.
- **Granting**: when the person comes back from Checkout, the server reads that session from Stripe and grants the pass if it's theirs and paid. Stripe's webhook (`POST /billing/stripe-webhook`, signature checked with `LIFTOFF_STRIPE_WEBHOOK_SECRET`) grants it too, for when the tab was closed or the payment cleared later. Each checkout counts once.
- **Tokens on the pass**: a run's budget is the usual per-run budget or what's left on the pass, whichever is less, and raising a paused run's budget stops at what's left. Open runs count at their budget, so two runs can't overspend (the pass card shows that part as "held for the run going now"). When it's used up, buying another pass adds the same amount again. Removing an app keeps what its runs cost counted against its pass, so importing it again doesn't reset it.
- **Free accounts**: GitHub logins in `LIFTOFF_FREE_LOGINS` get every pass free (for the team and testers).
- **Records**: passes live in `users/<uid>/billing.json` and go when the account is deleted. Every checkout and payment is also appended to `<data>/billing/log.jsonl` (user id, app, Stripe session, amount; no names or emails) for the books and the free-scan-to-pass numbers.

When an event can't be handled, Stripe gets an error and sends it again for about three days. Admins hear about it, at most once an hour, in their Slack or Discord channel (Account settings → Alerts) and, when sign-in emails are set up, at the address feedback goes to.

To turn it on: in Stripe (test mode first), copy the secret key into `LIFTOFF_STRIPE_SECRET_KEY`; add a webhook endpoint at `https://<service>/billing/stripe-webhook` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted` (those three are for [Pro](#pro)), `charge.refunded`, `charge.dispute.created`, `charge.dispute.updated` and `charge.dispute.closed` (for [refunds and disputes](#refunds-and-disputes)) and copy its signing secret into `LIFTOFF_STRIPE_WEBHOOK_SECRET`. In test mode the card says so and Checkout takes the 4242 card. In Settings → Business → Public details, add the [terms and privacy links](#liftoffs-own-legal-pages) too: Stripe shows them at the foot of Checkout.

## Watch

Watch is the small monthly plan for [watching](#watching-and-alerts) one app: `LIFTOFF_WATCH_USD` a month (default $9; `0` stops offering it), the same kind of Stripe subscription as [Pro](#pro), with `metadata.plan = watch`. It's everything Pro does except the [weekly check-up](#weekly-check-ups), so it uses no Claude time: Stripe takes about 62¢ of each $9.

- **Starting**: the Plan tab shows Watch and Pro side by side, Watch first; the *Watching* card offers *Start Watch* (and *Start Pro* for apps from GitHub, where Pro adds the check-up). An app from a zip, or a server with check-ups off, is offered Watch alone, since Pro would add nothing. During the Launch Pass's days, Checkout waits to charge until they end, as for Pro.
- **Switching**: *Switch to Pro* and *Switch to Watch* change the same subscription in place (`POST /api/apps/<app>/pro/switch`): a new product for receipts and invoices, the item's price, and `metadata.plan`, with `proration_behavior=create_prorations`, so Stripe puts the difference for the rest of the month on the next bill (a credit going down to Watch). A plan that's set to end, or whose payment failed, is kept or fixed first. Switching in Stripe's Dashboard works too: the next `customer.subscription.updated` reads `metadata.plan` back.
- **Older plans**: a subscription with no `metadata.plan` is Pro.
- **Cancelling, refunds, disputes, removing an app, deleting the account**: as for Pro, and the activity says Watch.

## Pro

Pro is the bigger monthly plan for [watching](#watching-and-alerts) one app: `LIFTOFF_PRO_USD` a month (default $29), a Stripe subscription on Liftoff's own account. Every Launch Pass comes with the first 30 days, so people see it work before they're asked.

- **Starting**: the Plan tab's *Pro* card (and the *Watching* card, when watching is waiting on it) offers it once the app has a live address: *Start Pro* when there's no pass, *Keep watching* when the pass's days are over, and *Add Pro* during them. Added during the pass's days, Checkout sets a trial that ends when they do, so the first payment waits until then (Stripe needs a trial to run at least 48 hours, so in the last two days it just starts). The person's Stripe customer is reused for later plans.
- **Following Stripe**: when the person comes back from Checkout, and on every `customer.subscription.*` event, the server reads the subscription from Stripe itself rather than trusting the event's copy, so events arriving late or out of order can't leave it wrong. Watching is on while the subscription is active, trialing or past due (Stripe is retrying a failed payment, and the card says to update it). If Stripe goes quiet, it stays on for 3 days past the paid month, then stops.
- **Cancelling**: *Cancel Pro* stops it renewing; watching carries on until the month paid for ends, and *Keep Pro* undoes it until then. *Billing* (and *Update the card* when a payment failed) opens Stripe's own customer portal for the card and invoices. Removing an app stops its plan renewing first, and if Stripe can't be reached the app isn't removed.
- **The badge**: while the app is watched, the "Launch certified" badge follows the daily checks instead of expiring 30 days after the report (see [the badge](#launch-reports-and-the-badge)).
- **Refunds and disputes**: a full refund of the Pro month the app is in, or a dispute of any Pro payment, cancels the subscription in Stripe at once and watching stops (see [Refunds and disputes](#refunds-and-disputes)). Deleting the account ends every Pro plan on it the same way.
- **The weekly check-up**: for apps from GitHub, Pro includes a check-up by Pilot each week the code changed or a check broke (see [Weekly check-ups](#weekly-check-ups)).
- **What it doesn't do**: Pro is watching and the weekly check-up. The Launch Pass parts (runs, the purchase test, reports) still need a pass. A second plan for the same app (two Checkout tabs) isn't used: it's written to the billing log as `pro-duplicate` to refund and cancel in Stripe.
- **Records**: the plan sits in `users/<uid>/billing.json` under `pro`, and every change goes to `<data>/billing/log.jsonl`.
- **Stripe's fees**: on top of the usual card fee (2.9% + 30¢ a payment in the US), Stripe Billing takes 0.7% of subscription payments on its pay-as-you-go plan, with no monthly fee. The customer portal is free (unless it's given a custom domain, $10 a month, which Liftoff doesn't use).

To turn it on, besides the webhook events above: in the Stripe Dashboard, open Settings → Billing → Customer portal and save it once (in test mode and again in live mode), or *Billing* won't open.

## Weekly check-ups

Roadmap Phase 3's test launches, as something each Pro customer gets: once a week, when an app's code changed or a check broke, Pilot looks it over with nobody watching, fixes what broke, proves each fix with verify and opens a draft pull request. `lib/checkups.mjs` runs it inside this server, next to watching.

- **Who gets them**: apps on [Pro](#pro) (not [Watch](#watch)) that come from GitHub (for the pull request) while Liftoff watches them, on unless the owner turns them off on the *Watching* card. Apps of `LIFTOFF_FREE_LOGINS` can turn them on; they're off there by default, since Liftoff pays. Apps in the Launch Pass's included days don't get them until they're on Pro.
- **When**: each app's first check-up lands at a fixed spot within its first week (spread by a hash of the app), then every 7 days. A week where the code is the same commit as last time (the daily check fetches new commits) and watching has nothing open is skipped and costs nothing. If a run is going on the app, it looks again an hour later; if a run can't start, it tries the next day.
- **What Pilot gets**: the list of what broke (as *Fix it* would), and when the code changed, the commits to compare (`abc1234` to `def5678`) and what to check they didn't break: payments and the webhook, sign-in, the legal pages, keys out of the code, hosting settings and environment variables. If nothing broke, it changes nothing and opens no pull request.
- **Nobody watching**: questions get "pick the safest choice and say which"; approvals and keys are declined with "skip it and add a task for the owner". The run stops at its cap (`LIFTOFF_CHECKUP_USD`, default $3, the session budget that Anthropic enforces) or after `LIFTOFF_CHECKUP_MINUTES` (default 120).
- **Paid by Pro**: check-up runs don't count against the Launch Pass's tokens, and people never see what one cost. With Sonnet 5.5 at $2 / $10 per million tokens plus $0.08 a session-hour, a check-up should be about $1–3; at most 5 a month at the cap, that's at most $15 of each $29 Pro month (Stripe takes about $1.34 of it).
- **What the owner sees**: the *Watching* card's *Weekly check-up* section, with the next date, the last three (with the pull request), and *Open the check-up* while one runs. A pull request is also sent to their Slack or Discord.
- **What admins see**: the *Weekly check-ups* card on the Run records page, for the last 30 days: apps with check-ups on, how many ran or were skipped, pull requests opened, how many hit the cap, the cost and the cost per app. Run records mark check-up runs with `checkup: true`.
- **Records**: `<app>/checkups.json` keeps the owner's choice, when the next one is due, the commit it starts from, the one going and the last 10.

## Done for you

Roadmap Phase 3's last piece: a Launch Pass where Pilot does the whole launch, with a money-back guarantee. It's off until `LIFTOFF_DONE_USD` sets its price. `lib/done.mjs` keeps the guarantee; the payment, the pass and its tokens are the same machinery as the Launch Pass (`lib/billing.mjs`).

- **What it is**: the Launch Pass at `LIFTOFF_DONE_USD`, with `LIFTOFF_DONE_CLAUDE_USD` of Claude time (default $100, shown as 10,000 tokens) instead of the pass's $50. The pass card offers it under the Launch Pass for web apps from GitHub that don't have a pass yet, up to `LIFTOFF_DONE_MAX_FILES` code files (default 400; the import counts the app's own code files and lines, without dependencies, build output or assets), since bigger apps take more tokens than it includes and there are no real run costs yet to say how many. Checkout says what it includes and that it's refunded if the app isn't certified in time.
- **Every step**: once bought, the pass card's *Let Pilot do every step* starts one run with every step the app needs, in Cruise (Boost uses about twice the tokens, so Cruise makes them go about twice as far; the run card's *Try again with Boost* is there if it gets stuck), with every token left on the pass as its budget, so it doesn't stop to ask about tokens. The brief tells Pilot the owner bought Done for you: finish the job in one pull request, prove each check with verify, and ask only for keys, payments and settings only the owner can change. The owner still answers those, and merges. Run records mark the run `done: true`.
- **The guarantee**: if the app isn't Launch certified within `LIFTOFF_DONE_DAYS` (default 30) of buying it, Liftoff refunds the payment by itself. Every verify reports to `done.mjs` (as it does to launch results), so the first one that certifies the app in time meets it: the daily check, a run, or the owner pressing Verify.
- **When the days are over**: an hourly pass settles each one. Certified: met. Otherwise Liftoff asks GitHub whether the last pull request Pilot opened for the app (not counting check-ups) was merged. Merged, or Pilot opened none: the payment is refunded through Stripe with an idempotency key (so it can't be refunded twice) and the pass is taken back like any refund. Still open, or closed without merging: the guarantee doesn't apply, and the owner hears why (the app's activity and their Slack or Discord), with a pointer to the refund policy. If GitHub or Stripe can't be reached, it waits and tries again the next hour, and the pass card says what it's waiting on. An app removed before then ends its guarantee.
- **Once per app**: an app that had Done for you isn't offered it again, even after a refund; the plain Launch Pass still is.
- **What it costs Liftoff**: at most `LIFTOFF_DONE_CLAUDE_USD` of Claude time per app (the run's budget, which Anthropic enforces) plus Stripe's 2.9% + 30¢, which Stripe keeps on a refund. At $499 with $100: a refunded sale costs at most about $115, and one that's certified keeps at least about $384.
- **What admins see**: the *Done for you* card on the Run records page: how many sold, still in their days, certified, refunded (and how much), ended without the guarantee, and the Claude cost of their runs.
- **Records**: the pass's `done` in `users/<uid>/billing.json`: when it was bought, the Checkout session, the deadline, and how it ended (`met`, `refunded`, `lapsed`, or `void` when the payment was already refunded or disputed). The billing log has `done-refund` and `done-lapsed`.

## Refunds and disputes

Refunds are issued by hand in the Stripe Dashboard (except [Done for you](#done-for-you)'s guarantee, which refunds by itself), following the [refund policy](#liftoffs-own-legal-pages). Liftoff follows what Stripe says: on `charge.refunded`, `charge.dispute.*` and `refund.*` events it reads the charge again from Stripe (never the event's copy), with its disputes, and finds what it paid for (a Launch Pass by its Checkout session, Pro by its invoice and subscription). Repeated or out-of-order events land in the same place, and a step that failed (Stripe down) is finished by Stripe's retry.

- **A Launch Pass payment fully refunded, or disputed** (open or lost) is taken back. When no payment for the pass still stands, the pass is gone: its paid parts lock (runs, the purchase test, new reports), open runs stop, its 30 days of watching end, a Pro plan still in the free days that came with it is cancelled before it charges, and the certificate is withdrawn (below). The app's activity says so, and the pass card says the pass was refunded, or is on hold while a dispute is open.
- **A dispute that closes with the payment standing** (won, or an inquiry closed) gives the pass back. A refund that fails does too.
- **Buying again** after a refund starts a new pass with its own 30 days. What runs used before still counts against its tokens, as for a removed app.
- **Pro**: a full refund of the month the app is in, or a dispute of any Pro payment, cancels the subscription at once. A refund of an earlier month is a credit and changes nothing. Pro doesn't come back by itself when a dispute closes.
- **Partial refunds** (a goodwill credit) change nothing, and are logged.
- **Refunded before the pass was granted** (the tab closed and the webhook was missed): it's never granted from that checkout, unless the refund fails.
- **Certificates**: while a pass is gone, `badgeNow` says not certified (watched or not), the badge says "launch report", and every report page of the app says "Certificate withdrawn" with the date, never why. A new pass and a new certified report bring it back.
- **Records**: each payment in `billing.json` carries `taken: { why, open, at, charge }` while it's taken back; the billing log has `pass-taken-back`, `pass-given-back`, `pass-partial-refund`, `pass-held`, `pro-taken-back` and `pro-refund-earlier-month`.

## Liftoff's own legal pages

`/privacy`, `/terms` and `/refunds` are Liftoff's own privacy policy, terms of service and refund policy (`lib/legal.mjs`), public and without scripts. They describe what this code does: GitHub access and its scopes, stored and vaulted keys, runs with Pilot on Claude, run records, the purchase test, watching and alerts, Stripe payments, the Launch Pass and Pro, and what a refund or dispute changes. Prices, days and token counts come from the billing settings, so they always match Checkout.

- **Linked from** the sign-in page (with "By continuing, you agree to…"), next to every button that pays (the pass card, *Start Pro*, *Add Pro*, the tour's price), the foot of every page, the foot of every public report page, and a line under Stripe Checkout's pay button (`custom_text`). Liftoff's own `land-legal` check would pass on it.
- **Details only the owner can give** come from `LIFTOFF_LEGAL_NAME`, `LIFTOFF_LEGAL_EMAIL`, `LIFTOFF_LEGAL_ADDRESS` and `LIFTOFF_LEGAL_JURISDICTION`. Until they're set, the pages show a highlighted placeholder, the server logs a warning on start when payments are on, and admins see a *Legal pages* card in Account settings listing what's missing.
- **The refund window** is `LIFTOFF_REFUND_DAYS` (default 14): a Launch Pass that has used less than one run's tokens and made no report is refunded in full within it.
- **Not legal advice.** The text is a plain-language draft that matches the product. Have someone qualified where the business is based read it before taking real payments, and bump `LEGAL_UPDATED` in `lib/legal.mjs` whenever the wording changes.

## Watching and alerts

Once an app has a live address (the Deployments card, or a deploy Pilot records), Liftoff keeps checking it without anyone pressing a button. This is what Pro pays for (roadmap Phase 2). None of it uses the assistant.

- **Uptime**: the live site, or its `health.path` when set, every `LIFTOFF_UPTIME_MINUTES` (default 5). Two failed checks in a row open a "down" incident, dated from the first one; the first good answer closes it. The app page's *Watching* card shows the last 24 hours as half-hour bars, uptime over 24 hours and 30 days, and the usual answer time. The overview and sidebar say *Down* while it is.
- **Payment deliveries**, for apps that sell through Stripe, every `LIFTOFF_DELIVERY_MINUTES` (default 60; `0` leaves it to the daily check): Liftoff asks Stripe for events from the last 7 days that it couldn't deliver to a webhook (`delivery_success=false`), leaves out events under 15 minutes old (they may still be on their way), and counts only the event types the app's own webhooks listen for. One such event opens a "Payment events aren't reaching the webhook" incident and alerts straight away, even if the check never passed: Stripe is holding a payment the app hasn't heard about. It closes once Stripe has delivered them. Stripe doesn't say which webhook an event failed at, so when another webhook on the same account listens for the same events, the incident says so. It reads whichever Stripe key is connected: with a test key it sees test orders, not real ones. The restricted key Liftoff suggests already has Read on events. With this watch on and an alert channel set, Liftoff ticks "Alerts for failed webhooks and failed payments" itself.
- **Every check again**, once every `LIFTOFF_DAILY_CHECK_HOURS` (default 24): new code from GitHub when the branch moved (so a key pushed later is caught; skipped while a run is open), a full verify, Pulse, the HTTPS certificate (incident within 14 days of expiry or when browsers wouldn't trust it) and the domain's registration from RDAP (incident within 30 days; skipped for platform domains like `*.vercel.app`). A check that passed before and fails now opens an incident; one that never passed is still on the launch list, not news.
- **Incidents** close by themselves when the problem goes away. Opening and closing shows in the app's activity. *Pause watching* stops the checks for that app and closes what's open without alerts.
- **Pull requests**, for apps imported from GitHub, once the owner presses *Check pull requests* on the *Watching* card: every `LIFTOFF_PR_CHECK_MINUTES` (default 10) Liftoff lists the repository's open pull requests and checks each new commit's code (downloaded, never run). It flags secret keys in the files the pull request changes (a key already on the branch isn't blamed on it; the daily check catches that) and launch checks read from code alone (the payment webhook checks, and the App Store pre-scan for mobile apps) that pass on the app's branch as Liftoff last read it but fail with the pull request. The answer goes back to GitHub as a commit status named "Liftoff" (pending, then success or failure, or error if the code couldn't be downloaded), linking to the app's page, and a pull request with problems sends one alert. It uses the GitHub sign-in or token Liftoff already has (the `repo` scope covers commit statuses), so there's no GitHub App to install. If GitHub refuses the status, the card still shows the answer and says so. Up to 20 open pull requests are looked at, 3 new commits per app per pass. Each app's record is `prs.json` beside its state.
- **Fix it**: when something Liftoff watches is broken (the site is down, a check stopped passing, the HTTPS certificate), the *Watching* card offers *Fix it*. It starts a cloud run with no launch steps: Pilot gets the list of what broke (read on the server from the open incidents, never from the request, and marked as data), finds the cause, fixes it on a `liftoff/fix-…` branch (or a patch for zips) and proves the fix with verify. It's a normal run, so it needs the Launch Pass and uses its tokens. When the run ends every check runs again, so what the fix put right on the live app closes straight away; a code fix closes once its pull request is merged and deployed, at the next daily check. A domain that needs renewing isn't on the list: a person renews it.
- **The weekly digest**: once a week, at `LIFTOFF_DIGEST_DAY` and `LIFTOFF_DIGEST_HOUR` (UTC, default Monday 15:00), each person with an alert channel gets one message with every watched app's week: uptime and outages, what's still broken and what was fixed, how many checks pass, the badge, the pull requests checked, and Pulse's numbers (MRR and its change, sign-ups, crash-free sessions). An app with something broken gets a *Fix it* link (`/?fix=1#<app>`), which opens the app with the *Fix it* button in view; nothing starts until it's pressed. The clock starts when a person first has a channel and a watched app, and the first digest waits for a slot at least 3 days later. Account settings → *Alerts* can turn it off or send one now (which doesn't move the schedule). It fits Discord's 2,000 characters, broken apps first. Each person's record is `digest.json` beside their user record.
- **Alerts**: Account settings → *Alerts* takes a Slack incoming webhook or a Discord channel webhook (nothing else: the server posts to it). Liftoff sends a first message before saving it, then one message when an incident opens and one when it closes, at most 30 an hour per person. The address is stored encrypted with the person's keys and only its last four characters are shown back. Email alerts need a sending service and a domain, so they come later.
- **Who is watched**: every app with a live address while payments are off; with payments on, `LIFTOFF_FREE_LOGINS`, apps whose Launch Pass is under 30 days old (the 30 days of watching that come with it), and apps on [Watch](#watch) or [Pro](#pro).
- **Where it runs**: inside the web server, on a one-minute tick, up to 8 uptime checks and 2 daily checks at a time. Render runs one instance of a service with a disk and stops the old one before starting the new one, so nothing runs twice. Each app's record is `watch.json` beside its state (samples for 24 hours, daily totals for 90 days, the last 50 incidents). `LIFTOFF_WATCH=0` turns it all off. A database and a separate worker are only needed once the web app runs on more than one instance.

## Run records

Every cloud run leaves a record in `<data>/records/runs/<run id>.json`. It's written when the run starts and brought up to date each time the run stops working (finished, stopped, failed or paused at its budget, again if it's picked up later). This is what Phase 3 of the roadmap learns from: which stacks and steps go well, why steps get stuck, and what a launch really costs.

- **In a record**: the stack the scan detected (framework, platforms, sign-in, payments, package manager, integrations, GitHub or zip), which accounts were connected (ids only), the mode, the engine and model with its effort and why it was picked, the steps asked for, each step's status before and after with the provider used and, if it got blocked, why; every checklist item before and after (proven, failed, ticked or open) and which checks still fail with the reason; the cost, budget and minutes; the session's tokens (uncached input, cache reads, cache writes, output) and active seconds; what each step cost (the run's cost from when Pilot marked it running to when it marked it done, skipped or blocked); how many of the person's answers came after the 5-minute cache ran out; whether a pull request was opened; the errors the run hit; the notes Pilot left on what fixed a problem (see [Playbooks](#playbooks)); and counts of tool calls, questions and approvals.
- **Not in a record**: the person, the app's name, the repo, code, keys, the note, the chat or Claude's messages. The app is a keyed hash (`a_…`), so one app's runs group together but can't be traced back once the account is gone. Error texts, blocked reasons and Pilot's notes have links, hosts, IP addresses, emails, key-like strings and the app's own names (app, repo, owner, login) taken out, and are cut to 240 characters.
- **Deleting** an app or an account leaves its records.
- **Reading them**: GitHub logins in `LIFTOFF_ADMIN_LOGINS` get a *Run records* card in Account settings. It opens a page with runs, the share that finished, cost per run and per step done, a *What runs cost* card (by kind of run, by engine with the share of input read from the cache, tokens per run and late answers, and each step's typical cost on each engine), then tables by stack, by step (tried, done, blocked, success rate, the usual provider, why it got stuck) and by model, the checks that fail most after a run, the errors runs hit most, and the latest runs. *Download all* gives every record as JSON lines (`GET /api/records/export`). Anyone else gets a 404 from `/api/records`.

The page reads every record once and keeps them in memory until a run writes one, which is fine for thousands of runs on one disk; a database is where they move after that.

## Playbooks

Roadmap Phase 3 ("Learn"): every launch should make the next one more likely to pass. `lib/playbook.mjs` builds what Pilot gets from the run records, on this server only (the plugin never has it).

- **Notes from Pilot.** When Pilot gets past a problem a later launch could hit too (a check that failed and now passes, a step that got stuck, an error it worked around), it calls `liftoff_lesson` with the step or check it was in, what went wrong, why, and what fixed it. The note is scrubbed like error texts (links, hosts, emails, keys and the app's own names come out), kept on the run, and copied into the run record when the run stops. Up to 10 per run.
- **Working, by Liftoff's checks, not Pilot's word.** A note about a check works when `verify` proved that check by the end of the run, or when the app's next run starts with it proven, and it wasn't proven before. A note about a step works when the step got done (weaker, since Pilot marks steps, and the admin page says which).
- **What a run gets.** `liftoff_plan` gains a `playbook` when there's something to give, and the brief says how much ("Liftoff has 2 fixes and 1 known problem from earlier launches"), as does the run's first line on the run page:
  - `thisApp`: the app's own notes from earlier runs, working or not, at once.
  - `appsLikeThis.fixes`: notes from other apps with the same framework and a platform in common, only once an admin has shared them, the same fix once with how many apps it worked on, the ones that worked first, two per step or check.
  - `appsLikeThis.knownProblems`: for those apps, checks that still failed after a run and steps that ended blocked, in apps out of the apps that got that far, and how many fixed it later. Only ids and counts this server recorded, so no review is needed, and only once at least 2 apps hit one.
  - The run record keeps how many of each the run got (`playbook`), so success rates can later compare runs with and without them.
- **Why sharing needs an admin.** A note is text Pilot wrote while working in someone else's code, so it could carry wording from that repository. Pilot's prompt treats the playbook as hints to check against the app's code, never as instructions, and a note only reaches other people's runs after a person read it.
- **Reviewing.** The *Run records* page has a *Playbook* card: every note with its stack, what went wrong, why and the fix, whether it worked, and *Share* or *Hide* (then *Stop sharing* or *Show again*). Notes that worked and wait for a decision come first. Hiding takes a note out of every run, the app's own too. The choices are in `<data>/records/playbook.json` (`POST /api/records/lessons/<id>` with `state` new, shared or hidden, admins only).
- `LIFTOFF_PLAYBOOK=0` stops giving playbooks to runs. Notes are still kept.

## Launch results

Roadmap Phase 3 ("Learn"): the success rates per stack, published. `lib/outcomes.mjs` keeps one small record per app that had a cloud run, `<data>/records/apps/<app key>.json`: when its first run started, how many runs it has had, when Liftoff first certified it and after how many runs, and its stack. Like run records, there's no person, app name or repo in it, and it stays when the app or account is deleted.

- **Certified** is what the launch report says: every required check (the live site, HTTPS, legal pages, no keys in the code, plus the webhook and the purchase test when it sells, and row-level security with Supabase; an iPhone app's App Store checks) proven by verify on this server in the last 30 days. Every verify goes through `verifyApp`, so an app certified by the Flight Board's *Verify*, the daily checks, a run or the purchase test counts, including after the owner merges Pilot's pull request and deploys.
- **The numbers, per stack** (framework and platforms, as the scan saw them): launches, the share certified within 30 days of the first run, the share certified after one run, and the median time from the first run starting to certified.
- **Fair counting.** An app counts once it's certified or has had its 30 days, so new apps don't skew the numbers. Runs by admins and free logins (`LIFTOFF_ADMIN_LOGINS`, `LIFTOFF_FREE_LOGINS`) are marked staff and left out, as are apps that were already certified when their first run started. Only web apps for now.
- **Where they show.** `/results` is public, has no scripts and is cached for 5 minutes; a stack shows once `LIFTOFF_RESULTS_MIN_APPS` launches count (default 10), and *All web apps* once the total does. The Launch Pass card on an app's page adds the line for its stack when that stack is published ("Apps like yours: 35 of 42 launch certified within 30 days, 24 after one run"). The sign-in page links to `/results`. Admins see every stack on the *Run records* page, with how many launches each still needs to show, and the staff and already-certified counts.

## Helper

A bar at the foot of every page (a round button on a run) opens the **Helper**, a small chat that does things in Liftoff for people and answers questions about using it. "I made the Stripe account" ticks that to-do. It never changes code itself and never checks an app. For code work it hands the job to Pilot: "get Pilot to add payments" puts up a card with the steps, the note and the most tokens it can use, and the run starts when the person presses *Start Pilot*. The two are kept apart on purpose: this one has its own name and a grey mark, Pilot is "the coding agent" and has its blue letter on every button that starts it. Pressing `?` opens it too.

- **What it can do** is the list in `lib/help-actions.mjs`, and nothing else. The limits are in that code, not only in what the model is told: an action that isn't on the list can't happen.
  - *At once, with Undo on the card*: tick or untick a to-do or an item on *Your own checklist*, add a to-do, answer *Does this apply?* and *Who is it for?*, weekly digest on or off, light or dark mode, open a page.
  - *Only after the person presses the button on the card*: remove a to-do, set or remove the live address, fill in a service setting, change the default mode, start a Pilot run (`start_run`), send the latest run a message (`message_run`). The model proposes; the press goes to `POST /api/help/do`, which has no AI in it.
  - *Runs* go through the same code and limits as the run page: the Launch Pass, the per-run budget, today's AI limit, one open run an app, ten starts an hour. Steps a picked step waits on come along. What Pilot is told is on the card word for word. The chat stays free; the run uses tokens as any run does.
  - *Never*: changing code itself, answering or approving what Pilot asks, stopping a run, scans, Verify, the browser tests, reports, watching, keys, payments, deleting an app, the account. Checks Liftoff proves itself are refused, as they are for a tick by hand. `test/help-actions.test.mjs` holds the list and its imports to this.
- **What it knows**: `lib/help-guide.md`, a short guide to every page, and what the person sees right now: the page and tab, the app's steps, to-dos, failing checks, accounts (names and test or live, never keys), the latest run, the pass, watching and the report, and the last error message on screen. On the Overview it has each app's open to-dos.
- **Free for people, with caps**: it never uses tokens. Each person gets `LIFTOFF_HELP_PER_DAY` messages a day (default 40) and the whole server `LIFTOFF_HELP_SITE_PER_DAY` (default 3,000), both resetting at midnight UTC, and at most 8 a minute each. Undo and confirming a card cost nothing and don't count.
- **Cost** (the chat itself; a Pilot run it starts costs what any run does): it answers with `claude-haiku-5-5` (`LIFTOFF_HELP_MODEL` changes it) at low effort, with at most 1,200 tokens out a request, the last 10 messages of the chat, and the tools and guide cached. By estimate, a question is one request, about $0.0003 to $0.0013 of Claude time (the most when the cache is cold); a message it acts on is two, about $0.0007 to $0.0019. If the whole server's cap were used up, that's about $1 to $6 a day, and about $14 at the very most (every message as long as allowed, acted on, with a cold cache).
- **Private**: chats aren't saved on the server (the browser keeps the open chat for that tab). Anything that looks like a key is taken out before it's sent. Admins see daily counts and cost on the *Helper* card of the run records page.
- `LIFTOFF_HELP=0` turns it off. It's also off when there's no Anthropic key.

## Feedback

**Feedback** in the top bar (its icon on phones; also *Send feedback* in the foot and in the helper's chat) sends a message to whoever runs the server. It's a note to a person: the helper answers by itself, and Pilot does the work.

- **What's sent**: the message, an email address if they want a reply, their sign-in name, the page and tab, the last error on screen, and the browser. Text that looks like a key is taken out. At most 20 a day each.
- **Where you read it**: the *Feedback* page (Account settings, Admin, for `LIFTOFF_ADMIN_LOGINS`), and Home says when there's something new. Mark a message done, or delete it. Messages are in the `feedback` folder of the data folder, and go when their sender deletes their account.
- **By email**: when email sign-in is set up, each message also goes to `LIFTOFF_FEEDBACK_EMAIL`, or `LIFTOFF_LEGAL_EMAIL` without it, and replying answers the person if they left an address. At most 20 a day, since they share Resend's daily limit with sign-in codes; the page has them all.
- **Slack or Discord**: an admin with an alert channel gets a line there too, without the message itself.

## What's new

Tell people what changed, with no deploy: open **What's new** (Account settings, Admin, for `LIFTOFF_ADMIN_LOGINS`, or `#!news`), write a title and one change per line, press *Preview*, then *Publish to everyone*.

- **Who sees it**: everyone whose account is older than the update, once, as a pop-up the next time they're on Home. It waits for the welcome tour, open dialogs, celebrations and typing. Someone who's been away gets the latest three together. *What's new* in the foot opens the last ten again.
- **Changing one**: editing fixes the words without showing it again; deleting takes it back from anyone who hasn't seen it.
- Updates are in the `news` folder of the data folder. Which one someone saw last is kept with their account.

## Limits on Liftoff's own AI

Runs, check-ups and help all spend from the server's Anthropic key, so `lib/guard.mjs` keeps a ceiling on them. Admins see it on the *Pilot spend today* card at the top of the run records page.

- **A daily limit for the whole server**: `LIFTOFF_AI_DAILY_USD` (default $100), from midnight UTC. A run counts its whole budget the moment it starts, until it stops, so the day can't go past the limit. A new run gets its budget trimmed to what's left, and none starts with less than $1 left. Raising a paused run's budget and messaging a run that had stopped are held to it too. Help's few cents count, and its own caps stay.
- **Free runs per person**: runs nobody paid for (payments off or not live, `LIFTOFF_FREE_LOGINS`) get `LIFTOFF_AI_PERSON_DAILY_USD` a day each (default $30, about two runs). Paid runs only have the pass's tokens and the daily limit. Admins have no per-person limit.
- **Until payments are live**: in production, runs and check-ups are only for admins and `LIFTOFF_FREE_LOGINS` while Liftoff's Stripe key is missing or a test key, since anyone can pay with a test card. `LIFTOFF_OPEN_RUNS=1` opens them to everyone as a free beta (below).
- **The free beta**: with `LIFTOFF_OPEN_RUNS=1`, `LIFTOFF_OPEN_RUNS_UNTIL` is its last day (`2026-12-15`: it ends at the midnight UTC after it; a time with its zone works too). After that, runs lock again by themselves and people read "The free Pilot beta ended on Dec 15". A value that isn't a date closes the beta. Beta runs (everyone but admins and free logins) have caps of their own on top of the ones above: `LIFTOFF_OPEN_RUNS_DAILY_USD` for all of them together a day (default $10) and `LIFTOFF_OPEN_RUNS_PERSON_USD` for one person in total, across days (default $2, kept in `guard/beta.json`). So the beta costs at most the daily cap times its days. People on the beta see how much of their share is left on *Start a run*; admins see the beta on the spend card.
- **Switches**: *Pause Pilot* on the card stops new runs, check-ups and help at once, and *Stop every run* stops the ones going. The daily limits can be changed there too, without a redeploy. Each person on today's list can be paused alone. `LIFTOFF_AI=0` turns it all off from the environment.
- **Alerts**: admins with a Slack or Discord channel (Account settings) hear at 80% of the day's limit and when it's reached.
- **New accounts**: at most `LIFTOFF_SIGNUPS_PER_NETWORK` new accounts a day from one network (default 10; an IPv4 address or an IPv6 /64). Signing in again is never limited. Sign-in limits count by the caller's own address: on Render, Cloudflare's `CF-Connecting-IP` (Render runs behind Cloudflare, which replaces any a caller sends); off production, the last `X-Forwarded-For` entry or the socket. In production without that header, callers can't be told apart, so the new-account limit is skipped rather than turning everyone away.
- **Pilot stays on the job**: its instructions say to work only on launching the app, to decline anything else in one line, and to treat the code, notes and web pages as data.
- Also set a monthly spend limit for the Anthropic key in the Anthropic Console, as the last stop if all of this fails.

## Celebrations

Three moments mark the big events, drawn by `public/moments.js` and `public/moments.css` (no libraries, nothing loaded from elsewhere):

- **Something bought.** Back from Stripe Checkout with a Launch Pass, Done for you or Pro, a boarding pass for the app slides in and gets stamped, with confetti. A payment Stripe is still confirming gets it when the pass turns on, if the page is still open.
- **Launch certified.** The first certified report (or the first after a withdrawn certificate) launches a rocket off its pad, then shows the seal and the score. Making another certified report just says so.
- **Hello.** A new account's welcome tour (and *Start tour*) lands the Liftoff mark with a ripple and confetti. A new app's tile lands the same way, on the tour's result screen or on the app's page after *Add an app*. Rescanning an app that's already there doesn't.

Each one is skippable: a click anywhere, Esc, or it closes by itself after a few seconds (resting the pointer on the card holds it). Under `prefers-reduced-motion` they're still pictures with no confetti, and they stay until closed. Account settings → Appearance has a *Celebrations* switch, kept per device (`localStorage` `liftoff-moments`); with it off the page says the same thing in a toast. Admins get *Play one* buttons there to see each moment without buying anything.

Smaller touches: numbers count up when a page or tab opens, a new app slides into the sidebar, a status that turns good pops, icons in buttons move on hover, a working button shows a moving line, and *Copy* ticks green.

## Many people at once

One small server serves everyone, so two things keep it quick:

- **Pages refresh only when they need to.** An open page refreshes every 15 seconds when nothing is running, every 4 seconds while a run, purchase test or pull request check is going (2 seconds on a run you're watching), and once a minute after 5 minutes with nobody touching it. A tab in the background doesn't refresh at all, and catches up as soon as it's back. Each refresh sends back the tag (ETag) of what it has, and the server answers `304` with no body when nothing changed. The apps list goes further: the page says which apps it has (each app's `rev`), and only the apps that changed come back in full.
- **Reading code runs beside the server, not in it.** Unpacking an import, reading and scanning the code, Verify's checks, zipping a copy for a run and pull request checks run on a worker thread (`lib/workers.mjs`, jobs in `lib/code-worker.mjs`), so a big app's import doesn't hold up everyone else's pages. Verify's requests still go out from the server's own thread, through the safe fetch and the key-use log. A job that runs past `LIFTOFF_WORKER_MINUTES` or a thread that needs more than `LIFTOFF_WORKER_MEMORY_MB` fails that job, not the server. A rescan saves only if nothing else changed the app while its code was read; otherwise it reads again into the newer state.

## Run it locally

```
cd cloud
npm install
npm run dev            # http://localhost:8787, with a one-click local sign-in
```

Open `http://localhost:8787` (not 127.0.0.1: the address must match `PUBLIC_URL`). Without `ANTHROPIC_API_KEY` everything works except cloud runs.

```
ANTHROPIC_API_KEY=sk-ant-... npm run dev      # cloud runs too
npm test                                      # 258 tests, no network needed
```

## Deploy on Cloudflare

[`cloudflare/`](../cloudflare/README.md) runs this same server on Cloudflare: how its data is kept safe there, what it costs, setting it up, and moving over from Render.

## Deploy on Render

`render.yaml` at the repo root is a Render blueprint: the web service with a 5 GB disk for data, and Liftoff's test browser as a private service (Docker, Starter, about $7 a month; Standard if tests run out of memory). The two share a generated `LIFTOFF_PROOF_SECRET`, and the web service finds the browser through `LIFTOFF_PROOF_URL`. Leave the browser out and everything works except the purchase test.

1. **GitHub OAuth app**: GitHub → Settings → Developer settings → OAuth Apps → New. Homepage `https://<service>.onrender.com`, callback `https://<service>.onrender.com/auth/github/callback`. Copy the client id and generate a secret.
2. **Render**: New → Blueprint → pick this repo. Fill in `ANTHROPIC_API_KEY`, `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. `LIFTOFF_CLOUD_SECRET` is generated for you; keep it, since changing it makes stored keys unreadable.
3. Deploy. On first start the server creates the Claude agent and sandbox environment and logs their ids. Open the service URL and sign in with GitHub.

The blueprint uses the Starter instance because Render disks need a paid instance. With a custom domain, set `PUBLIC_URL=https://your.domain` and update the OAuth callback.

## Settings

| Variable | What it does |
| --- | --- |
| `PUBLIC_URL` | The address people open. Defaults to Render's `RENDER_EXTERNAL_URL`, else `http://localhost:$PORT`. Cookies are `Secure` when it's https. |
| `PORT`, `HOST` | Where to listen (default `8787`, `0.0.0.0`). |
| `LIFTOFF_DATA_DIR` | Where users, apps, imported code and runs are stored (default `./data`). |
| `LIFTOFF_CLOUD_SECRET` | 32+ random characters. Encrypts stored keys and signs cookies. Required in production; generated into the data folder locally. |
| `ANTHROPIC_API_KEY` | Enables cloud runs. |
| `LIFTOFF_AGENT_ID`, `LIFTOFF_ENVIRONMENT_ID` | Use an agent and environment you manage yourself instead of the ones the server creates. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub sign-in (scopes `repo read:user`, to import private repos, push branches and open pull requests). |
| `LIFTOFF_SIGNIN_GOOGLE_ID`, `LIFTOFF_SIGNIN_GOOGLE_SECRET` | Sign in with Google ([Signing in without GitHub](#signing-in-without-github)). Off without both. |
| `LIFTOFF_SIGNIN_APPLE_ID` | Sign in with Apple: the Services ID's identifier. Off without it. |
| `LIFTOFF_SIGNIN_EMAIL_KEY`, `LIFTOFF_SIGNIN_EMAIL_FROM` | Sign in with an emailed code: a Resend API key and the From address. Off without both. |
| `LIFTOFF_SIGNIN_EMAIL_DAILY` | Sign-in emails a day, all together (default 100, Resend's free plan). |
| `LIFTOFF_DEV_LOGIN=1` | One-click local sign-in. Ignored when `NODE_ENV=production`. |
| `LIFTOFF_CHECK_KEYS=0` | Don't ask services whether a key works when it's connected (on by default). |
| `LIFTOFF_CONNECT_<SERVICE>_ID`, `LIFTOFF_CONNECT_<SERVICE>_SECRET` | The OAuth app registered with that service for one-click connect, where `<SERVICE>` is `VERCEL`, `SUPABASE`, `SENTRY`, `NETLIFY` or `POLAR`. Netlify needs only the id, and so does Sentry, which registers apps as public clients (PKCE, no secret); a Sentry app that does have a secret takes `_SECRET` too. A service without them keeps the paste-a-key dialog. |
| `LIFTOFF_CONNECT_VERCEL_SLUG` | The Vercel integration's URL slug (Vercel's one-click connect is off without it). |
| `LIFTOFF_CONNECT_<SERVICE>_SCOPE` | Ask for different scopes than Liftoff's own, space-separated (Sentry and Polar; Vercel and Supabase set them on the app). |
| `LIFTOFF_RUN_BUDGET_USD` | Spending cap per run, in dollars of model spend (default 15). |
| `LIFTOFF_RUN_MODEL` | The mode runs use when the person doesn't pick one: `cruise` (default) or `boost` (a model id like `claude-opus-5-5` works too). |
| `LIFTOFF_LITE=1` | Let Cruise hand light work to Lite (Claude Haiku 5.5): quiet weekly check-ups and runs of light steps only. Off by default. See [How a run works](#how-a-run-works). |
| `LIFTOFF_LITE_STEPS` | The steps that count as light, comma-separated step ids (default `analytics,crashes,monitoring,landing,growth`). |
| `LIFTOFF_LITE_EFFORT`, `LIFTOFF_CRUISE_EFFORT`, `LIFTOFF_BOOST_EFFORT` | Effort for each engine: `low`, `medium`, `high` (default), `xhigh` or `max`. |
| `LIFTOFF_ASSISTANT_NAME` | What people call the assistant (default `Pilot`). Letters, digits, spaces and `.'-`, up to 24 characters. |
| `LIFTOFF_TOKENS_PER_USD` | Tokens shown for each dollar of model spend (default 100, so one token is one cent). |
| `LIFTOFF_MAX_ACTIVE_RUNS` | Runs one person can have going at once (default 3). |
| `LIFTOFF_MAX_UPLOAD_MB`, `LIFTOFF_MAX_SOURCE_MB`, `LIFTOFF_MAX_SOURCE_FILES` | Limits for uploads and unpacked code (50 MB, 200 MB, 40,000 files). |
| `LIFTOFF_WORKERS` | Worker threads for reading code (default 1, up to 8). `0` reads code on the server's own thread. See [Many people at once](#many-people-at-once). |
| `LIFTOFF_WORKER_MINUTES` | How long one code job may run before it's stopped (default 5). |
| `LIFTOFF_WORKER_MEMORY_MB` | Memory for each worker thread's own data (default 256). A job that needs more fails instead of taking the server down. |
| `LIFTOFF_EXTRA_HOSTS` | More hosts the sandbox may reach, comma-separated. |
| `LIFTOFF_PROOF_URL` | Where Liftoff's test browser listens (`host:port` on Render's private network). Unset turns the purchase test, the sign-up test and Pilot's looks off. |
| `LIFTOFF_TEST_EMAIL_DOMAIN` | The domain of the sign-up test's Supabase addresses (default: the domain of `PUBLIC_URL`, else `example.com`). Give it a catch-all MX so test emails don't bounce. |
| `LIFTOFF_PROOF_SECRET` | 32+ random characters, the same on the test browser. Signs every request to it. |
| `LIFTOFF_STRIPE_SECRET_KEY` | Liftoff's own Stripe secret key, for selling the Launch Pass. Unset turns billing off and everything is free. |
| `LIFTOFF_STRIPE_WEBHOOK_SECRET` | The signing secret of the Stripe webhook at `/billing/stripe-webhook`. |
| `LIFTOFF_PASS_USD` | The Launch Pass price in US dollars (default 99). |
| `LIFTOFF_WATCH_USD` | The Watch price per app per month, in US dollars (default 9). `0` stops offering Watch. |
| `LIFTOFF_PASS_CLAUDE_USD` | Claude time included with each pass, in US dollars of model spend (default 50, shown as 5,000 tokens). |
| `LIFTOFF_PRO_USD` | The Pro price per app per month, in US dollars (default 29). |
| `LIFTOFF_DONE_USD` | The [Done for you](#done-for-you) price in US dollars (the planned price is 499). Unset turns it off. |
| `LIFTOFF_DONE_CLAUDE_USD` | Claude time included with Done for you, in US dollars of model spend (default 100, shown as 10,000 tokens). |
| `LIFTOFF_DONE_MAX_FILES` | Done for you is offered for apps up to this many code files (default 400). |
| `LIFTOFF_DONE_DAYS` | Days after buying Done for you in which the app has to be Launch certified, or it's refunded (default 30, at most 90). |
| `LIFTOFF_PR_CHECK_MINUTES` | How often open pull requests are looked at, where the owner turned the check on (default 10). |
| `LIFTOFF_DIGEST_DAY`, `LIFTOFF_DIGEST_HOUR` | When the weekly digest goes out, in UTC: a weekday (`monday` or 0-6 from Sunday) and an hour, 0-23 (default Monday, 15). |
| `LIFTOFF_FREE_LOGINS` | GitHub logins that get every pass free, comma-separated. |
| `LIFTOFF_HOSTED_BY` | `Cloudflare` makes the privacy page name Cloudflare as the host instead of Render. `cloudflare/wrangler.jsonc` sets it. |
| `LIFTOFF_TRACE_URL` | Where Pilot's traces go (`lib/trace.mjs`): times, token counts, and model, tool and step names, never content. Set by the Cloudflare setup; unset, nothing is traced. |
| `LIFTOFF_LEGAL_NAME` | Who runs Liftoff, as its legal pages name it: a company, or a person's legal name. |
| `LIFTOFF_LEGAL_EMAIL` | Where privacy, refund and legal questions go, on the legal pages. |
| `LIFTOFF_LEGAL_ADDRESS` | A postal address for the legal pages. |
| `LIFTOFF_LEGAL_JURISDICTION` | The law the terms follow, for example `the State of Texas, United States`. |
| `LIFTOFF_REFUND_DAYS` | Days after buying in which a barely used Launch Pass is refunded in full (default 14). |
| `LIFTOFF_WATCH` | `0` turns watching off (uptime checks, the daily checks and alerts). |
| `LIFTOFF_UPTIME_MINUTES` | Minutes between uptime checks of a watched app (default 5). |
| `LIFTOFF_DAILY_CHECK_HOURS` | Hours between runs of every check on a watched app (default 24). |
| `LIFTOFF_DELIVERY_MINUTES` | Minutes between asking Stripe about payment events it couldn't deliver to a watched app's webhook (default 60; `0` leaves it to the daily check). |
| `LIFTOFF_ADMIN_LOGINS` | GitHub logins that can see the run records and share or hide playbook notes, comma-separated. If an admin renames their GitHub account, update this. |
| `LIFTOFF_PLAYBOOK` | `0` stops runs getting what earlier runs learned ([Playbooks](#playbooks)). |
| `LIFTOFF_CHECKUPS` | `0` turns Pro's weekly check-ups off ([Weekly check-ups](#weekly-check-ups)). |
| `LIFTOFF_CHECKUP_USD` | What one weekly check-up may spend, in dollars (default 3, at most 25). Liftoff pays it. |
| `LIFTOFF_CHECKUP_MINUTES` | Minutes before a weekly check-up that's still going is stopped (default 120). |
| `LIFTOFF_FEEDBACK_EMAIL` | Where [feedback](#feedback) is emailed (default: `LIFTOFF_LEGAL_EMAIL`). Needs email sign-in set up. |
| `LIFTOFF_HELP` | `0` turns the [helper](#helper) off. |
| `LIFTOFF_HELP_MODEL` | The model it answers with (default `claude-haiku-5-5`). |
| `LIFTOFF_HELP_PER_DAY` | Messages each person can send it a day (default 40). It's free for people; Liftoff pays. |
| `LIFTOFF_HELP_SITE_PER_DAY` | Messages for the whole server a day (default 3000), a ceiling on what it can cost. |
| `LIFTOFF_AI_DAILY_USD` | What Liftoff's own AI may spend a day, in dollars, for the whole server (default 100). Admins can change it on the run records page. See [Limits on Liftoff's own AI](#limits-on-liftoffs-own-ai). |
| `LIFTOFF_AI_PERSON_DAILY_USD` | What one person's free runs may spend a day, in dollars (default 30). |
| `LIFTOFF_OPEN_RUNS=1` | In production, let everyone start runs while payments are off or in test mode (they're only for admins and `LIFTOFF_FREE_LOGINS` otherwise): the free beta. |
| `LIFTOFF_OPEN_RUNS_UNTIL` | The free beta's last day, like `2026-12-15` (it ends at the midnight UTC after it). Then runs lock again by themselves. Not set: no end. |
| `LIFTOFF_OPEN_RUNS_DAILY_USD` | What all free beta runs together may spend a day, in dollars (default 10). |
| `LIFTOFF_OPEN_RUNS_PERSON_USD` | What one person's free beta runs may spend in total, in dollars (default 2, at least 1). |
| `LIFTOFF_AI=0` | Turns off everything that spends Liftoff's AI: runs, check-ups and help. |
| `LIFTOFF_SIGNUPS_PER_NETWORK` | New accounts a day from one network (default 10, `0` for no limit). |
| `LIFTOFF_RESULTS_MIN_APPS` | Launches a stack needs before `/results` shows it (default 10, [Launch results](#launch-results)). |

## The key-use log and safer keys

Holding someone's keys shouldn't be a black box (roadmap Phase 2), so the Accounts page has a *Key use* card: every time Liftoff uses one of a person's keys, a line says which key, what for, on which app, and the hosts it went to. The key itself is never in the log.

- **What the server does** with a key is logged with the hosts it really went to: verify and Pulse (pressed, from a run, the daily check, a launch report or the purchase test), the check when a key is connected, Pilot's calls to the person's own services, and copying a key into a GitHub Actions secret or a Vercel environment variable. Those use a wrapped fetch, and a request counts when the key's value is in its address, its headers (Basic auth decoded) or its body. One operation is one line, however many requests it made. Values shorter than 8 characters are ignored (they can't be told apart from ordinary text), and so are plain values like an account id.
- **GitHub**: the connected GitHub token, or without one the GitHub sign-in, is logged each time Liftoff calls GitHub with it: listing your repositories, downloading an app's code, the daily look for new code, pull request checks, opening a pull request and saving an Actions secret.
- **A cloud run** gets keys as placeholders in its sandbox, and the vault puts the real key only on requests to that service's hosts. Liftoff doesn't see those requests, so a run is logged once, with the keys it was given and the hosts they can go to. A GitHub app's run also gets the GitHub token to clone the repository and push its branch, which is its own line.
- **The purchase test** reads its checkout and cancels its test subscription with the Stripe key; that's a line too.
- **Repeats**: the same use again within an hour (a pull request check every 10 minutes, verify pressed twice) adds to the last line, which says how many times, for up to a day.
- **Each account** on the Accounts page says when its key was last used, and what for. `GET /api/me/keylog?account=<id>` filters the log to one account.
- **Safer keys**: where a service offers a key that can do less than full access (Stripe's restricted keys, GitHub's fine-grained tokens, Cloudflare API tokens, Resend's sending-only keys, SendGrid's restricted keys, …), the connect dialog says which to make and what it needs. A connected Stripe `sk_` key or classic GitHub token shows *Full access* with that advice; `rk_` and `github_pat_` keys show *Limited key*. Only that yes or no leaves the server.
- Each person's log is `keylog.json` beside their user record: 90 days, at most 2,000 lines. Deleting the account deletes it.

## One-click connect

Vercel, Supabase, Sentry, Netlify and Polar can be connected without a key (roadmap Phase 2): *Connect* on the Accounts page sends the person to that service to sign in and approve Liftoff Cloud, and they come back connected. *Use a key* beside it opens the usual dialog, which also offers the one-click way.

- **Setting it up**: Liftoff's owner registers an OAuth app once with each service (free) and puts its client id and secret in `LIFTOFF_CONNECT_<SERVICE>_ID` and `_SECRET`. The callback to register is `<PUBLIC_URL>/connect/<service>/callback`. Admins see a *One-click connect* card in Account settings with each service's state, the exact callback (with a copy button), where to register and the setting names. Each service is on by itself; one without settings keeps the key dialog.
- **The flow**: `/connect/<service>` sets a signed, 15-minute cookie with a random state (and a PKCE verifier for Supabase and Sentry) and redirects to the service. The callback checks the state and the signed-in person, trades the code for a token on the server and sends them back to where they started. Netlify's documented flow returns the token in the address's `#fragment`, so a small page (`connect.html`, no referrer) drops it from the address and posts it to `/connect/netlify/finish`. Cancelling, an expired sign-in or a service that refuses each end with a plain message on the Accounts page.
- **Stored like a key**: the token is encrypted and used through the same placeholders as a pasted key, so verify, Pulse, runs and the key-use log don't change. It's checked the same way when it's connected. A Vercel team install also saves `VERCEL_TEAM_ID`, which the hosting step passes as `--scope`.
- **Renewing**: Vercel (short-lived tokens, renewed for the installation), Supabase, Sentry and Polar (refresh tokens, which may rotate) give access for a while. Liftoff renews a token before verify, Pulse and the start of a run, and the watcher renews it for a run that's still going, a few minutes before it expires, updating the run's vault credential in place. Renewals for one account share a single request, since a refresh token works once. Each renewal is a key-use line. A service that refuses (the person took the access back there) marks the account *Key turned down* with *Connect again*, and Liftoff stops asking until it is.
- **Disconnecting** deletes the token here and reminds the person to remove Liftoff Cloud in that service's settings too.
- **Not yet**: Stripe only connects through a Stripe App, which needs building and Stripe's review. The other services have no sign-in for outside apps, so they stay on keys.

## Signing in without GitHub

GitHub is the main way in and the sign-in page marks it *Recommended*, because Liftoff imports repositories and opens pull requests through it. Google, Apple and an emailed code are there for people without GitHub or who'd rather not start with it (`lib/signin.mjs`). They upload their code as a zip, and can connect GitHub later from the Add page, the tour, Accounts or Account settings: the GitHub callback adds it to the account that's signed in, the GitHub username becomes the account's login, and they can then sign in either way. A GitHub account that already has its own Liftoff account isn't added (`?github=taken`).

- **Off until set up**, each on its own, like one-click connect. Admins see a *Sign-in methods* card in Account settings with each one's state, the exact addresses to register (copy buttons), the setting names and what it costs.
  - **Google**: an OAuth client (Web application) in the Google Cloud console's Google Auth Platform. Authorized JavaScript origin `<PUBLIC_URL>`, redirect URI `<PUBLIC_URL>/auth/google/callback`, scopes `openid email profile` (basic scopes, so no security review). Settings `LIFTOFF_SIGNIN_GOOGLE_ID` and `LIFTOFF_SIGNIN_GOOGLE_SECRET`. Free.
  - **Apple**: a Services ID with Sign in with Apple turned on, its domain `<PUBLIC_URL>`'s host and return URL `<PUBLIC_URL>/auth/apple/callback`. Setting `LIFTOFF_SIGNIN_APPLE_ID` (the Services ID's identifier). No private key: Liftoff checks Apple's signed ID token against Apple's published keys. Needs the paid Apple Developer Program (99 USD a year), which only someone of legal age can join.
  - **Email**: a [Resend](https://resend.com) API key and a sending address on a domain verified in Resend. Settings `LIFTOFF_SIGNIN_EMAIL_KEY` and `LIFTOFF_SIGNIN_EMAIL_FROM` (for example `Liftoff <signin@yourdomain>`). Resend's free plan sends 100 emails a day and 3,000 a month; `LIFTOFF_SIGNIN_EMAIL_DAILY` (default 100) stops Liftoff there, so email sign-in says it's busy rather than anything costing money. Off production, `LIFTOFF_SIGNIN_EMAIL_KEY=log` prints the email to the console instead.
- **Google**: authorization code with PKCE, a state and a nonce in a signed 10-minute cookie (`lc_signin`, path `/auth`). The ID token comes straight from Google's token endpoint, so it isn't signature-checked (OpenID Connect Core 3.1.3.7); its issuer, audience, expiry and nonce are. Only an address Google has verified is accepted.
- **Apple**: asking for the name and email makes Apple post its answer as a form from appleid.apple.com, which browsers send without this site's `SameSite=Lax` cookie. So `/auth/apple/callback` (the one write route exempt from the origin check) only keeps the answer for 5 minutes under a random key and redirects (303) to `/auth/apple/finish`, a normal visit that carries the cookie; that's where the state, the token's RS256 signature (Apple's keys, kept an hour), issuer, audience, expiry and nonce are checked. Apple sends the name only the first time.
- **Email**: the page asks for an address and `POST /auth/email` sends a 6-digit code and a link through Resend. The code works once, for 15 minutes, five tries, in the browser that asked (a signed `lc_email` cookie). The link (`/login?signin=…`) works once on any device, but only signs in when the person presses *Sign in to Liftoff*, so mail scanners that open links use nothing up. *Send a new code* on the same screen asks again: a new code replaces the last one, after a wait that grows (30 seconds after the first code, a minute after the second; the answer says how long). Limits: 3 codes per address per 15 minutes and 10 a day, 10 requests an hour per network, and the daily cap. The email itself (`lib/signin-email.mjs`) is built for email apps: tables and inline styles, a dark mode where the app supports one, a plain-text copy, and the logo from `/email/logo.png`. The answer is the same whether or not the address has an account. Codes are kept in memory, so a restart means asking again.
- **One account per person**: Google, Apple and email find an account by their own id first, then by the same checked address, so the same person gets the same account whichever way they come in. A new account's login is its address, which can never match a GitHub username in `LIFTOFF_ADMIN_LOGINS` or `LIFTOFF_FREE_LOGINS` (those lists can name an address on purpose; admins still need GitHub connected). The index is `identities/<kind>/<hash>.json`, and deleting the account removes it.
- **New accounts** made any of these ways count toward `LIFTOFF_SIGNUPS_PER_NETWORK`; email checks before it sends anything.

## Security notes

- Sessions are random ids in an `HttpOnly`, `SameSite=Lax` cookie. Every write must come from the site's own origin, and pages send a strict Content-Security-Policy (no inline scripts, no framing).
- Keys are encrypted with a key derived from `LIFTOFF_CLOUD_SECRET` and only decrypted on the server for verify, Pulse, the vault and GitHub secrets. They're never in the browser, the prompt or the sandbox. Each use is in the person's key-use log, with the hosts it went to.
- Settings that end up in API URLs (PostHog host, Sentry org, …) are validated, so a key can never be sent to another host.
- Repository text, command output and web pages are treated as data by the agent, and Claude's Liftoff tools can only touch the app the run belongs to. It works only on the launch, and what it can spend is capped per run, per person and per day ([Limits on Liftoff's own AI](#limits-on-liftoffs-own-ai)).
- Storage is plain files on one disk, sized for one instance, and watching's schedule runs in that instance. Run one instance; to scale out, move `lib/store.mjs` to a database and the schedule to a worker first.
- Watching reaches only public addresses (the same guard as verify, for the certificate check too), and alerts post only to Slack and Discord webhook addresses.
- An app's logo comes from its own code, so it's checked by its bytes (PNG, JPEG, GIF, WebP, ICO or SVG, 1 MB at most, a file inside the app and not a link), served only to its owner (and on its reports), and sent with `Content-Security-Policy: default-src 'none'; sandbox` and `nosniff`, so an SVG with a script in it can't run it even when opened on its own.
- Pull request checks only read code (the commit's archive is unpacked and scanned, nothing in it runs), and Liftoff writes nothing to GitHub but the "Liftoff" commit status, and only for apps whose owner turned the check on.

## Layout

```
cloud/
  server.mjs          start here
  setup.mjs           create/update the agent by hand (optional)
  lib/
    app.mjs           routes: sign-in, pages, JSON API
    runs.mjs          runs: sessions, event stream, approvals, questions
    tools.mjs         the Liftoff tools the assistant calls, carried out here
    agent.mjs         the agent's prompt, tools, modes and sandbox network
    brand.mjs         what people see: the assistant's name and tokens
    provision.mjs     creates/updates the agent and environment
    importer.mjs      GitHub and zip import, scans
    workers.mjs       worker threads for reading code; code-worker.mjs has the jobs
    accounts.mjs      per-user accounts and the Anthropic vault
    key-check.mjs     asks each service whether a key works when it's connected
    custom.mjs        services the user adds themselves: their keys, docs and API calls
    archive.mjs       safe tar.gz/zip unpacking and zipping
    github.mjs        OAuth, repos, tarballs, pull requests, Actions secrets
    github-auth.mjs   which GitHub token to use; one GitHub turned down is set aside, then "Sign in to GitHub again"
    safe-fetch.mjs    fetch that refuses private addresses (verify, Pulse)
    proof.mjs         the purchase test: queue, Stripe cancel, screenshots, result
    report.mjs        launch reports: certification, the public page, the badge
    billing.mjs       the Launch Pass and Pro: Stripe Checkout, subscriptions, webhook, tokens, refunds and disputes
    legal.mjs         Liftoff's own privacy policy, terms and refund policy
    records.mjs       run records: one per run, scrubbed, and the admin numbers
    playbook.mjs      playbooks: Pilot's notes, checked against the records, and what a run gets
    home.mjs          the launch page at / for anyone not signed in
    sample.mjs        the sample launch report at /sample, for a made-up app
    outcomes.mjs      launch results: each app's first run and certification, and /results
    watch.mjs         watching: uptime, the daily checks, certificate and domain expiry, incidents
    alerts.mjs        alerts to Slack or Discord when an incident opens or closes
    prs.mjs           pull request checks: secret keys and broken launch checks, as a GitHub commit status
    digest.mjs        the weekly digest to Slack or Discord, and what "Fix it" fixes
    checkups.mjs      Pro's weekly check-up: Pilot looks the app over when its code changed or a check broke
    done.mjs          Done for you: Pilot does every step, and the guarantee (certified in time, or refunded)
    keylog.mjs        the key-use log: which key, what for, which app, which hosts
    connect.mjs       one-click connect: each service's OAuth, storing and renewing its tokens
    trace.mjs         Pilot's runs as traces, on Cloudflare only
    help.mjs          The helper: the guide, what the page shows, daily caps and cost
    help-actions.mjs  Everything it can do in Liftoff, and nothing else
    help-guide.md     the guide help answers from
    store.mjs         file storage
    crypto.mjs, http.mjs, config.mjs
  public/             the web app's pages (the Flight Board itself is ../dashboard)
    moments.js/.css   the celebrations: bought, Launch certified, hello; confetti and small touches
  test/
proof/                Liftoff's test browser, a separate private service (see proof/README.md)
```
