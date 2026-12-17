#!/usr/bin/env node

const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { mkdirSync, readFileSync, writeFileSync, renameSync } = require("node:fs");
const path = require("node:path");

const owner = process.env.HIRO_OWNER || "KouperHealth";
const repo = process.env.HIRO_REPO || "hiro";
const author = process.env.HIRO_AUTHOR || "wert23239";
const state = process.env.HIRO_PR_STATE || "open";
const repoSlug = `${owner}/${repo}`;
const root = path.resolve(__dirname, "..");

// Bound all GitHub subprocesses, including nested per-PR requests.
const exec = promisify(execFile);
const concurrency = Math.max(1, Math.min(8, Number(process.env.HIRO_GH_CONCURRENCY) || 6));
let active = 0;
const waiting = [];
async function ghOutput(args) {
  if (active >= concurrency) await new Promise(resolve => waiting.push(resolve));
  else active++;
  try {
    const { stdout } = await exec("gh", args, {
      cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024 * 30, timeout: 45000,
    });
    return stdout.trim();
  } finally {
    // Transfer the permit directly; a new caller cannot steal a queued slot.
    if (waiting.length) waiting.shift()();
    else active--;
  }
}
async function gh(args) {
  const out = await ghOutput(args);
  return out ? JSON.parse(out) : null;
}
async function ghText(args) {
  try { return await ghOutput(args); } catch { return ""; }
}
function ghGraphql(query, fields = {}) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [key, value] of Object.entries(fields)) args.push("-F", `${key}=${value}`);
  return gh(args);
}
async function getAll(endpoint) {
  const pages = await gh(["api", "--paginate", "--slurp", endpoint]);
  if (Array.isArray(pages[0])) return pages.flat();
  if (pages[0]?.check_runs) return { ...pages[0], check_runs: pages.flatMap(page => page.check_runs || []) };
  return pages[0] || [];
}

// Completed Actions logs are immutable for a check-run ID/completion pair.
// Keep the cache local; never cache live review/merge state or incomplete logs.
const logCacheFile = path.join(root, "data/failure-log-cache.json");
let previousLogs = {};
try { previousLogs = JSON.parse(readFileSync(logCacheFile, "utf8")); } catch {}
const nextLogs = {};
const logRequests = new Map();

function classifyAuthor(login = "") {
  const normalized = login.toLowerCase();
  if (normalized.includes("coderabbit")) return "CodeRabbit";
  if (normalized.endsWith("[bot]") || normalized.includes("bot")) return "Bot";
  return "Human";
}

function markdownComment(comment, type) {
  const authorLogin = comment.user?.login || comment.author?.login || "unknown";
  const createdAt = comment.created_at || comment.createdAt || "";
  const pathLine = comment.path
    ? `${comment.path}${comment.line ? `:${comment.line}` : comment.position ? `:${comment.position}` : ""}`
    : "";
  return {
    id: String(comment.id || comment.node_id || `${type}-${createdAt}-${authorLogin}`),
    type,
    source: classifyAuthor(authorLogin),
    author: authorLogin,
    association: comment.author_association || "",
    path: comment.path || "",
    line: comment.line || comment.original_line || comment.position || null,
    location: pathLine,
    createdAt,
    updatedAt: comment.updated_at || "",
    url: comment.html_url || "",
    body: comment.body || "",
  };
}

async function failureLog(run) {
  const match = run.details_url?.match(/\/actions\/runs\/(\d+)/);
  if (!match) return "";
  const key = `${run.id}:${run.completed_at}:${run.conclusion}`;
  if (run.status === "completed" && previousLogs[key]) return nextLogs[key] = previousLogs[key];
  // Multiple failed checks can refer to the same Actions run.
  const runKey = `${match[1]}:${run.completed_at}`;
  if (!logRequests.has(runKey)) logRequests.set(runKey, ghText(["run", "view", match[1], "--repo", repoSlug, "--log-failed"]));
  let log = await logRequests.get(runKey);
  if (log.length > 60000) log = "[Showing the last 60,000 characters; full log is available on GitHub.]\n" + log.slice(-60000);
  if (run.status === "completed" && log) nextLogs[key] = log;
  return log;
}

function reviewSummary(review) {
  const authorLogin = review.user?.login || "unknown";
  return {
    id: String(review.id || review.node_id || `${authorLogin}-${review.submitted_at || ""}`),
    state: review.state || "",
    author: authorLogin,
    source: classifyAuthor(authorLogin),
    submittedAt: review.submitted_at || "",
    url: review.html_url || "",
  };
}

function uniqueBy(items, keyFn) {
  const seen = new Set();
  return items.filter((item) => {
    const key = keyFn(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function currentReviewCommentIds(pullRequestId) {
  const query = `
    query($pullRequestId: ID!, $after: String) {
      node(id: $pullRequestId) {
        ... on PullRequest {
          reviewThreads(first: 100, after: $after) {
            pageInfo {
              hasNextPage
              endCursor
            }
            nodes {
              isResolved
              isOutdated
              comments(first: 100) {
                nodes {
                  databaseId
                }
              }
            }
          }
        }
      }
    }
  `;
  const visible = new Set();
  const unresolved = new Set();
  let after = "";

  do {
    const result = await ghGraphql(query, {
      pullRequestId,
      after,
    });
    const threads = result?.data?.node?.reviewThreads;
    if (!threads) break;

    for (const thread of threads.nodes || []) {
      if (thread.isResolved || thread.isOutdated) continue;
      for (const comment of thread.comments?.nodes || []) {
        if (!comment.databaseId) continue;
        const id = String(comment.databaseId);
        visible.add(id);
        unresolved.add(id);
      }
    }

    after = threads.pageInfo?.hasNextPage ? threads.pageInfo.endCursor : "";
  } while (after);

  return { visible, unresolved };
}

async function collectPr(pr) {
  const number = pr.number;
  const [reviewComments, reviews, checks, combinedStatus, currentReviewComments] = await Promise.all([
    getAll(`repos/${repoSlug}/pulls/${number}/comments?per_page=100`),
    getAll(`repos/${repoSlug}/pulls/${number}/reviews?per_page=100`),
    getAll(`repos/${repoSlug}/commits/${pr.head.sha}/check-runs?per_page=100`),
    gh(["api", `repos/${repoSlug}/commits/${pr.head.sha}/status`]),
    currentReviewCommentIds(pr.node_id),
  ]);
  const checkRuns = checks?.check_runs || [];

  const comments = uniqueBy(
    [
      ...reviewComments
        .filter((comment) => currentReviewComments.visible.has(String(comment.id)))
        .map((comment) => ({
          ...markdownComment(comment, "Code"),
          unresolved: currentReviewComments.unresolved.has(String(comment.id)),
        })),
    ].filter((comment) => comment.body.trim()),
    (comment) => comment.id
  ).sort((a, b) => new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt));

  const failedRuns = await Promise.all(checkRuns
    .filter((run) => ["failure", "timed_out", "cancelled", "action_required"].includes(run.conclusion))
    .map(async (run) => ({
      id: run.id,
      name: run.name,
      status: run.status,
      conclusion: run.conclusion,
      startedAt: run.started_at,
      completedAt: run.completed_at,
      url: run.html_url || run.details_url || "",
      detailsUrl: run.details_url || "",
      app: run.app?.name || "",
      log: await failureLog(run),
      isPresubmit: /pre.?submit|presubmit|pre.?commit|lint|test|typecheck|build|ci/i.test(run.name),
    })));

  const statuses = (combinedStatus.statuses || [])
    .filter((statusItem) => ["failure", "error"].includes(statusItem.state))
    .map((statusItem) => ({
      id: statusItem.id,
      name: statusItem.context,
      state: statusItem.state,
      description: statusItem.description || "",
      url: statusItem.target_url || "",
      isPresubmit: /pre.?submit|presubmit|pre.?commit|lint|test|typecheck|build|ci/i.test(statusItem.context),
    }));

  return {
    number,
    title: pr.title,
    state: pr.state,
    draft: pr.draft,
    url: pr.html_url,
    author: pr.user?.login || "",
    base: pr.base?.ref || "",
    head: pr.head?.ref || "",
    headSha: pr.head?.sha || "",
    baseRepo: pr.base?.repo?.full_name || "",
    headRepo: pr.head?.repo?.full_name || "",
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    comments,
    reviews: reviews.map(reviewSummary),
    hasApprovedReview: reviews.some((review) => review.state === "APPROVED"),
    unresolvedComments: comments.filter((comment) => comment.unresolved),
    coderabbitComments: comments.filter((comment) => comment.source === "CodeRabbit"),
    nonCoderabbitComments: comments.filter((comment) => comment.source !== "CodeRabbit"),
    failures: [...failedRuns, ...statuses],
  };
}

async function collectReviewQueue(openPrs) {
  const { summarize } = require('../review-status');
  const teams = await getAll("user/teams?per_page=100");
  const slugs = teams.filter(t => t.organization.login.toLowerCase() === owner.toLowerCase()).map(t => t.slug);
  // Always read current reviews; PR.updated_at alone cannot invalidate reviews.
  const rows = await Promise.all(openPrs.filter(pr => pr.user?.login?.toLowerCase() !== author.toLowerCase()).map(async pr => {
    const reviews = await getAll(`repos/${repoSlug}/pulls/${pr.number}/reviews?per_page=100`);
    if (!summarize(pr, reviews, [], author, slugs)) return null;
    const events = await getAll(`repos/${repoSlug}/issues/${pr.number}/timeline?per_page=100`);
    return summarize(pr, reviews, events, author, slugs);
  }));
  return rows.filter(Boolean).sort((a,b) => Number(b.status === "awaiting_review") - Number(a.status === "awaiting_review") || new Date(b.updatedAt) - new Date(a.updatedAt));
}

async function main() {
  const started = Date.now();
  const openPrs = await getAll(`repos/${repoSlug}/pulls?state=${encodeURIComponent(state)}&per_page=100`);
  const prs = openPrs.filter(pr => pr.user?.login?.toLowerCase() === author.toLowerCase());
  const [reviewQueue, collected] = await Promise.all([
    collectReviewQueue(openPrs.filter(pr => pr.state === "open" && !pr.merged_at)),
    Promise.all(prs.map(collectPr)),
  ]);
  const data = { generatedAt: new Date().toISOString(), repo: repoSlug, author, state, reviewQueue, prs: collected };
  mkdirSync(path.join(root, "data"), { recursive: true });
  // Do not expose partial collection if any request failed.
  const output = path.join(root, "data/prs.json");
  writeFileSync(output + ".tmp", `${JSON.stringify(data, null, 2)}\n`);
  renameSync(output + ".tmp", output);
  writeFileSync(logCacheFile, JSON.stringify(nextLogs));
  console.log(`Wrote ${data.prs.length} PRs, ${data.prs.reduce((sum, pr) => sum + pr.comments.length, 0)} comments, ${data.prs.reduce((sum, pr) => sum + pr.failures.length, 0)} failures in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
