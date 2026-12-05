import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { XPlane } from './xplane.mjs';
import { csv, defaultRecordingFields, gatePosition, metricColumns, metricRow, normalizeExperiment, rawRow, recordingFields, recordingReadiness, routeGates, sampleFlags, selectedRawColumns } from './experiment.mjs';
import { observe } from './segment.mjs';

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
const recoveryWarnings = [];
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
  const text = readFileSync(journal(id), 'utf8');
  const lastLine = text.lastIndexOf('\n');
  const rows = lastLine < 0 ? [] : text.slice(0, lastLine).split('\n').map(line => JSON.parse(line));
  const [meta, ...entries] = rows;
  if (!meta || meta.id !== id || typeof meta.label !== 'string' || !Number.isFinite(Date.parse(meta.started))) {
    throw new Error('日志头损坏或未写完');
  }
  const final = entries.at(-1);
  const hasFooter = typeof final?.phase === 'string';
  const points = hasFooter ? entries.slice(0, -1) : entries;
  if (points.some(entry => !entry?.raw || typeof entry.raw !== 'object' || typeof entry.raw.timestamp !== 'string') ||
      (hasFooter && (!['stopped', 'interrupted', 'completed', 'invalid', 'cancelled'].includes(final.phase) ||
      !Number.isFinite(Date.parse(final.ended))))) throw new Error('日志内容格式无效');
  if (final?.phase === 'completed' && (meta.record_version !== 2 || points.length < 2 || final.result?.invalid_run !== false ||
      !['dt', 'tank', 'flow', 'distance', 'geo_distance', 'start_sim_time', 'end_sim_time', 'start_fuel_kg', 'end_fuel_kg']
        .every(key => Number.isFinite(final.result?.[key])))) throw new Error('完成记录缺少有效航段指标');
  return { meta, points, final: hasFooter ? final : null, hasTail: lastLine !== text.length - 1 };
}

function recoverLatest() {
  for (const name of readdirSync(journalDir).sort().reverse()) {
    const match = idPattern.exec(name);
    if (!match) continue;
    try {
      const { meta, points, final, hasTail } = readJournal(match[1]);
      if (hasTail) recoveryWarnings.push(`${name}：已忽略未写完的尾行`);
      return {
        ...meta, phase: final?.phase ?? 'interrupted', ended: final?.ended ?? points.at(-1)?.raw.timestamp ?? meta.started,
        rows: points.length, metrics: final?.phase === 'completed' ? final.result : null,
        terminalFlags: final?.result?.flags ?? [],
      };
    } catch (error) {
      const warning = `${name}：已跳过无法恢复的日志（${error.message}）`;
      recoveryWarnings.push(warning);
      console.warn(warning);
    }
  }
  return null;
}

function publicRun(run) {
  if (!run) return null;
  const { id, label, phase, started, ended, rows, metrics, selectedFields, experiment, record_version, terminalFlags } = run;
  return { id, label, phase, started, ended, rows, metrics, selectedFields, experiment, record_version, terminalFlags };
}

function start(label, selectedFields, experiment) {
  const started = new Date().toISOString();
  const id = `${started.replace(/[-:.]/g, '')}-${randomUUID()}`;
  const meta = { id, label, started, selectedFields, experiment, record_version: 2 };
  writeFileSync(journal(id), JSON.stringify(meta) + '\n', { flag: 'wx' });
  recordingError = null;
  active = { ...meta, phase: 'armed', gates: routeGates(experiment), previous: null, rows: 0, metrics: null };
}

function commitObservation(entries, phase = null, result = null) {
  const run = active;
  const ended = phase ? new Date().toISOString() : null;
  const records = entries.map(([sample, role]) => ({
    raw: rawRow(sample, run.label, [...new Set([
      ...sampleFlags(sample), ...(role === 'rejected' ? (result?.flags ?? []) : []),
    ])], run.experiment, role),
  }));
  if (phase) records.push({ phase, ended, result });
  try {
    appendFileSync(journal(run.id), records.map(record => JSON.stringify(record) + '\n').join(''));
    run.rows += entries.length;
    if (phase) {
      lastRun = { ...publicRun(run), phase, ended, metrics: phase === 'completed' ? result : null, terminalFlags: result?.flags ?? [] };
      active = null;
    }
  } catch (error) {
    lastRun = { ...publicRun(run), phase: 'interrupted', ended: new Date().toISOString() };
    active = null;
    recordingError = `无法写入记录文件 (${error.code ?? '写入失败'})`;
    console.error(error);
  }
}

function end(phase = 'cancelled') {
  if (active) commitObservation([], phase);
}

async function collect() {
  const captureStarted = performance.now();
  const run = active;
  const sample = await sim.capture({ coherent: true });
  const { raw, diagnostics, version, xplaneVersion, aircraft, transport, error, timestamp } = sample;
  latestAt = sample.monotonic;
  latest = {
    raw, diagnostics, version, xplaneVersion, aircraft, transport, error, timestamp,
    altitude_ft: sample.altitude_ft, groundspeed_kt: sample.groundspeed_kt, total_fuel_flow_kg_h: sample.total_fuel_flow_kg_h,
    flags: sampleFlags(sample), recording: recordingReadiness(sample), coherence: sample.coherence,
  };
  history.push({ timestamp, altitude_ft: sample.altitude_ft, ias_kt: sample.raw.ias_kt,
    true_airspeed_kt: sample.trueAirspeedKt, mach: sample.raw.mach,
    groundspeed_kt: sample.groundspeed_kt, vertical_speed_fpm: sample.raw.vertical_speed_fpm,
    fuel_remaining_kg: sample.raw.fuel_remaining_kg, total_fuel_flow_kg_h: sample.total_fuel_flow_kg_h,
    outside_air_temp_c: sample.raw.outside_air_temp_c, wind_speed_kt: sample.raw.wind_speed_kt,
    wind_direction_deg: sample.raw.wind_direction_deg });
  if (history.length > 120) history.shift();
  if (run && active === run) {
    const observation = observe(run, sample);
    if (observation) commitObservation(observation.entries, observation.terminal, observation.result);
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
      return send(res, 200, { latest, history, run: publicRun(active ?? lastRun), recordingError, recoveryWarnings, simPort });
    }
    const download = /^\/api\/recordings\/(\d{8}T\d{9}Z-[a-f0-9-]{36})\/(raw\.csv|metrics\.csv|full\.jsonl)$/.exec(url);
    if (req.method === 'GET' && download && download[1] !== active?.id) {
      const [, id, variant] = download;
      const headers = { 'Content-Disposition': `attachment; filename="EPQ-${id}-${variant}"` };
      if (variant === 'full.jsonl') return send(res, 200, readFileSync(journal(id)), 'application/x-ndjson', headers);
      const { meta, points, final } = readJournal(id);
      const phase = final?.phase ?? 'interrupted';
      const content = variant === 'raw.csv' ? csv(selectedRawColumns(meta.selectedFields), points.map(entry => entry.raw))
        : csv(metricColumns, [Object.assign(metricRow(points.at(-1)?.raw.timestamp ?? meta.started,
          phase === 'completed' ? final.result : { invalid_run: true, flags: final?.result?.flags },
          { ...meta.experiment, recording_label: meta.label }), { run_phase: phase, record_version: meta.record_version ?? 1 })]);
      return send(res, 200, content, 'text/csv', headers);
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
        if (gatePosition(routeGates(experiment).start, latest.raw).along >= 0) {
          return send(res, 409, { error: '待命时须在起点门上游' });
        }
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
