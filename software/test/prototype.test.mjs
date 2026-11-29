import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { experimentColumns, metricColumns, metrics, normalizeExperiment, rawColumns, rawRow, recordingReadiness } from '../experiment.mjs';
import { buildSeries, chartTimeWindow, niceScale, seriesSegments, timeTicks } from '../web/charts.js';
import { refs, XPlane } from '../xplane.mjs';

const values = {
  sim_time: 40, altitude_m: 9144, groundspeed_m_s: 185.2, ias_kt: 265, vertical_speed_fpm: 0,
  true_airspeed_m_s: 149.3, mach: 0.72, heading_true_deg: 95, outside_air_temp_c: 12, wind_speed_kt: 0,
  wind_direction_deg: 0,
  latitude: 32, longitude: 115, fuel_remaining_kg: 7000, engine_count: 2, total_weight_kg: 65000,
  engine_fuel_flow_kg_s: [0.4, 0.6, 99], paused: 0, replay: 0, sim_speed: 1, sim_speed_actual: 1,
  ground_speed_multiplier: 1, aircraft_path_base64: Buffer.from('Aircraft/ToLiss/a320.acf\0').toString('base64'),
};
const experiment = {
  target_ias_kt: 300, target_mach: 0.78, target_altitude_ft: 30000, engine_model: 'LEAP-1A26',
  route: 'EGLL-LFMN', cost_index: 0, run_number: 1, start_reference: 'SPEED', end_reference: 'TOC+10',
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
  assert.ok(Math.abs(first.trueAirspeedKt - 290.216) < 0.01);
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
  fixture.mutable.aircraft_path_base64 = 'Aircraft/ToLiss/a320.acf';
  const sample = await new XPlane(fixture.port).capture();
  assert.equal(sample.version, 'v1');
  assert.equal(sample.transport, 'REST');
  assert.equal(sample.raw.latitude, null);
  assert.equal(sample.raw.ias_kt, 265);
  assert.equal(sample.flow, null);
  assert.equal(sample.aircraft, 'Aircraft/ToLiss/a320.acf');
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
  assert.equal(total.geo_distance, 0);
  assert.equal(total.interval_wall_seconds, 1);
  const moved = metrics(first, make(41, 6999, { latitude: 32.001 }), metrics(null, first, null));
  assert.ok(moved.geo_distance > 0);
  assert.ok(moved.kg_nm_geo > 0);
  assert.ok(moved.ground_track_deg >= 0 && moved.ground_track_deg <= 360);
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

test('recording readiness blocks paused, accelerated and incomplete telemetry', () => {
  const sample = {
    raw: { ...values }, transport: 'REST', groundspeed_kt: 360, flow: 1,
  };
  assert.deepEqual(recordingReadiness(sample), { ready: true, blockers: [] });
  assert.equal(recordingReadiness({ ...sample, raw: { ...values, paused: 1 } }).ready, false);
  assert.ok(recordingReadiness({ ...sample, raw: { ...values, sim_speed: 2 } }).blockers.includes('time_rate'));
  assert.ok(recordingReadiness({ ...sample, raw: { ...values, fuel_remaining_kg: null } }).blockers.includes('missing_data'));
  assert.ok(recordingReadiness({ ...sample, raw: { ...values, mach: null } }).blockers.includes('missing_data'));
  assert.ok(recordingReadiness({ ...sample, flow: null }).blockers.includes('missing_data'));
  assert.deepEqual(recordingReadiness(null), { ready: false, blockers: ['disconnected'] });
});

test('experiment metadata is normalized and validated', () => {
  assert.deepEqual(normalizeExperiment(experiment), experiment);
  assert.throws(() => normalizeExperiment({ ...experiment, target_ias_kt: 50 }), /target_ias_kt/);
  assert.throws(() => normalizeExperiment({ ...experiment, engine_model: '' }), /engine_model/);
});

test('chart helpers ignore missing values, preserve gaps and produce usable scales', () => {
  const rows = [
    { timestamp: '2026-11-29T00:00:00.000Z', value: 10 },
    { timestamp: '2026-11-29T00:00:01.000Z', value: 12 },
    { timestamp: '2026-11-29T00:00:02.000Z', value: null },
    { timestamp: '2026-11-29T00:00:03.000Z', value: 14 },
    { timestamp: '2026-11-29T00:00:09.000Z', value: 16 },
  ];
  const points = buildSeries(rows, 'value');
  assert.deepEqual(points.map(point => point.value), [10, 12, 14, 16]);
  const segments = seriesSegments(points, 3000);
  assert.deepEqual(segments.map(segment => segment.map(point => point.value)), [[10, 12, 14], [16]]);

  const window = chartTimeWindow(rows);
  assert.equal(window.last - window.first, 15000);
  assert.equal(timeTicks(window.first, window.last, 3).length, 3);

  const scale = niceScale([30000, 30004, 30002]);
  assert.ok(scale.min < 30000 && scale.max > 30004);
  assert.ok(scale.ticks.length >= 3 && scale.ticks.length <= 10);
  const constant = niceScale([2300, 2300, 2300]);
  assert.ok(constant.min < 2300 && constant.max > 2300);
  assert.ok(constant.step > 0);
  assert.equal(niceScale([]), null);
});

test('raw export keeps selected fields and experiment metadata', () => {
  const sample = {
    raw: { ...values, altitude_m: 9144 }, altitude_ft: 30000, groundspeed_kt: 360,
    trueAirspeedKt: 290.3,
    total_fuel_flow_kg_h: 3600, aircraft: 'Aircraft/ToLiss/a320.acf', version: 'v3',
    xplaneVersion: 'mock', transport: 'REST', bindings: {}, timestamp: '2026-11-28T00:00:00.000Z',
  };
  const row = rawRow(
    sample,
    'Speed 300',
    ['first_sample'],
    ['ias_kt', 'true_airspeed_kt', 'mach', 'altitude_ft', 'fuel_remaining_kg'],
    experiment,
  );
  assert.equal(row.ias_kt, 265);
  assert.equal(row.true_airspeed_kt, 290.3);
  assert.equal(row.mach, 0.72);
  assert.equal(row.altitude_ft, 30000);
  assert.equal(row.fuel_remaining_kg, 7000);
  assert.equal(row.target_ias_kt, 300);
  assert.equal(row.engine_model, 'LEAP-1A26');
  assert.equal(Object.hasOwn(row, 'cumulative_fuel_used_kg'), false);
  assert.equal(Object.hasOwn(row, 'ground_track_deg'), false);
  for (const column of experimentColumns) {
    assert.ok(rawColumns.includes(column));
    assert.ok(metricColumns.includes(column));
  }
});

test('server records on the backend, exports both CSVs across reconnect, and recovers latest on restart', { timeout: 22000 }, async t => {
  const fixture = await mock();
  const root = fileURLToPath(new URL('../', import.meta.url));
  const work = mkdtempSync(join(tmpdir(), 'epq-test-'));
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
  const launch = () => spawn(process.execPath, [join(root, 'server.mjs')], {
    windowsHide: true,
    env: {
      ...process.env,
      EPQ_PORT: String(panelPort),
      XPLANE_PORT: String(fixture.port),
      EPQ_RECORDINGS_DIR: join(work, 'recordings'),
    },
    stdio: 'ignore',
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
    rmdirSync(work);
  });
  await until(async () => (await read()).latest?.transport === 'REST');
  fixture.mutable.paused = 1;
  await until(async () => (await read()).latest?.flags.includes('paused'));
  const blocked = await post('start', { label: 'Paused', experiment });
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /记录条件未就绪/);
  fixture.mutable.paused = 0;
  await until(async () => (await read()).latest?.recording?.ready);
  const missingMetadata = await post('start', { label: 'No experiment' });
  assert.equal(missingMetadata.status, 400);
  assert.match((await missingMetadata.json()).error, /缺少实验条件/);
  const start = await post('start', { label: '=阶段, "300 KIAS run 01"', experiment });
  assert.equal(start.status, 200);
  assert.equal((await post('start', { label: 'duplicate' })).status, 409);
  await until(async () => (await read()).run?.rows === 1);
  fixture.mutable.sim_time++;
  fixture.mutable.fuel_remaining_kg--;
  const running = await until(async () => { const { run } = await read(); return run.rows >= 2 && run; });
  assert.equal(running.metrics.kg_nm, 10);
  assert.deepEqual(running.experiment, experiment);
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
  const rawHeader = raw.trimStart().split('\r\n')[0].split(',');
  const metricHeader = computed.trimStart().split('\r\n')[0].split(',');
  for (const column of experimentColumns) {
    assert.ok(rawHeader.includes(column));
    assert.ok(metricHeader.includes(column));
  }
  assert.ok(rawHeader.includes('true_airspeed_kt'));
  assert.ok(rawHeader.includes('mach'));
  assert.ok(rawHeader.includes('outside_air_temp_c'));
  assert.ok(rawHeader.includes('wind_speed_kt'));
  assert.ok(rawHeader.includes('wind_direction_deg'));
  assert.ok(metricHeader.includes('distance_geo_nm'));
  assert.match(raw, /"'\=阶段, ""300 KIAS run 01"""/);
  assert.match(raw, /LEAP-1A26,EGLL-LFMN,0,1,SPEED,TOC\+10/);
  assert.match(raw, /disconnected/);
  assert.match(computed, /LEAP-1A26,EGLL-LFMN,0,1,SPEED,TOC\+10/);
  assert.match(computed, /,10,/);
  assert.deepEqual(raw.trimEnd().split('\r\n').slice(1).map(row => row.split(',')[0]),
    computed.trimEnd().split('\r\n').slice(1).map(row => row.split(',')[0]));
  await stopProcess();
  child = launch();
  const recovered = await until(async () => (await read()).run);
  assert.equal(recovered.id, running.id);
  assert.equal(await until(() => download('raw')), raw);
  assert.equal(fixture.stats.forbidden, 0);
});
