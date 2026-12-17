#!/usr/bin/env node
// Long-lived publisher: immediate Realtime wakeups, periodic catch-up if offline.
const { spawn } = require('node:child_process');
const path = require('node:path');
const config = require('../sync-config');
const topic = 'realtime:hiro-pr-tracker-refresh-v1';

function createScheduler(publish, { onError = console.error } = {}) {
  let running = null;
  let pending = false;
  let lastId = null;
  function request(id) {
    if (id && id === lastId) return;
    if (id) lastId = id;
    // A scheduled tick during a run doesn't require another run. A new user
    // request does: its request row may have arrived after sync-state begin.
    if (running) { if (id) pending = true; return running; }
    running = Promise.resolve().then(publish).catch(onError).finally(() => {
      running = null;
      if (pending) { pending = false; request(); }
    });
    return running;
  }
  return { request };
}

function main() {
  const scheduler = createScheduler(() => new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn('/bin/zsh', [path.join(__dirname, 'publish-refresh.sh')], { stdio: 'inherit', cwd: path.join(__dirname, '..') });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      console.log(`${new Date().toISOString()} Publisher finished in ${((Date.now()-started)/1000).toFixed(1)}s (exit ${code}, signal ${signal || 'none'})`);
      code === 0 ? resolve() : reject(new Error(`Publisher exited ${code ?? signal}`));
    });
  }));
  let socket;
  let heartbeat;
  let retry;
  let ref = 0;
  let stopping = false;
  function connect() {
    if (stopping) return;
    socket = new WebSocket(config.url.replace('https:', 'wss:') + '/realtime/v1/websocket?apikey=' + config.anonKey + '&vsn=1.0.0');
    socket.onopen = () => {
      socket.send(JSON.stringify({ topic, event: 'phx_join', payload: { config: { broadcast: { self: false, ack: false }, presence: { key: '' }, postgres_changes: [], private: false } }, ref: String(++ref) }));
      heartbeat = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(++ref) }));
      }, 25000);
    };
    socket.onmessage = ({ data }) => {
      let msg; try { msg = JSON.parse(data); } catch { return; }
      if (msg.topic !== topic) return;
      if (msg.event === 'phx_reply') {
        if (msg.payload?.status === 'ok') console.log(`${new Date().toISOString()} Realtime refresh listener ready`);
        else socket.close();
      }
      if (msg.event === 'phx_error' || msg.event === 'phx_close') socket.close();
      if (msg.event === 'broadcast' && msg.payload?.event === 'refresh' && typeof msg.payload.payload?.id === 'string') {
        console.log(`${new Date().toISOString()} Immediate refresh requested`);
        scheduler.request(msg.payload.payload.id);
      }
    };
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      clearInterval(heartbeat);
      if (!stopping) retry = setTimeout(connect, 3000);
    };
  }
  connect();
  scheduler.request();
  // Recover missed broadcasts/restarts and keep snapshots current automatically.
  const periodic = setInterval(() => scheduler.request(), 60000);
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    stopping = true; clearInterval(periodic); clearInterval(heartbeat); clearTimeout(retry); socket?.close();
    // launchd terminates the entire process group, including an in-flight child.
    process.exit(0);
  });
}
if (require.main === module) main();
module.exports = { createScheduler };
