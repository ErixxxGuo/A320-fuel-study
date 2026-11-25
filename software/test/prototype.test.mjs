import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { metrics, rawRow } from '../experiment.mjs';
import { refs, XPlane } from '../xplane.mjs';

const values = {
  sim_time: 40, altitude_m: 9144, groundspeed_m_s: 185.2, ias_kt: 265, vertical_speed_fpm: 0,
  latitude: 32, longitude: 115, fuel_remaining_kg: 7000, engine_count: 2, total_weight_kg: 65000,
  engine_fuel_flow_kg_s: [0.4, 0.6, 99], paused: 0, replay: 0, sim_speed: 1, sim_speed_actual: 1,
  ground_speed_multiplier: 1, aircraft_path_base64: Buffer.from('Aircraft/ToLiss/a320.acf\0').toString('base64'),
};
const bindings = Object.entries(refs).map(([key, [name, value_type]], index) => ({ key, id: 100 + index, name, value_type }));
const sendJson = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};
const wsFrame = value => {
  const body = Buffer.from(JSON.stringify(value));
  const extended = body.length >= 126;
  const header = Buffer.from(extended ? [0x81, 126, body.length >> 8, body.length & 255] : [0x81, body.length]);
  return Buffer.concat([header, body]);
};

async function mock({ useWebSocket = false, versions = ['v1', 'v2', 'v3'] } = {}) {
  const mutable = { ...values };
  const stats = { subscriptions: 0, reads: 0, forbidden: 0, offline: false, omit: [], idOffset: 0 };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') { stats.forbidden++; return sendJson(res, 405, {}); }
    assert.equal(req.headers.accept, 'application/json');
    assert.equal(req.headers['content-type'], 'application/json');
    if (stats.offline) return sendJson(res, 503, {});
    if (url.pathname === '/api/capabilities') {
      return versions.length ? sendJson(res, 200, { api: { versions }, 'x-plane': { version: 'mock' } }) : sendJson(res, 404, {});
    }
    const version = ['v3', 'v2', 'v1'].find(item => versions.includes(item)) ?? 'v1';
    if (!url.pathname.startsWith(`/api/${version}/`)) return sendJson(res, 404, {});
    if (url.pathname.endsWith('/datarefs')) {
      const names = url.searchParams.getAll('filter[name]');
      return sendJson(res, 200, { data: bindings.filter(b => names.includes(b.name) && !stats.omit.includes(b.key))
        .map(b => ({ ...b, id: b.id + stats.idOffset })) });
    }
    const read = /\/datarefs\/(\d+)\/value$/.exec(url.pathname);
    if (read) {
      stats.reads++;
      const entry = bindings.find(b => b.id + stats.idOffset === Number(read[1]));
      if (!entry) return sendJson(res, 404, { error_code: 'invalid_dataref_id' });
      return sendJson(res, 200, { data: mutable[entry.key] });
    }
    return sendJson(res, 404, {});
  });
  const sockets = new Set();
  let push = () => {};
  server.on('upgrade', (req, socket) => {
    socket.on('error', error => {
      if (error.code !== 'ECONNRESET') throw error;
    });
    if (!useWebSocket) { socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return; }
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const hash = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${hash}\r\n\r\n`);
    let received = Buffer.alloc(0);
    socket.on('data', chunk => {
      received = Buffer.concat([received, chunk]);
      if (received.length < 6) return;
      if ((received[0] & 15) === 8) { socket.end(Buffer.from([0x88, 0])); return; }
      const shortLength = received[1] & 127;
      const offset = shortLength === 126 ? 4 : 2;
      const length = shortLength === 126 ? received.readUInt16BE(2) : shortLength;
      if (received.length < offset + 4 + length) return;
      const mask = received.subarray(offset, offset + 4);
      const message = JSON.parse(received.subarray(offset + 4, offset + 4 + length).map((value, i) => value ^ mask[i % 4]).toString());
      received = received.subarray(offset + 4 + length);
      if (message.type !== 'dataref_subscribe_values') { stats.forbidden++; socket.destroy(); return; }
      stats.subscriptions++;
      socket.write(wsFrame({ type: 'result', req_id: message.req_id, success: true }));
      const requested = bindings.filter(b => message.params.datarefs.some(d => d.id === b.id));
      push = keys => socket.write(wsFrame({ type: 'dataref_update_values', data: Object.fromEntries(
        requested.filter(b => keys.includes(b.key)).map(b => [b.id, mutable[b.key]]),
      ) }));
      push(Object.keys(mutable));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { stats, mutable, port: server.address().port, push: (...keys) => push(keys),
    close: () => { for (const socket of sockets) socket.destroy(); return new Promise(resolve => server.close(resolve)); } };
}

async function until(fn, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await fn().catch(() => null);
    if (result) return result;
    await delay(75);
  }
  assert.fail('timed out waiting for expected state');
}

test('WebSocket finds IDs, merges incremental updates and falls back to REST after silence', async t => {
  const fixture = await mock({ useWebSocket: true });
  const client = new XPlane(fixture.port);
  t.after(async () => { client.closeSocket(); await fixture.close(); });
  assert.equal((await client.capture()).transport, 'REST');
  const first = await until(async () => { const reading = await client.capture(); return reading.transport === 'WebSocket' && reading; });
  assert.equal(first.version, 'v3');
  assert.equal(first.altitude_ft, 30000);
  assert.equal(first.groundspeed_kt, 360);
  assert.equal(first.total_fuel_flow_kg_h, 3600);
  assert.equal(first.aircraft, 'Aircraft/ToLiss/a320.acf');
  const initialReads = fixture.stats.reads;
  fixture.mutable.sim_time++;
  fixture.push('sim_time');
  const next = await until(async () => { const reading = await client.capture(); return reading.raw.sim_time === 41 && reading; });
  assert.equal(next.flow, 1);
  assert.equal(fixture.stats.reads, initialReads);
  await delay(2550);
  assert.equal((await client.capture()).transport, 'REST');
  assert.equal(fixture.stats.subscriptions, 1);
  assert.equal(fixture.stats.forbidden, 0);
});

test('missing capability and optional DataRef use v1 REST and keep missing readings empty', async t => {
  const fixture = await mock({ versions: [] });
  t.after(fixture.close);
  fixture.stats.omit.push('latitude');
  fixture.mutable.engine_fuel_flow_kg_s = [0.4];
  const sample = await new XPlane(fixture.port).capture();
  assert.equal(sample.version, 'v1');
  assert.equal(sample.transport, 'REST');
  assert.equal(sample.raw.latitude, null);
  assert.equal(sample.raw.ias_kt, 265);
  assert.equal(sample.flow, null);
});

test('REST discards expired bindings and engine totals use only valid active slots', async t => {
  const fixture = await mock();
  const client = new XPlane(fixture.port);
  t.after(async () => { client.closeSocket(); await fixture.close(); });
  fixture.mutable.engine_fuel_flow_kg_s = [0.4, 0.6, null];
  assert.equal((await client.capture()).flow, 1);
  fixture.stats.idOffset = 1; // Most old IDs now resolve to the wrong fields.
  const stale = await client.capture();
  assert.equal(stale.transport, null);
  assert.equal(stale.raw.fuel_remaining_kg, null);
  fixture.mutable.engine_fuel_flow_kg_s = [0.4, null, null];
  const renewed = await client.capture();
  assert.equal(renewed.transport, 'REST');
  assert.equal(renewed.raw.fuel_remaining_kg, 7000);
  assert.equal(renewed.total_fuel_flow_kg_h, null);
  assert.equal(rawRow(renewed, 'Test', []).engine_2_fuel_flow_kg_s, null);
});

test('interval totals are reproducible and exclude gaps, pauses, accelerated time, fuel increases and resets', () => {
  const make = (seconds, fuel, extras = {}, options = {}) => ({
    raw: { ...values, sim_time: seconds, fuel_remaining_kg: fuel, ...extras },
    monotonic: (seconds - 40) * 1000, groundspeed_kt: 360, flow: 1, generation: 1, transport: 'WebSocket', ...options,
  });
  const first = make(40, 7000);
  const second = make(41, 6999);
  const total = metrics(first, second, metrics(null, first, null));
  assert.equal(total.tank, 1);
  assert.equal(total.flow, 1);
  assert.equal(total.distance, 0.1);
  assert.equal(total.kg_nm, 10);
  assert.equal(total.interval_wall_seconds, 1);
  for (const [input, flag] of [
    [make(42, 6998, { paused: 1 }), 'paused'], [make(42, 6998, { sim_speed: 2 }), 'time_rate'],
    [make(42, 6998, { replay: 1 }), 'replay'], [make(42, 6998, { ground_speed_multiplier: 2 }), 'time_rate'],
    [make(42, 6998, {}, { generation: 2 }), 'source_changed'], [make(45, 6995), 'sample_gap'],
    [make(41, 6999), 'sim_clock'], [make(42, 7001), 'fuel_increase'], [make(42, 6998, {}, { transport: null }), 'disconnected'],
  ]) {
    const skipped = metrics(second, input, total);
    assert.ok(skipped.flags.includes(flag), skipped.flags.join(','));
    assert.equal(skipped.excluded, 1);
    assert.equal(skipped.distance, 0.1);
  }
  const zero = metrics({ ...first, groundspeed_kt: 0 }, { ...second, groundspeed_kt: 0 }, null);
  assert.equal(zero.kg_nm, null);
  const reset = metrics(null, make(0, 6998), total, second);
  assert.ok(reset.flags.includes('flight_reset'));
  assert.equal(reset.kg_nm, null);
});

test('server records on the backend, exports both CSVs across reconnect, and recovers latest on restart', { timeout: 22000 }, async t => {
  const fixture = await mock();
  const root = fileURLToPath(new URL('../', import.meta.url));
  const work = mkdtempSync(join(root, 'test', 'session-'));
  for (const name of ['server.mjs', 'experiment.mjs', 'xplane.mjs']) copyFileSync(join(root, name), join(work, name));
  const scratch = createServer();
  scratch.listen(0, '127.0.0.1');
  await once(scratch, 'listening');
  const panelPort = scratch.address().port;
  await new Promise(resolve => scratch.close(resolve));
  const base = `http://127.0.0.1:${panelPort}`;
  const read = async () => (await fetch(base + '/api/state')).json();
  const post = (route, body) => fetch(base + '/api/' + route, {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const launch = () => spawn(process.execPath, [join(work, 'server.mjs')], {
    windowsHide: true, env: { ...process.env, EPQ_PORT: String(panelPort), XPLANE_PORT: String(fixture.port) }, stdio: 'ignore',
  });
  let child = launch();
  async function stopProcess() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  t.after(async () => {
    await stopProcess();
    await fixture.close();
    const recordings = join(work, 'recordings');
    for (const file of readdirSync(recordings)) unlinkSync(join(recordings, file));
    rmdirSync(recordings);
    for (const file of ['server.mjs', 'experiment.mjs', 'xplane.mjs']) unlinkSync(join(work, file));
    rmdirSync(work);
  });
  await until(async () => (await read()).latest?.transport === 'REST');
  const start = await post('start', { label: '=阶段, "Step Climb"' });
  assert.equal(start.status, 200);
  assert.equal((await post('start', { label: 'duplicate' })).status, 409);
  await until(async () => (await read()).run?.rows === 1);
  fixture.mutable.sim_time++;
  fixture.mutable.fuel_remaining_kg--;
  const running = await until(async () => { const { run } = await read(); return run.rows >= 2 && run; });
  assert.equal(running.metrics.kg_nm, 10);
  fixture.stats.offline = true;
  await until(async () => (await read()).run.metrics.flags.includes('disconnected'));
  fixture.mutable.sim_time++;
  fixture.mutable.fuel_remaining_kg--;
  fixture.stats.offline = false;
  const reconnected = await until(async () => {
    const state = await read();
    return state.latest.transport === 'REST' && state.run.metrics.flags.includes('source_changed') && state.run;
  });
  assert.equal(reconnected.metrics.distance, 0.1);
  const stopped = await (await post('stop', {})).json();
  assert.equal(stopped.run.phase, 'stopped');
  const download = async name => {
    const response = await fetch(`${base}/api/recordings/${running.id}/${name}.csv`);
    assert.equal(response.status, 200);
    return response.text();
  };
  const raw = await download('raw');
  const computed = await download('metrics');
  assert.match(raw, /"'\=阶段, ""Step Climb"""/);
  assert.match(raw, /disconnected/);
  assert.match(computed, /,10\r\n/);
  assert.deepEqual(raw.trimEnd().split('\r\n').slice(1).map(row => row.split(',')[0]),
    computed.trimEnd().split('\r\n').slice(1).map(row => row.split(',')[0]));
  await stopProcess();
  child = launch();
  const recovered = await until(async () => (await read()).run);
  assert.equal(recovered.id, running.id);
  assert.equal(await until(() => download('raw')), raw);
  assert.equal(fixture.stats.forbidden, 0);
});
