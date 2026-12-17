// Cloud relay: encrypted data only. No GitHub token or plaintext PR data leaves here.
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { encryptData } = require('./encrypt-data');
const config = require('../sync-config');
const runFile = path.join(__dirname, '../data/sync-run.json');
const headers = {apikey:config.anonKey, Authorization:`Bearer ${config.anonKey}`, 'Content-Type':'application/json'};
async function read(key) {
  const r = await fetch(`${config.url}/rest/v1/book_state?key=eq.${key}&select=state`, {headers,signal:AbortSignal.timeout(15000)});
  if (!r.ok) throw Error(`Cloud sync HTTP ${r.status}`);
  return (await r.json())[0]?.state || {};
}
async function write(value) {
  const r = await fetch(`${config.url}/rest/v1/book_state?on_conflict=key`, {method:'POST',headers:{...headers,Prefer:'resolution=merge-duplicates,return=minimal'},signal:AbortSignal.timeout(20000),body:JSON.stringify({key:'hiro-pr-tracker-sync-v1',state:value,updated_at:new Date().toISOString()})});
  if (!r.ok) throw Error(`Cloud sync HTTP ${r.status}`);
}
async function main(mode) {
  const previous = await read('hiro-pr-tracker-sync-v1');
  const now = new Date().toISOString();
  if (mode === 'begin') {
    const request = await read('hiro-pr-tracker-refresh-v1');
    writeFileSync(runFile,JSON.stringify({requestId:request.id || null,startedAt:now}));
    await write({...previous,status:'syncing',startedAt:now,error:null});
  } else {
    let run = {}; try {run=JSON.parse(readFileSync(runFile))} catch {}
    if (mode === 'success') {
      const plaintext = readFileSync(path.join(__dirname,'../data/prs.json'));
      await write({status:'ready',startedAt:run.startedAt || null,checkedAt:now,completedRequestId:run.requestId || null,snapshot:encryptData(plaintext),error:null});
    } else {
      await write({...previous,status:'error',startedAt:run.startedAt || previous.startedAt || null,failedAt:now,error:'GitHub sync failed. Check the publisher GitHub connection.',failedRequestId:run.requestId || null});
    }
  }
  console.log(`Cloud relay ${mode}`);
}
if(require.main===module) main(process.argv[2]).catch(e=>{console.error(e.message);process.exitCode=1});
module.exports = {read,write};
