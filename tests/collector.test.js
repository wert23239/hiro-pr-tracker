const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {execFileSync}=require('node:child_process');
test('collector paginates live PRs/reviews/timeline and excludes closed records without search',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hiro-collector-'));
 try{
  fs.mkdirSync(path.join(tmp,'scripts'));fs.mkdirSync(path.join(tmp,'bin'));
  fs.copyFileSync(path.join(__dirname,'../scripts/refresh.js'),path.join(tmp,'scripts/refresh.js'));
  fs.copyFileSync(path.join(__dirname,'../review-status.js'),path.join(tmp,'review-status.js'));
  fs.writeFileSync(path.join(tmp,'bin/gh'),`#!/usr/bin/env node
const args=process.argv.slice(2), endpoint=args.at(-1);
if(!args.includes('--slurp')) throw Error('Pagination must be explicitly slurped');
const pr={number:7,title:'Fixture',state:'open',user:{login:'other'},requested_reviewers:[{login:'wert23239'}],requested_teams:[]};
let pages;
if(endpoint.includes('/pulls?')) pages=[[pr],[{...pr,number:8,state:'closed'}]];
else if(endpoint.includes('user/teams')) pages=[[],[]];
else if(endpoint.includes('/reviews')) pages=[[],[{id:1,user:{login:'wert23239'},state:'APPROVED',submitted_at:'2026-12-07T10:00:00Z'}]];
else if(endpoint.includes('/timeline')) pages=[[{event:'review_requested',requested_reviewer:{login:'wert23239'},created_at:'2026-12-07T09:00:00Z'}],[]];
else throw Error('Unexpected endpoint '+endpoint);
process.stdout.write(JSON.stringify(pages));\n`,{mode:0o755});
  execFileSync(process.execPath,[path.join(tmp,'scripts/refresh.js')],{env:{...process.env,PATH:path.join(tmp,'bin')+path.delimiter+process.env.PATH},stdio:'pipe'});
  const d=JSON.parse(fs.readFileSync(path.join(tmp,'data/prs.json')));assert.equal(d.prs.length,0);assert.equal(d.reviewQueue.length,1);assert.equal(d.reviewQueue[0].status,'reviewed_open');assert.equal(d.reviewQueue[0].review.state,'APPROVED');
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
});
