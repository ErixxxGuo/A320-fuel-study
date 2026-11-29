import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { XPlane } from './xplane.mjs';
import { csv, defaultRecordingFields, metricColumns, metricRow, metrics, normalizeExperiment, rawColumns, rawRow, recordingFields, recordingReadiness, sampleFlags } from './experiment.mjs';

function port(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`无效端口 ${name}`);
  return value;
}

const appPort = port('EPQ_PORT', 8787);
const simPort = port('XPLANE_PORT', 8086);
if (appPort === simPort) throw new Error('面板端口需与模拟器 API 端口不同');
const sim = new XPlane(simPort);
const journalDir = process.env.EPQ_RECORDINGS_DIR
  ? resolve(process.env.EPQ_RECORDINGS_DIR)
  : fileURLToPath(new URL('./recordings/', import.meta.url));
mkdirSync(journalDir, { recursive: true });
const journal = id => join(journalDir, `${id}.jsonl`);
const idPattern = /^(\d{8}T\d{9}Z-[a-f0-9-]{36})\.jsonl$/;
let active = null;
let lastRun = recoverLatest();
let latest = null;
let latestAt = 0;
const history = [];
let recordingError = null;
const recordingFieldKeys = new Set(recordingFields.map(field => field.key));

function normalizeFields(value) {
  if (value === undefined) return [...defaultRecordingFields];
  if (!Array.isArray(value)) throw new Error('记录项格式无效');
  const fields = [...new Set(value)];
  if (!fields.length) throw new Error('至少勾选一项记录内容');
  if (fields.some(field => typeof field !== 'string' || !recordingFieldKeys.has(field))) throw new Error('记录项包含未知字段');
  return fields;
}

function readJournal(id) {
  const lines = readFileSync(journal(id), 'utf8').split('\n');
  lines.pop(); // An interrupted write may leave an incomplete last line.
  return lines.map(line => JSON.parse(line));
}

function recoverLatest() {
  for (const name of readdirSync(journalDir).sort().reverse()) {
    const match = idPattern.exec(name);
    if (!match) continue;
    const [meta, ...entries] = readJournal(match[1]);
    if (!meta) continue;
    const end = entries.at(-1);
    return {
      ...meta, phase: end?.phase ?? 'interrupted', ended: end?.ended ?? end?.raw?.timestamp ?? meta.started,
      rows: entries.filter(entry => entry.raw).length,
      metrics: entries.findLast(entry => entry.metrics)?.metrics ?? null,
    };
  }
  return null;
}

function publicRun(run) {
  if (!run) return null;
  const { id, label, phase, started, ended, rows, metrics, selectedFields, experiment } = run;
  return { id, label, phase, started, ended, rows, metrics, selectedFields, experiment };
}

function start(label, selectedFields, experiment) {
  const started = new Date().toISOString();
  const id = `${started.replace(/[-:.]/g, '')}-${randomUUID()}`;
  const meta = { id, label, started, selectedFields, experiment };
  writeFileSync(journal(id), JSON.stringify(meta) + '\n', { flag: 'wx' });
  recordingError = null;
  active = { ...meta, phase: 'recording', startedAt: performance.now(), previous: null, lastObserved: null, rows: 0, metrics: null };
}

function end(phase = 'stopped') {
  if (!active) return;
  const ended = new Date().toISOString();
  lastRun = { ...publicRun(active), phase, ended };
  const { id } = active;
  active = null;
  try {
    appendFileSync(journal(id), JSON.stringify({ phase, ended }) + '\n');
  } catch (error) {
    lastRun.phase = 'interrupted';
    recordingError = `无法写入记录文件 (${error.code ?? '写入失败'})`;
  }
}

async function collect() {
  const captureStarted = performance.now();
  const sample = await sim.capture();
  const { raw, diagnostics, version, xplaneVersion, aircraft, transport, error, timestamp } = sample;
  latestAt = sample.monotonic;
  latest = {
    raw, diagnostics, version, xplaneVersion, aircraft, transport, error, timestamp,
    altitude_ft: sample.altitude_ft, groundspeed_kt: sample.groundspeed_kt, total_fuel_flow_kg_h: sample.total_fuel_flow_kg_h,
    flags: sampleFlags(sample), recording: recordingReadiness(sample),
  };
  history.push({ timestamp, altitude_ft: sample.altitude_ft, ias_kt: sample.raw.ias_kt,
    true_airspeed_kt: sample.trueAirspeedKt, mach: sample.raw.mach,
    groundspeed_kt: sample.groundspeed_kt, vertical_speed_fpm: sample.raw.vertical_speed_fpm,
    fuel_remaining_kg: sample.raw.fuel_remaining_kg, total_fuel_flow_kg_h: sample.total_fuel_flow_kg_h,
    outside_air_temp_c: sample.raw.outside_air_temp_c, wind_speed_kt: sample.raw.wind_speed_kt,
    wind_direction_deg: sample.raw.wind_direction_deg });
  if (history.length > 120) history.shift();
  if (active && captureStarted >= active.startedAt) {
    const calculations = metrics(active.previous, sample, active.metrics, active.lastObserved);
    const entry = {
      raw: rawRow(sample, active.label, calculations.flags, active.selectedFields, active.experiment),
      metrics: calculations,
    };
    try {
      appendFileSync(journal(active.id), JSON.stringify(entry) + '\n');
      active.previous = sample;
      if (sample.transport && sample.raw.sim_time !== null) active.lastObserved = sample;
      active.metrics = calculations;
      active.rows++;
    } catch (failure) {
      end('interrupted');
      recordingError = `无法写入记录文件 (${failure.code ?? '写入失败'})`;
    }
  }
  setTimeout(collect, Math.max(25, 1000 - (performance.now() - captureStarted)));
}

const assets = {
  '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'], '/app.js': ['app.js', 'text/javascript'],
  '/charts.js': ['charts.js', 'text/javascript'],
};
function send(res, code, data, type = 'application/json', headers = {}) {
  res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(type === 'application/json' ? JSON.stringify(data) : data);
}

const server = createServer(async (req, res) => {
  const hosts = [`127.0.0.1:${appPort}`, `localhost:${appPort}`];
  if (!hosts.includes(req.headers.host)) return send(res, 403, { error: '仅允许本机访问' });
  const url = req.url;
  try {
    if (req.method === 'GET' && Object.hasOwn(assets, url)) {
      const [file, type] = assets[url];
      return send(res, 200, readFileSync(new URL(`./web/${file}`, import.meta.url)), type, {
        'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
    }
    if (req.method === 'GET' && url === '/api/state') {
      return send(res, 200, { latest, history, run: publicRun(active ?? lastRun), recordingError, simPort });
    }
    const download = /^\/api\/recordings\/(\d{8}T\d{9}Z-[a-f0-9-]{36})\/(raw|metrics)\.csv$/.exec(url);
    if (req.method === 'GET' && download && download[1] !== active?.id) {
      const [, id, variant] = download;
      const entries = readJournal(id).filter(entry => entry.raw);
      const content = variant === 'raw' ? csv(rawColumns, entries.map(entry => entry.raw))
        : csv(metricColumns, entries.map(entry => metricRow(entry.raw.timestamp, entry.metrics, entry.raw)));
      return send(res, 200, content, 'text/csv', { 'Content-Disposition': `attachment; filename="EPQ-${id}-${variant}.csv"` });
    }
    if (req.method === 'POST' && ['/api/start', '/api/stop'].includes(url)) {
      if (req.headers.origin !== `http://${req.headers.host}` || !req.headers['content-type']?.startsWith('application/json')) {
        return send(res, 403, { error: '请选择面板中的记录操作' });
      }
      req.setEncoding('utf8');
      let text = '';
      for await (const chunk of req) {
        text += chunk;
        if (text.length > 4096) return send(res, 413, { error: '请求过长' });
      }
      if (url === '/api/start') {
        let label;
        let body;
        try { body = JSON.parse(text); } catch { return send(res, 400, { error: '请求格式无效' }); }
        label = body?.label;
        if (typeof label !== 'string' || !label.trim() || label.trim().length > 100) return send(res, 400, { error: '请输入 1–100 字的实验标签' });
        let selectedFields;
        try { selectedFields = normalizeFields(body?.fields); } catch (error) { return send(res, 400, { error: error.message }); }
        if (active) return send(res, 409, { error: '已有进行中的记录' });
        if (!latest?.transport || performance.now() - latestAt > 4000) return send(res, 409, { error: '先连接 X-Plane 并加载航班' });
        if (!latest.recording?.ready) {
          const reasons = latest.recording?.blockers ?? ['disconnected'];
          return send(res, 409, { error: `记录条件未就绪：${reasons.join('、')}` });
        }
        let experiment;
        try { experiment = normalizeExperiment(body?.experiment); } catch (error) { return send(res, 400, { error: error.message }); }
        start(label.trim(), selectedFields, experiment);
      } else {
        end();
      }
      return send(res, 200, { run: publicRun(active ?? lastRun), recordingError });
    }
    return send(res, 404, { error: '地址或记录不存在' });
  } catch (error) {
    if (error.code === 'ENOENT') return send(res, 404, { error: '文件不存在' });
    console.error(error);
    return send(res, 500, { error: '本地服务出错，请检查终端和记录目录' });
  }
});

server.listen(appPort, '127.0.0.1', () => {
  console.log(`A320 Climb Study: http://127.0.0.1:${appPort}`);
  console.log(`X-Plane Local Web API: 127.0.0.1:${simPort} (read-only)`);
  void collect();
});
process.on('SIGINT', () => { end('interrupted'); process.exit(0); });
process.on('SIGTERM', () => { end('interrupted'); process.exit(0); });
