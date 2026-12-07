(function (root) {
  function summarize(pr, reviews, events, author, teamSlugs = []) {
    if (pr.state !== 'open' || pr.merged_at || pr.user?.login?.toLowerCase() === author.toLowerCase()) return null;
    const mine = reviews.filter(r => r.user?.login?.toLowerCase() === author.toLowerCase() && ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'].includes(r.state) && r.submitted_at)
      .sort((a,b) => new Date(b.submitted_at)-new Date(a.submitted_at) || b.id-a.id)[0];
    const direct = (pr.requested_reviewers || []).some(r => r.login.toLowerCase() === author.toLowerCase());
    const team = (pr.requested_teams || []).some(t => teamSlugs.includes(t.slug));
    if (!mine && !direct && !team) return null;
    const requestedAt = events.filter(e => e.event === 'review_requested' &&
      (e.requested_reviewer?.login?.toLowerCase() === author.toLowerCase() || teamSlugs.includes(e.requested_team?.slug)))
      .reduce((last,e) => Math.max(last, Date.parse(e.created_at) || 0), 0);
    const awaiting = (direct || team) && (!mine || requestedAt > Date.parse(mine.submitted_at));
    return {
      number: pr.number, title: pr.title, url: pr.html_url, author: pr.user?.login || '',
      state: pr.state, mergedAt: pr.merged_at || null, draft: Boolean(pr.draft), updatedAt: pr.updated_at,
      status: awaiting ? 'awaiting_review' : 'reviewed_open',
      review: mine ? { state: mine.state, submittedAt: mine.submitted_at, url: mine.html_url } : null,
      requestedAgain: Boolean(awaiting && mine),
    };
  }
  if (typeof module === 'object') module.exports = { summarize };
  else root.HiroReviews = { summarize };
})(typeof globalThis === 'object' ? globalThis : this);
