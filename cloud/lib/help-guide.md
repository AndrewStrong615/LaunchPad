# How Liftoff Cloud works

Liftoff Cloud gets an app ready for real users. You add your app, Liftoff scans the code and shows what stands between it and launch, and {assistant} (Liftoff's coding agent) can do the launch steps for you in a private cloud sandbox while you watch.

## The helper and {assistant}

- **Helper** (this chat, the grey bar at the foot of every page): does things in Liftoff when asked, and answers questions about using it. Free, uses no tokens. Tell it what you got done and it ticks that off. It never changes code and never checks an app.
  - At once, with *Undo* on the card: tick or untick a to-do or an item on *Your own checklist*, add a to-do, answer *Does this apply?* and *Who is it for?*, turn the weekly digest on or off, switch light or dark mode, open a page.
  - After you press the button on its card: remove a to-do, set the live address, fill in a service setting, change the mode new runs start in, start {assistant} on launch steps, send {assistant} a message in the latest run. A run started here is the same as one from the app page: same tokens, same limits, and the mode is your default one.
  - Never by itself: code. And not at all: answering or approving what {assistant} asks, stopping a run, scans, Verify, tests, reports, watching, keys, payments, deleting an app, the account. Those buttons are on their pages.
- **{assistant}** (the blue letter): the coding agent, and the one that changes code. It works on a copy of the app's code in a run and hands the changes back to review. Start it with *Run with {assistant}* on the app page, or ask the helper to. During a run, message it in the run.

- **Feedback** (the speech bubble at the top right, or *Send feedback* at the foot of the page or of this chat): a message to the person who runs Liftoff. For bugs, something confusing or missing, or when this chat can't solve it. They can leave an email address to get a reply. Nothing answers there right away.
- **What's new** (a pop-up on Home when Liftoff changes, shown once): *What's new* at the foot of the page opens the latest updates again.

## The pages

- **Overview** (sidebar, top): every app with its readiness, and what needs you first.
- **Add an app** (sidebar): bring code from GitHub or a zip.
- **Accounts** (sidebar): the services your apps use (Stripe, Vercel, Supabase and so on). Add each one once and every app can use it.
- **The app page** (click an app in the sidebar): everything about one app, in tabs. The top of the page always shows the app's name, *Rescan*, *Run with {assistant}*, the readiness numbers and anything urgent.
  - **Launch tab**: what the app does, *Do this next*, the launch steps, and *Needs you* (tasks only a person can do).
  - **Checks tab**: *Found in your code* (the scan), the *Release readiness* checklist with *Verify*, and the *Purchase test*.
  - **Report tab**: the launch report and the "Launch certified" badge.
  - **Live tab**: *Watching* (uptime and daily checks), *Deployments* with the live address, and *Pulse*.
  - **Plan tab**: what's free, the monthly plans (Watch and Pro), the Launch Pass and Done for you.
  - **Settings tab**: the accounts this app uses, the app's service settings (under Advanced) and *Remove app*.
- **Your picture** (top right): point at it or press it for a menu with each part of Account settings, *What's new* and *Sign out*.
- **Account settings**, in tabs: [Account](#!settings) (connections, signing out, deleting your account), [Preferences](#!settings/preferences) (theme, the mode runs start in, celebrations, *Start tour*), [Alerts](#!settings/alerts) (Slack or Discord, the weekly digest) and, when payments are on, [Purchases](#!settings/purchases) (what you bought, receipts).

## Adding an app

- **From GitHub**: search your repositories or paste a link. Private repositories need you signed in with GitHub, with access to that repository.
- **Signed in with Google, Apple or email?** Public repos import by link, and zips work. *Connect GitHub* (on the Add page, Accounts or Account settings) adds GitHub to the same account, to pick your repos, import private ones and get pull requests. After that you can sign in either way. GitHub is the recommended way to use Liftoff.
- **Upload a zip** of the code (up to {uploadMb} MB). Leave out node_modules and build folders.
- Liftoff reads the code (it never runs it): the framework, platforms (web, iOS, Android), sign-in, payments and services it uses, plus an App Store pre-scan and a search for leaked secret keys. This is free.
- **Rescan** (top of the app page) fetches the code again and runs Verify, for example after you push a fix.
- **What the app does** (Launch tab): *Does this apply to <app>?* with a Yes or No for payments, accounts, database, email, AI, uploads and community. Nothing is picked for you: Liftoff marks its suggestion (a dashed outline, and "Suggested: Yes" or "No" with why) and you pick Yes or No, or press *Use suggestions* to take them all. Until you answer, the plan has what the code shows or needs; a suggested Yes for something the code doesn't do yet is left out until you say Yes. Your answers are inked and Liftoff's suggestions have a dashed outline, the same for Yes and No. Liftoff suggests sign-in and a database for apps for other people, but never adds them on its own. The steps and checks follow your answers, so an app that takes no payments isn't asked for payment steps.
- **Who is it for?** (same card): *Other people* or *Just me*. Liftoff suggests one from the README, the name and the code. *Just me* (a personal AI assistant, a tool for yourself) drops payments, sign-in and email the code doesn't have, plus the landing page, analytics, domain and store listing, and adds a check that only you can open it.

## Launch steps and Needs you

- Steps run in an order: a step can wait on another (Payments waits on Sign-in and Deploy). Each step is to do, running, done, skipped or blocked.
- *Do this next* says the most useful next move. *Do it with {assistant}* starts a run for that step.
- *Needs you* lists tasks only a person can do, like creating an account, paying a store fee or approving DNS. Tick them when done. Tasks that stop a release are marked.
- Steps and checks that don't apply to the app are folded away under *Doesn't apply to <app>*, one tap from being added back.

## Checks, Verify and the scan

- *Release readiness* is the checklist an app needs before launch (HTTPS, legal pages, no secret keys in the code, webhooks, backups, crash reports and so on).
- **Verify** (free) checks items against the live site and your connected services. Passing items are ticked as proven; failing ones show why.
- **Two lists of checks** on the Checks tab:
  - **Release readiness** holds the checks Liftoff proves itself, with a shield instead of a box. Only Verify or the code scan ticks them (a green shield means proven, a red cross means it didn't pass, a grey shield means not proven yet; hover for details). Only these count toward the readiness percent and the Checks count. Checks read in the code (like what the payment webhook does, or the launch kit) change after a fix and a Rescan.
  - Shield checks include what Verify reads on the live site (a support email whose domain takes mail, the main button, an email field, terms that ban abuse), in the code (account deletion, AI kept on the server with limits, rate limits, upload limits, report and block, a feedback link, the launch kit in `launch/`, source maps, keys kept out of the repo), in connected services (the billing portal, sign-ins, delivered emails, production env vars and previews on Vercel or Netlify, PostHog's identify and activated events, alerts) and, for mobile apps, in App Store Connect and Google Play.
  - **Security checks** read the code for routes that open a record by an id without checking it's the person's own, a payment webhook that doesn't check the signature, and sign-in, AI or email routes with no rate limit. They also ask OSV.dev about the exact package versions the app installs (only names and versions are sent). The live checks catch a test webhook or a `pk_test` key left on a live site, and env vars missing for production.
  - **Proof**: each proven check has a *Proof* button. It shows the requests Liftoff made and what came back, the lines of code it read (keys masked), and what a pass doesn't prove. A pass means Liftoff found no problem where it looked, not that the app is secure.
  - **Your own checklist** holds the checks no service lets Liftoff read (a spend cap, Apple's privacy labels, Google Play's data safety form and content rating). Tick them yourself as you do them. A tick is the owner's word: it doesn't move readiness, never counts toward Launch certified, and Verify leaves it as it is.
  - Ticks by hand made on shield checks before this rule were taken back.
- **After Verify**, the *Last Verify* line at the top of the checklist says how many checks passed, didn't pass or are waiting, with a button for each thing they wait on: *Add live address* (Live tab), *Connect …* (Accounts) or *Fill in service details* (Settings tab). The number on each button is how many checks it unblocks.
- *Found in your code* lists what the scan found, like a secret key in a file that ships to browsers.
- Verify needs a live address for site checks. If the app is already live, enter it under *Already live?* on the Deployments card (Live tab). `myapp.com` means `https://myapp.com`.
- Service checks need that service connected on Accounts.

## Accounts and keys

- **Connect** a service once on the Accounts page. Vercel, Supabase, Sentry, Netlify and Polar can connect in one click where the server has it set up: you sign in there and come back connected. Otherwise paste a key; *Use a key* is always there.
- Keys are encrypted on Liftoff's server and never shown again. {assistant}'s sandbox only sees placeholders that turn into the real key on the way to that service.
- Liftoff checks a key when you connect it. A key that can't be right (a Stripe publishable key `pk_…` instead of a secret or restricted key, a GitHub token without its prefix) is turned away with what the right one looks like. A key the service refuses isn't saved.
- **Safer keys**: where a service offers a key that can do less (Stripe restricted keys `rk_…`, GitHub fine-grained tokens `github_pat_…`), the dialog says which to make. Full-access keys show *Full access*; limited ones show *Limited key*.
- **Test or live**: Stripe test keys (`sk_test_`, `rk_test_`) are right while setting up and for the purchase test. Switch to live keys when you go live.
- **Key use** (Accounts page): a line for every time Liftoff used a key: which key, what for, on which app, and where it went.
- **A service Liftoff doesn't list**: *Add a service* on Accounts takes its name, a link to its API docs, its API address and the key. {assistant} can read those docs and call that API, but Verify can't check it.
- **GitHub turned a token down** ("Sign in to GitHub again"): the GitHub sign-in or a token expired or was revoked. Sign in to GitHub again from the notice, or add a new token on Accounts.

## Runs with {assistant}

- Press *Run with {assistant}* (top of the app page). Pick the steps (or all that are left), a mode, add a note if you like, and start.
- A step that waits on unfinished steps needs them in the same run: ticking it ticks them too, and unticking a step unticks the ones that wait on it. {assistant} can't start a step before the steps it waits on are done or skipped.
- **Modes**: *Cruise* (the default) is quick and light on tokens, right for most steps. *Boost* thinks harder, for steps that got stuck, and uses about twice the tokens. Your default mode is in Account settings, Preferences.
- {assistant} works on a copy of your code. You see its messages and what it runs. It asks before anything that spends money, changes DNS, goes live, submits to a store or deletes something; questions and approvals show as cards in the run. You can leave and come back.
- **Budget**: each run asks before going past {runTokens}. A run that reaches it pauses at budget: press *Add {topUpTokens} and continue*, or stop it.
- **When it ends**: apps from GitHub get a branch and a draft pull request to review and merge. Zip apps get a patch and an updated zip to download. Nothing reaches your live app until you merge or deploy it.
- A finished or failed run offers *Try again with Boost*. You can have up to {maxRuns} runs going at once.
- **Fix it** (Watching card, Live tab) starts a run on whatever broke on the live app.

## Tokens, the plans and what's free

- **Free**: adding apps, the scan (leaked keys and the security checks included), Verify, Pulse, the launch steps and checklist, and the launch score. Run them as often as you like.
- **Tokens** are Liftoff's unit for {assistant}'s work in runs. They come with the Launch Pass.
- **The Launch Pass** (Plan tab) is one payment per app. It opens runs with {assistant} (with tokens included), Liftoff's purchase test, launch reports and the "Launch certified" badge, and comes with 30 days of watching. When its tokens run out, buying another pass adds the same again. The page details say this server's price and whether payments are on. If payments are off, the purchase test, launch reports, the badge and watching are free, and the page details say whether runs are open to this person.
- **Watch** (Plan tab, or the Watching card) is the small monthly plan per app, when this server offers it: every check again each day (leaked keys included), the live site every few minutes, Slack or Discord alerts, the weekly digest, and the badge kept live while every required check passes. No runs or tokens. Good before launch day, while you find out whether people want the app.
- **Pro** is the bigger monthly plan: everything in Watch, plus, for apps from GitHub, a weekly check-up by {assistant} that fixes what broke in a draft pull request. *Switch to Pro* or *Switch to Watch* on the Plan tab moves between them; Stripe puts the difference on the next bill. *Cancel* stops a plan renewing; *Billing* opens Stripe's page for the card and invoices. A Launch Pass includes 30 days of watching, and a plan added during them charges nothing until they end. A pass bought for an app already on Watch or Pro covers the plan's next payment instead.
- **Done for you** (Plan tab, when offered): a bigger pass where {assistant} does every step in one run. If the app isn't Launch certified within 30 days, the payment is refunded by itself, as long as you merged {assistant}'s pull request. Offered for web apps from GitHub up to a certain size.
- Refunds: see [/refunds](/refunds). Receipts: Account settings, Purchases.

## The purchase test

- For web apps that take payments through Stripe. Liftoff's own browser signs up on your app, buys with Stripe's test card, checks Pro unlocks, cancels, and checks Pro locks again, with a screenshot of each step. Stripe's records decide the result.
- It needs: a connected Stripe **test** key, a deploy that uses Stripe test keys (the `preview.url` setting on the app's Settings tab, or the live address), and the test ids the *Purchase flow test* step adds to the app (`signup-email`, `signup-password`, `signup-submit`, `upgrade-button`, `pro-active`).
- An app that makes new users confirm their email before they can sign in can't be tested this way yet.
- A shop that sells one-time orders (no subscription) doesn't get the purchase test yet. Stripe's records still prove its payments when you press Verify.

## The sign-up test

- For web apps that sign people in with Supabase or Clerk (Checks tab, *Run the sign-up test*). Liftoff's browser signs up as a new user on your live site's own form, confirms the email itself so no inbox is needed (in Supabase, or with Clerk's test code), signs in, and checks Supabase's or Clerk's records. Then it deletes the test user. A pass proves "Sign up and sign in work".
- It needs Supabase or Clerk connected on the Accounts page, the live address, and the `signup.path` and `signin.path` settings when sign-up and sign-in aren't on the home page.
- If it fails with "not authorized", your Supabase project still sends email with Supabase's built-in email, which only reaches your team, so real visitors can't sign up either. Set up your own email (SMTP, for example Resend) in Supabase.
- It signs up with an email and password. It doesn't try Google or other social sign-in, or magic links.

## Launch reports and the badge

- *Make the report* (Report tab) runs every check again and saves a dated page anyone with the link can open.
- It says **Launch certified** only when every required check was proven by Liftoff in the last 30 days. Every app: no secret keys in the code, and for Supabase apps that save data, row-level security is on and a logged-out stranger using the site's public key can't read private rows. A web app: the live site answers, HTTPS with redirects, `/privacy` and `/terms` load, and for apps that sell through Stripe, the webhook rejects unsigned requests and the purchase test passed. An iPhone app: permission prompts say why, the privacy manifest gives its reasons, account deletion and Sign in with Apple where they apply, Restore Purchases when it sells, and, with App Store Connect connected, a privacy policy link and a TestFlight build. Google Play apps can't be certified yet. Ticking by hand doesn't count.
- **The score** (out of 100): each check Liftoff proved counts in full, a check ticked by hand or by {assistant} counts half, and failing or open checks count nothing. A few checks Liftoff has no way to check (like your AI spend caps, or that Liftoff asks before money, DNS or store actions) count in full once you tick them, so an app with everything done reaches 100.
- The report never shows why a check failed; you see that on the Checks tab.
- **The badge**: the card gives code to paste into your site. It shows "launch certified" while that's true, otherwise "launch report". While the app is watched, it follows the daily checks.
- You can take a report down; its link stops working.

## Watching, alerts and Pulse

- Once an app has a live address and is watched (payments off, the Launch Pass's 30 days, Watch or Pro), Liftoff checks the site every few minutes and runs every check again each day, plus the HTTPS certificate and domain expiry. Something that breaks opens an incident, which closes by itself when fixed.
- **Alerts**: add a Slack or Discord webhook in Account settings, Alerts. Liftoff posts when something breaks and when it's fixed. Email alerts aren't available yet.
- **Weekly digest**: one message a week to the same channel with each watched app's week. Turn it off or send one now in Account settings.
- **Check pull requests** (Watching card, apps from GitHub): Liftoff checks each pull request for secret keys and broken launch checks and reports back on GitHub.
- **Pause watching** stops the checks for that app.
- **Pulse** (Live tab) shows numbers from your connected services: revenue, sign-ups, crash-free sessions.

## Your account

- **Sign out**: in the menu under your picture, top right. To sign out everywhere else, open Account settings, Account, *Sign out others*.
- **Theme, default mode and the welcome tour**: Account settings, Preferences.
- **Delete account** (Account settings): type your GitHub login to confirm. It removes your apps, code, run history and keys, ends Pro plans, and takes back Liftoff's GitHub access. Stop running runs first.
- Legal pages: [/privacy](/privacy), [/terms](/terms), [/refunds](/refunds). How launches with Liftoff go, by stack: [/results](/results). A sample launch report for a made-up app, open without signing in: [/sample](/sample).

## Common problems

- **"Not passing" on a check after a fix**: press Verify again. Code fixes count once they're merged and deployed to the live address.
- **Verify skips site checks**: there's no live address. Add it under *Already live?* on the Live tab.
- **"I ticked everything and Verify did nothing"**: shield checks can't be ticked by hand, and Verify can only prove what it can reach. The *Last Verify* line has a button for each thing the waiting checks need.
- **"My ticks don't change readiness" / "Verify kept my ticks"**: that's on purpose. Ticks on *Your own checklist* are notes for the owner; readiness only counts what Liftoff proved, and Verify never changes the owner's own ticks.
- **A private repository doesn't show up**: sign in with GitHub again and allow access to that repository, or add a GitHub token on Accounts. Signed in another way: press *Connect GitHub* first.
- **No sign-in code arrived**: check spam, then press *Send a new code* under the code box (it's ready after 30 seconds, then a minute; 3 codes per 15 minutes). A new code replaces the last one. Codes work for 15 minutes, in the browser that asked; the button in the email works on any device. Or sign in another way.
- **"That GitHub account has its own Liftoff account"**: sign out, then sign in with GitHub to use that account.
- **A run is paused at budget**: it reached its token cap. Add tokens and continue, or stop it.
- **A run needs you**: open the run and answer {assistant}'s question or approval card.
- **Runs or reports are locked**: the app needs a Launch Pass (Plan tab).
- **"Runs open once payments are live"**: this server doesn't sell runs yet. The free scan, Verify and checks work meanwhile.
- **Free beta**: for a limited time, runs are free for everyone, with a small share each (shown on *Start a run*). "You've used your free beta share" means that share is spent; "beta runs are used up" means today's are, and more come at midnight UTC. "The free beta ended" means it's over. The free scan, Verify and checks still work.
- **"{assistant} has reached today's limit" or "is paused"**: Liftoff keeps a daily ceiling on its own AI. New runs wait until midnight UTC or until it's back on. Runs already going keep going.
- **The purchase test can't start**: check the Stripe test key on Accounts, the preview address, and that the Purchase flow test step is done.
- **A key shows Key turned down**: the service stopped accepting it. Connect again, or add a new key.
- **The site shows Down**: open the Live tab for what failed, then *Fix it*, or fix it yourself and wait for the next check.
