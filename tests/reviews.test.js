const {test} = require('node:test');
const assert = require('node:assert/strict');
const {summarize} = require('../review-status');
const pr = {number:1,state:'open',user:{login:'other'},requested_reviewers:[{login:'alex'}],requested_teams:[]};
const review = {id:10,user:{login:'alex'},state:'COMMENTED',submitted_at:'2026-12-07T10:00:00Z'};
const request = {event:'review_requested',requested_reviewer:{login:'alex'},created_at:'2026-12-07T09:00:00Z'};
test('submitting a review moves an outstanding request into reviewed, including comment-only reviews',()=>{
  const row=summarize(pr,[review],[request],'alex');
  assert.equal(row.status,'reviewed_open');assert.equal(row.review.state,'COMMENTED');
});
test('re-request after submission returns to awaiting with previous submission visible',()=>{
  const row=summarize(pr,[review],[{...request,created_at:'2026-12-07T11:00:00Z'}],'alex');
  assert.equal(row.status,'awaiting_review');assert.equal(row.requestedAgain,true);assert.equal(row.review.submittedAt,review.submitted_at);
});
test('team requests do not make an already submitted review look unsubmitted',()=>{
  const row=summarize({...pr,requested_reviewers:[],requested_teams:[{slug:'eng'}]},[review],[{...request,requested_reviewer:null,requested_team:{slug:'eng'}}],'alex',['eng']);
  assert.equal(row.status,'reviewed_open');
});
test('merged, closed, self-authored, unrelated and pending-only PRs are excluded',()=>{
  for(const patch of [{state:'closed'},{merged_at:'2026-12-07T12:00:00Z'},{user:{login:'Alex'}}]) assert.equal(summarize({...pr,...patch},[review],[],'alex'),null);
  assert.equal(summarize({...pr,requested_reviewers:[]},[{...review,state:'PENDING'}],[],'alex'),null);
  assert.equal(summarize(pr,[],[],'alex').status,'awaiting_review');
});
test('latest submitted review state wins; pending draft cannot override approval',()=>{
  const row=summarize({...pr,requested_reviewers:[]},[{...review,state:'APPROVED'},{...review,id:11,state:'PENDING',submitted_at:null}],[],'alex');
  assert.equal(row.review.state,'APPROVED');assert.equal(row.status,'reviewed_open');
});
