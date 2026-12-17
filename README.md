# Hiro PR Tracker

Tracker for PRs authored by `wert23239` in `KouperHealth/hiro`.

```bash
npm run refresh
npm run encrypt
npm run serve
```

Open `http://127.0.0.1:8092`.

Temporary password: `openclaw`.

The refresh step uses your existing GitHub CLI auth and writes private plaintext to `data/prs.json`. The encrypt step writes `data/prs.enc.json`, which is safe to host on GitHub Pages because the browser decrypts it after password entry. The site does not ship a GitHub token to the browser.

Resolved GitHub review threads are filtered out during refresh, so fixed/closed code review comments do not appear in the tracker.

The optional Node server uses HTTP Basic Auth for every route, including `data/prs.json`. If deployed on Vercel, set `HIRO_TRACKER_PASSWORD` to change the HTTP Basic Auth password; username is `hiro`.

Ignore state is shared through Supabase table `hiro_pr_ignores`, so Alex and TJ see the same active comments/failures. Use the User selector before ignoring an item if you want the row tagged correctly.

By default it tracks open PRs. To include closed and merged PRs too:

```bash
HIRO_PR_STATE=all npm run refresh
```

## Stacks and reload

The scheduled publisher uses the official GitHub CLI login in `~/.config/gh`, not the agent's separate managed OAuth app. GitHub documents GitHub CLI as a privileged OAuth app supported with organization OAuth-app restrictions. Authenticate that login with `env -u GH_TOKEN -u GITHUB_TOKEN GH_CONFIG_DIR="$HOME/.config/gh" gh auth login --hostname github.com --git-protocol https --web`. `HIRO_GH_CONFIG_DIR` can select another operator CLI configuration. This does not bypass repository permissions or separate SSO requirements.

- Cards are grouped base-first when one tracked PR targets another tracked PR's head branch in the same repository. Siblings stay together; shared dev targets alone do not create a stack. Only open authored PRs in this tracker are grouped.
- Refresh persists a shared request and broadcasts an immediate wakeup to the Mac publisher over Supabase Realtime. The long-lived `scripts/watch-refresh.js` worker coalesces requests, never overlaps collection, and runs every minute as a fallback for missed broadcasts/disconnections. The browser polls lightweight sync metadata, downloading/decrypting a snapshot only when ready (up to 150 seconds). Healthy cloud snapshots bypass Raw/Pages downloads; stale/unavailable cloud data still uses those fallbacks. Encrypted snapshots and sync health are relayed through namespaced Supabase `book_state` rows (`hiro-pr-tracker-sync-v1`, `hiro-pr-tracker-refresh-v1`), avoiding Pages deployment lag. Raw and Pages remain fallback sources; the browser selects the newest successfully decrypted snapshot. No GitHub token or plaintext PR data is shipped to Supabase or the browser. A disconnected/sleeping Mac or invalid GitHub login is reported, not treated as a successful refresh.
- The toolbar separates the time checked from the snapshot time and reports unchanged data, errors, and old snapshots. Ignore-sync outages do not block PR reloads. Auto reload runs every 60 seconds while active and catches up when returning to a suspended tab.
- Collection runs up to six GitHub calls concurrently (`HIRO_GH_CONCURRENCY`, capped at eight), skips unrelated review timelines, and caches only completed Actions failure logs locally. Live reviews, merges, thread resolution, and CI status are always re-fetched; collection failures preserve the last successful snapshot.
- Run `node --test tests/*.test.js` for grouping, review lifecycle, pagination, bounded collection, log caching, atomic failure recovery, and publisher scheduling checks.

- Branch ancestry is not proof of an intentional stack. Alex explicitly classified binary fetch #4038 → synthetic data #4028 as **Not stacked**; this relationship remains visible without dependency or merge-order instructions.

## My review queue

The dedicated Reviews tab (`#reviews`) lists current open PRs requested from `HIRO_AUTHOR` (including their GitHub teams), followed by PRs they already reviewed that remain open. Submitted reviews show Approved, Changes requested, or Commented, with their submission time. Team requests remaining on GitHub do not erase the user's completed review; an actual later re-request returns the PR to Awaiting review, retaining its previous submission. The collector reads current open PRs, submitted reviews, and review-request timeline events rather than relying on stale search indexing. Merged/closed/self-authored PRs are excluded. Tabs deep-link and survive reload. Direct links open GitHub for review submission; this tracker reflects that submission on sync and does not submit GitHub reviews itself.

Checks: `node --test tests/*.test.js`. Publisher errors are written to the cloud relay without replacing the last successful encrypted snapshot. Relay outages do not prevent normal encrypted GitHub publication.
