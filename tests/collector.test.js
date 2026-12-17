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

test('collector bounds concurrent calls, caches completed logs, and preserves snapshot on failure',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hiro-fast-collector-'));
 try {
  fs.mkdirSync(path.join(tmp,'scripts'));fs.mkdirSync(path.join(tmp,'bin'));
  fs.copyFileSync(path.join(__dirname,'../scripts/refresh.js'),path.join(tmp,'scripts/refresh.js'));
  fs.copyFileSync(path.join(__dirname,'../review-status.js'),path.join(tmp,'review-status.js'));
  fs.writeFileSync(path.join(tmp,'bin/gh'),`#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const root=path.dirname(__dirname), args=process.argv.slice(2), endpoint=args.at(-1);
const record=event=>fs.appendFileSync(path.join(root,'calls'),JSON.stringify({event,pid:process.pid,args})+'\\n');
record('start');
setTimeout(()=>{
 record('end');
 if(fs.existsSync(path.join(root,'fail'))&&endpoint.includes('/reviews'))process.exit(42);
 const pr={number:7,node_id:'PR7',title:'Fixture',state:'open',user:{login:'wert23239'},head:{sha:'abc',ref:'feature'},base:{ref:'main'}};
 let out;
 if(args[0]==='run')out='failed test log';
 else if(args.includes('graphql'))out={data:{node:{reviewThreads:{nodes:[{isResolved:false,isOutdated:false,comments:{nodes:[{databaseId:11}]}}],pageInfo:{hasNextPage:false}}}}};
 else if(endpoint.includes('/pulls?'))out=[[pr,{...pr,number:8,user:{login:'other'}}]];
 else if(endpoint==='user/teams?per_page=100')out=[[]];
 else if(endpoint.includes('/comments'))out=[[{id:11,body:'Please fix',user:{login:'reviewer'}}]];
 else if(endpoint.includes('/reviews'))out=[[{id:1,user:{login:'reviewer'},state:'APPROVED'}]];
 else if(endpoint.includes('/check-runs'))out=[{check_runs:[{id:99,name:'test',status:'completed',conclusion:'failure',completed_at:'2026-12-17T10:00:00Z',details_url:'https://github.com/example/repo/actions/runs/12'}]}];
 else if(endpoint.endsWith('/status'))out={statuses:[]};
 else throw Error('Unexpected endpoint '+endpoint);
 process.stdout.write(typeof out==='string'?out:JSON.stringify(out));
},40);
`,{mode:0o755});
  const run=()=>execFileSync(process.execPath,[path.join(tmp,'scripts/refresh.js')],{env:{...process.env,PATH:path.join(tmp,'bin')+path.delimiter+process.env.PATH,HIRO_GH_CONCURRENCY:'3'},stdio:'pipe'});
  run();let snapshot=fs.readFileSync(path.join(tmp,'data/prs.json'),'utf8');const d=JSON.parse(snapshot);
  assert.equal(d.prs[0].comments[0].id,'11');assert.equal(d.prs[0].failures[0].log,'failed test log');assert.equal(d.reviewQueue.length,0);
  const events=fs.readFileSync(path.join(tmp,'calls'),'utf8').trim().split('\n').map(JSON.parse);
  let active=0,max=0;for(const e of events){active+=e.event==='start'?1:-1;max=Math.max(max,active)}
  assert(max>1,'requests should overlap');assert(max<=3,'global concurrency cap must hold');
  assert(!events.some(e=>e.args.at(-1).includes('/timeline')),'unrelated PR does not need timeline');
  run();const repeated=fs.readFileSync(path.join(tmp,'calls'),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(repeated.filter(e=>e.event==='start'&&e.args[0]==='run').length,1,'completed log must only download once');
  snapshot=fs.readFileSync(path.join(tmp,'data/prs.json'),'utf8');
  fs.writeFileSync(path.join(tmp,'fail'),'');assert.throws(run);
  assert.equal(fs.readFileSync(path.join(tmp,'data/prs.json'),'utf8'),snapshot,'failed partial collection must not overwrite successful snapshot');
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
});
