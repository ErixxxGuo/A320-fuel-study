import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { experimentColumns, metricColumns, metrics, normalizeExperiment, rawColumns, rawRow, recordingReadiness, routeGates, selectedRawColumns } from '../experiment.mjs';
import { buildSeries, chartTimeWindow, niceScale, seriesSegments, timeTicks } from '../web/charts.js';
import { refs, XPlane } from '../xplane.mjs';
import { gateCrossing, observe } from '../segment.mjs';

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
  route: 'EGLL-LFMN', cost_index: 0, run_number: 1, start_reference: 'SPEED', end_reference: 'FIX',
  start_lat: 32, start_lon: 115.001, start_course: 90, end_lat: 32, end_lon: 115.003, end_course: 90, setup_confirmed: true,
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
      if (stats.onRead) return stats.onRead(entry.key, value => sendJson(res, 200, { data: value }));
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

test('recording capture ignores WS cache and rejects wide REST clock and wall windows', async t => {
  const fixture = await mock({ useWebSocket: true });
  const client = new XPlane(fixture.port);
  t.after(async () => { client.closeSocket(); await fixture.close(); });
  await client.capture();
  await until(async () => client.wsReady);
  fixture.mutable.fuel_remaining_kg = 6999;
  const coherent = await client.capture({ coherent: true });
  assert.equal(coherent.transport, 'REST');
  assert.equal(coherent.raw.fuel_remaining_kg, 6999);
  assert.equal(recordingReadiness(coherent).ready, true);
  assert.equal((await client.capture()).raw.fuel_remaining_kg, 7000);
  assert.equal(recordingReadiness(await client.capture()).ready, false);
  let clockReads = 0;
  fixture.stats.onRead = (key, send) => send(key === 'sim_time' ? 40 + clockReads++ * 0.3 : fixture.mutable[key]);
  const skewed = await client.capture({ coherent: true });
  assert.equal(skewed.raw.sim_time, null);
  assert.ok(skewed.coherence.simTimeAfter - skewed.coherence.simTimeBefore > 0.25);
  assert.ok(recordingReadiness(skewed).blockers.includes('unsynced'));
  fixture.stats.onRead = (key, send) => key === 'fuel_remaining_kg'
    ? setTimeout(() => send(6999), 340) : send(fixture.mutable[key]);
  const slow = await client.capture({ coherent: true });
  assert.ok(slow.coherence.windowMs > 300);
  assert.ok(recordingReadiness(slow).blockers.includes('unsynced'));
});

test('interval totals are reproducible and exclude gaps, pauses, accelerated time, fuel increases and resets', () => {
  const make = (seconds, fuel, extras = {}, options = {}) => ({
    raw: { ...values, sim_time: seconds, fuel_remaining_kg: fuel, ...extras },
    monotonic: (seconds - 40) * 1000, groundspeed_kt: 360, flow: 1, generation: 1, transport: 'REST', aircraft: 'Aircraft/ToLiss/a320.acf', coherence: { ok: true }, ...options,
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
    assert.equal(skipped.invalid_run, true);
    for (const key of ['distance', 'tank', 'flow', 'dt', 'kg_nm', 'kg_nm_geo']) assert.equal(skipped[key], null);
  }
  const zero = metrics({ ...first, groundspeed_kt: 0 }, { ...second, groundspeed_kt: 0 }, null);
  assert.equal(zero.kg_nm, null);
  const reset = metrics(null, make(0, 6998), total, second);
  assert.ok(reset.flags.includes('flight_reset'));
  assert.equal(reset.kg_nm, null);
});

test('recording readiness blocks paused, accelerated and incomplete telemetry', () => {
  const sample = {
    raw: { ...values }, transport: 'REST', groundspeed_kt: 360, flow: 1, aircraft: 'Aircraft/ToLissA320_V1p3p2/a320.acf', coherence: { ok: true },
  };
  assert.deepEqual(recordingReadiness(sample), { ready: true, blockers: [] });
  assert.equal(recordingReadiness({ ...sample, raw: { ...values, paused: 1 } }).ready, false);
  assert.ok(recordingReadiness({ ...sample, raw: { ...values, sim_speed: 2 } }).blockers.includes('time_rate'));
  assert.ok(recordingReadiness({ ...sample, raw: { ...values, fuel_remaining_kg: null } }).blockers.includes('missing_data'));
  assert.ok(recordingReadiness({ ...sample, raw: { ...values, mach: null } }).blockers.includes('missing_data'));
  assert.ok(recordingReadiness({ ...sample, flow: null }).blockers.includes('missing_data'));
  for (const key of ['ias_kt', 'altitude_m']) assert.equal(recordingReadiness({ ...sample, raw: { ...values, [key]: null } }).ready, false);
  for (const aircraft of [null, 'Aircraft/Other/a320.acf', 'Aircraft/ToLissA321/a321.acf']) {
    assert.ok(recordingReadiness({ ...sample, aircraft }).blockers.includes('wrong_aircraft'));
  }
  for (const raw of [{ ...values, engine_count: 1 }, { ...values, engine_fuel_flow_kg_s: [0.4, 0] }]) {
    assert.ok(recordingReadiness({ ...sample, raw }).blockers.includes('engine_configuration'));
  }
  assert.deepEqual(recordingReadiness(null), { ready: false, blockers: ['disconnected'] });
});

test('experiment metadata is normalized and validated', () => {
  assert.deepEqual(normalizeExperiment(experiment), experiment);
  assert.throws(() => normalizeExperiment({ ...experiment, target_ias_kt: 50 }), /target_ias_kt/);
  assert.throws(() => normalizeExperiment({ ...experiment, engine_model: '' }), /engine_model/);
  assert.throws(() => normalizeExperiment({ ...experiment, setup_confirmed: false }), /核对/);
  assert.throws(() => normalizeExperiment({ ...experiment, start_lat: null }), /start_lat/);
  assert.throws(() => normalizeExperiment({ ...experiment, end_course: 270 }), /方向/);
});

test('coordinate gates reject reverse, off-track, stale and unbracketed crossings', () => {
  const make = (sim_time, longitude, extras = {}, fields = {}) => ({
    raw: { ...values, sim_time, longitude, ...extras },
    timestamp: new Date(sim_time * 1000).toISOString(), monotonic: sim_time * 1000,
    groundspeed_kt: 360, flow: 1, generation: 1, transport: 'REST', coherence: { ok: true },
    aircraft: 'Aircraft/ToLiss/a320.acf', ...fields,
  });
  const gates = routeGates(experiment);
  const fresh = () => ({ phase: 'armed', gates, rows: 0 });
  const upstream = make(40, 115);
  const startAfter = make(41, 115.002);
  assert.ok(gateCrossing(gates.start, upstream, startAfter) > 0);
  assert.equal(gateCrossing(gates.start, startAfter, upstream), null);
  assert.equal(observe(fresh(), startAfter).result.flags[0], 'missed_start_gate');
  const stale = fresh();
  observe(stale, upstream);
  assert.ok(observe(stale, make(44, 115.002)).result.flags.includes('sample_gap'));
  const offTrack = fresh();
  observe(offTrack, make(40, 115, { latitude: 32.01 }));
  assert.ok(observe(offTrack, make(41, 115.002, { latitude: 32.01 })).result.flags.includes('missed_start_gate'));
  const missesEnd = fresh();
  observe(missesEnd, upstream);
  missesEnd.rows += observe(missesEnd, startAfter).entries.length;
  const pastEnd = make(50, 115.004, { latitude: 32.009 });
  for (let t = 42; t < 50; t++) {
    const r = observe(missesEnd, make(t, 115.002, { latitude: 32 + (t - 41) * 0.001 }));
    assert.equal(r.terminal, undefined);
    missesEnd.rows += r.entries.length;
  }
  assert.ok(observe(missesEnd, pastEnd).result.flags.includes('missed_end_gate'));
  const invalid = fresh();
  observe(invalid, upstream);
  invalid.rows += observe(invalid, startAfter).entries.length;
  assert.equal(observe(invalid, make(42, 115.004, {}, { coherence: { ok: false } })).terminal, 'invalid');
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
    experiment,
  );
  const filtered = selectedRawColumns(['ias_kt']);
  assert.ok(filtered.includes('ias_kt') && filtered.includes('sample_role'));
  for (const key of ['fuel_remaining_kg', 'latitude', 'groundspeed_kt']) assert.ok(!filtered.includes(key));
  assert.equal(row.altitude_m, values.altitude_m);
  assert.deepEqual(row.engine_fuel_flow_kg_s, values.engine_fuel_flow_kg_s);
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

test('server records the gated segment, retains evidence, rejects gaps and recovers safely', { timeout: 26000 }, async t => {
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
  await until(async () => (await read()).latest?.recording?.ready);
  fixture.mutable.paused = 1;
  await until(async () => (await read()).latest?.flags.includes('paused'));
  assert.equal((await post('start', { label: 'Paused', experiment })).status, 409);
  fixture.mutable.paused = 0;
  await until(async () => (await read()).latest?.recording?.ready);
  assert.equal((await post('start', { label: 'No experiment' })).status, 400);
  const start = await post('start', { label: '=阶段, "300 KIAS run 01"', fields: ['ias_kt'], experiment });
  assert.equal(start.status, 200);
  const armed = (await start.json()).run;
  assert.equal(armed.phase, 'armed');
  assert.equal((await post('start', { label: 'duplicate' })).status, 409);
  const setPoint = (sim_time, longitude, fuel_remaining_kg) => Object.assign(fixture.mutable, { sim_time, longitude, fuel_remaining_kg });
  const step = async (time, lon, fuel) => {
    setPoint(time, lon, fuel);
    return until(async () => { const state = await read(); return state.latest?.raw.sim_time === time && state; });
  };
  assert.equal((await step(41, 115, 6998)).run.phase, 'armed');
  assert.equal((await step(42, 115.002, 6996)).run.phase, 'recording');
  const finished = (await step(43, 115.004, 6994)).run;
  assert.equal(finished.phase, 'completed');
  assert.equal(finished.rows, 3);
  assert.deepEqual(finished.experiment, experiment);
  assert.ok(Math.abs(finished.metrics.tank - 2) < 1e-7);
  assert.ok(Math.abs(finished.metrics.dt - 1) < 1e-7);
  const download = async (id, name) => {
    const response = await fetch(base + '/api/recordings/' + id + '/' + name);
    assert.equal(response.status, 200);
    return response.text();
  };
  const raw = await download(armed.id, 'raw.csv');
  const computed = await download(armed.id, 'metrics.csv');
  const header = raw.trimStart().split('\r\n')[0].split(',');
  for (const column of experimentColumns) assert.ok(header.includes(column));
  assert.ok(header.includes('ias_kt') && !header.includes('fuel_remaining_kg') && !header.includes('longitude'));
  assert.match(raw, /start_before/);
  assert.match(raw, /start_after/);
  assert.match(raw, /end_after/);
  assert.match(computed, /completed/);
  const [meta, ...records] = (await download(armed.id, 'full.jsonl')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(meta.selectedFields, ['ias_kt']);
  const final = records.pop();
  const rows = records.map(entry => entry.raw);
  assert.equal(rows[1].fuel_remaining_kg, 6996);
  assert.equal(rows[1].groundspeed_m_s, values.groundspeed_m_s);
  assert.deepEqual(rows[1].engine_fuel_flow_kg_s, values.engine_fuel_flow_kg_s);
  const lerp = (a, b, fraction) => a + (b - a) * fraction;
  assert.equal(final.result.tank,
    lerp(rows[0].fuel_remaining_kg, rows[1].fuel_remaining_kg, final.result.start_fraction) -
    lerp(rows[1].fuel_remaining_kg, rows[2].fuel_remaining_kg, final.result.end_fraction));
  assert.ok(Math.abs(final.result.distance - final.result.dt * 360 / 3600) < 1e-10);
  assert.ok(Math.abs(final.result.flow - final.result.dt * (rows[1].engine_fuel_flow_kg_s[0] + rows[1].engine_fuel_flow_kg_s[1])) < 1e-10);

  assert.equal((await post('start', { label: 'Past start', experiment })).status, 409);
  await step(44, 115, 6993);
  assert.equal((await post('start', { label: 'Interrupted flight', experiment })).status, 200);
  await step(44.5, 115, 6992.5);
  assert.equal((await step(45, 115.002, 6992)).run.phase, 'recording');
  fixture.stats.offline = true;
  const failed = await until(async () => { const { run } = await read(); return run.phase === 'invalid' && run; });
  assert.equal(failed.metrics, null);
  assert.ok(failed.terminalFlags.includes('disconnected'));
  const csv = (await download(failed.id, 'metrics.csv')).trimStart().trimEnd().split('\r\n').map(line => line.split(','));
  for (const key of ['fuel_used_kg', 'kg_nm', 'kg_nm_geo', 'valid_sim_seconds', 'distance_nm']) {
    assert.equal(csv[1][csv[0].indexOf(key)], '');
  }
  assert.ok(csv[1].includes('invalid'));
  await stopProcess();
  const rec = join(work, 'recordings');
  appendFileSync(join(rec, finished.id + '.jsonl'), '{"raw":');
  const corrupt = '99991231T000000000Z-00000000-0000-0000-0000-000000000001';
  writeFileSync(join(rec, corrupt + '.jsonl'), '{damaged}\n');
  // Keep the invalid run as evidence, but make the completed run the newest recoverable candidate.
  appendFileSync(join(rec, failed.id + '.jsonl'), '{damaged}\n');
  child = launch();
  const recovered = await until(async () => await read());
  assert.equal(recovered.run.id, finished.id);
  assert.equal(recovered.run.phase, 'completed');
  assert.ok(recovered.recoveryWarnings.some(w => w.includes(corrupt)));
  assert.ok(recovered.recoveryWarnings.some(w => w.includes(finished.id) && w.includes('尾行')));
  assert.equal(await download(finished.id, 'raw.csv'), raw);
  assert.equal(await download(finished.id, 'metrics.csv'), computed);
  assert.equal(fixture.stats.forbidden, 0);
});
