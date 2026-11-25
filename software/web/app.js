const $ = id => document.getElementById(id);
const number = (value, digits = 0) => Number.isFinite(value)
  ? value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—';
const measure = (value, unit, digits = 0) => Number.isFinite(value) ? `${number(value, digits)} ${unit}` : '—';
const put = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
const info = (id, text) => { $(id).hidden = !text; if (text) put(id, text); };
const utc = value => value?.slice(11, 19) || '—';
const flags = {
  disconnected: '连接中断', missing_data: '关键字段缺失', paused: '暂停', time_rate: '倍率变化', replay: '回放',
  previous_invalid: '上一采样不可用', source_changed: '采样来源变化', state_changed: '采样间状态变化',
  aircraft_changed: '飞机或发动机数量变化', flight_reset: '飞行计时重置', sample_gap: '采样间隔过长',
  sim_clock: '模拟器计时停滞或跳变', fuel_increase: '燃油增加', first_sample: '第一条采样',
};
const phases = { recording: '记录中', stopped: '已停止', interrupted: '记录中断' };
let state = null;
let demo = false;
let pending = false;
let actionSequence = 0;
let requestError = null;
let online = true;
let chartData = [];

function demoTelemetry() {
  const now = Date.now();
  const n = Math.floor(now / 1000);
  const history = Array.from({ length: 120 }, (_, index) => {
    const at = n - 119 + index;
    const climb = Math.max(0, Math.sin(at / 24));
    return [new Date(at * 1000).toISOString(), 30000 + 2000 * climb, 2310 + 260 * climb + 28 * Math.sin(at / 7)];
  });
  const [timestamp, altitude_ft, total_fuel_flow_kg_h] = history.at(-1);
  return { history, latest: { timestamp, altitude_ft, total_fuel_flow_kg_h, groundspeed_kt: 451,
    raw: { ias_kt: 273, vertical_speed_fpm: Math.max(0, Math.cos(n / 24) * 300), fuel_remaining_kg: 7812,
      latitude: 35.62, longitude: 117.26, total_weight_kg: 63480, sim_time: n % 86400 } } };
}

function render() {
  const run = state?.run;
  const recording = run?.phase === 'recording';
  if (recording) demo = false;
  const data = demo ? demoTelemetry() : online ? state : null;
  const sample = data?.latest;
  const r = sample?.raw;
  const transport = sample?.transport;
  const connection = demo ? '演示数据' : transport ? `已连接 · ${transport}` : online ? '等待 X-Plane' : '面板服务断开';
  put('connection', connection);
  $('connection').dataset.tone = demo ? 'demo' : transport ? 'live' : 'idle';
  $('mode').setAttribute('aria-pressed', String(demo));
  $('mode').disabled = recording || pending;
  put('mode', demo ? '返回实时' : '预览演示');
  const liveFlags = sample?.flags?.filter(flag => flag !== 'disconnected').map(flag => flags[flag]);
  const message = demo ? '演示数据由浏览器生成，记录与导出已禁用。' : !online ? '面板服务暂不可用，正在重试。'
    : transport ? liveFlags?.join(' · ') : `等待 127.0.0.1:${state?.simPort ?? 8086}。请在模拟器中加载航班。${sample?.error ? ` (${sample.error})` : ''}`;
  info('notice', message);
  put('source', demo ? '演示数据' : transport ? ['X-Plane', sample.xplaneVersion, sample.version].filter(Boolean).join(' · ') : 'X-Plane Local Web API');
  put('trend-source', `${demo ? '演示数据' : 'X-Plane'} · 最近 120 个采样点 · UTC`);
  put('altitude', number(sample?.altitude_ft));
  put('ias', number(r?.ias_kt, 1));
  put('gs', number(sample?.groundspeed_kt, 1));
  put('vs', number(r?.vertical_speed_fpm));
  put('fuel', number(r?.fuel_remaining_kg, 1));
  put('flow', number(sample?.total_fuel_flow_kg_h));
  put('position', Number.isFinite(r?.latitude) && Number.isFinite(r?.longitude) ? `${r.latitude.toFixed(4)}°, ${r.longitude.toFixed(4)}°` : '—');
  put('weight', measure(r?.total_weight_kg, 'kg', 1));
  put('sim-time', measure(r?.sim_time, 's', 1));
  put('timestamp', demo || transport ? utc(sample?.timestamp) : '—');
  chartData = data?.history ?? [];
  drawCharts();
  renderRecorder(demo ? null : run, transport);
  $('diagnostics').hidden = demo;
  if (!demo) renderDiagnostics(sample);
}

function renderRecorder(run, transport) {
  const recording = run?.phase === 'recording';
  const m = run?.metrics;
  $('start').disabled = demo || pending || recording || !transport;
  $('stop').disabled = demo || pending || !online || !recording;
  $('label').disabled = demo || recording || pending;
  $('run-status').dataset.recording = String(Boolean(recording));
  put('run-status', demo ? '演示模式' : run ? `${phases[run.phase]} · ${run.label} · ${run.rows} 点` : '尚未记录');
  put('duration', run ? measure(Math.max(0, ((run.ended ? Date.parse(run.ended) : Date.now()) - Date.parse(run.started)) / 1000), 's') : '—');
  put('valid-time', measure(m?.dt, 's', 1));
  put('distance', measure(m?.distance, 'NM', 3));
  put('used', measure(m?.tank, 'kg', 2));
  put('integrated', measure(m?.flow, 'kg', 2));
  put('efficiency', measure(m?.kg_nm, 'kg/NM', 3));
  info('comparison', Number.isFinite(m?.fuel_difference_kg)
    ? `油箱差值 − 流量积分 ${measure(m.fuel_difference_kg, 'kg', 2)} · 平均发动机流量 ${measure(m.mean_flow_kg_h, 'kg/h', 1)}` : '');
  const quality = [];
  if (!demo) {
    if (m?.invalid_run) quality.push('飞行计时重置或机型变化，本次 kg/NM 停止计算');
    if (m?.excluded) quality.push(`已排除 ${m.excluded} 个区间，累计值仅覆盖有效区间`);
    const currentFlags = m?.flags?.filter(flag => flag !== 'first_sample') ?? [];
    if (currentFlags.length) quality.push(currentFlags.map(flag => flags[flag]).join('、'));
    if (requestError || state?.recordingError) quality.push(requestError || state.recordingError);
  }
  info('quality', quality.join(' · '));
  $('exports').hidden = !run || recording || !run.rows;
  if (run && !recording) {
    $('raw-export').href = `/api/recordings/${run.id}/raw.csv`;
    $('metrics-export').href = `/api/recordings/${run.id}/metrics.csv`;
  }
}

let diagnosticsSignature;
function renderDiagnostics(sample) {
  put('aircraft', `当前机型 ${sample?.aircraft || '—'}`);
  const diagnostics = sample?.diagnostics ?? [];
  const signature = JSON.stringify(diagnostics);
  if (signature === diagnosticsSignature) return;
  diagnosticsSignature = signature;
  const rows = diagnostics.map(ref => {
    const row = document.createElement('tr');
    const value = Array.isArray(ref.value) ? JSON.stringify(ref.value) : ref.value ?? '—';
    for (const text of [ref.label, ref.name, `${ref.type ?? ref.expected} / ${ref.id ?? '—'}`, ref.unit, value, ref.status]) {
      const cell = document.createElement('td');
      cell.textContent = text;
      row.append(cell);
    }
    return row;
  });
  $('ref-rows').replaceChildren(...rows);
}

function drawChart(canvas, valueIndex, color) {
  const { width, height } = canvas.getBoundingClientRect();
  if (width < 80 || !height) return;
  const dpi = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpi);
  canvas.height = Math.round(height * dpi);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpi, dpi);
  ctx.font = '11px "Cascadia Mono", Consolas, monospace';
  ctx.fillStyle = '#a3b6c9';
  const left = 55, right = width - 15, top = 11, bottom = height - 24;
  const points = chartData.map(row => [Date.parse(row[0]), row[valueIndex]]);
  const values = points.map(([, value]) => value).filter(Number.isFinite);
  if (!values.length) {
    ctx.textAlign = 'center';
    ctx.fillText('等待有效采样', width / 2, height / 2);
    return;
  }
  const low = Math.min(...values), high = Math.max(...values);
  const tickSize = Math.max(1, (high - low) / 3);
  const magnitude = 10 ** Math.floor(Math.log10(tickSize));
  const step = ([1, 2, 5, 10].find(factor => factor * magnitude >= tickSize)) * magnitude;
  const base = Math.floor(low / step) * step;
  const min = valueIndex === 2 && base === 0 ? 0 : base - (high === low ? step : 0);
  const max = Math.max(min + 2 * step, Math.ceil(high / step) * step);
  const times = points.map(([time]) => time);
  const lastTime = Math.max(...times);
  const firstTime = Math.min(...times, lastTime - 15000);
  const x = t => left + (t - firstTime) / (lastTime - firstTime) * (right - left);
  const y = value => bottom - (value - min) / (max - min) * (bottom - top);
  ctx.strokeStyle = '#2a3c50';
  ctx.textAlign = 'right';
  for (let value = min; value <= max; value += step) {
    const position = y(value);
    ctx.beginPath();
    ctx.moveTo(left, position);
    ctx.lineTo(right, position);
    ctx.stroke();
    ctx.fillText(number(value), left - 6, position + 4);
  }
  ctx.fillText(utc(new Date(lastTime).toISOString()), right, height - 6);
  ctx.textAlign = 'left';
  ctx.fillText(utc(new Date(firstTime).toISOString()), left, height - 6);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  let previous = null;
  for (const [time, value] of points) {
    if (!Number.isFinite(value)) { previous = null; continue; }
    if (previous === null || time <= previous || time - previous > 3000) ctx.moveTo(x(time), y(value));
    else ctx.lineTo(x(time), y(value));
    previous = time;
  }
  ctx.stroke();
  const [time, value] = points.findLast(point => Number.isFinite(point[1]));
  ctx.beginPath();
  ctx.arc(x(time), y(value), 3, 0, 2 * Math.PI);
  ctx.fill();
}

function drawCharts() {
  drawChart($('altitude-chart'), 1, '#80d2ff');
  drawChart($('flow-chart'), 2, '#7ce6c3');
}

async function poll() {
  if (!pending) {
    const sequence = actionSequence;
    try {
      const res = await fetch('/api/state', { signal: AbortSignal.timeout(3500) });
      if (!res.ok) throw new Error('面板服务不可用');
      const next = await res.json();
      if (sequence === actionSequence) state = next;
      online = true;
    } catch {
      online = false;
    }
  }
  render();
  setTimeout(poll, 1000);
}

async function action(path, payload) {
  if (demo || pending) return;
  pending = true;
  actionSequence++;
  requestError = null;
  render();
  try {
    const res = await fetch(`/api/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error);
    state = { ...state, ...result };
  } catch (error) {
    requestError = error.name === 'TimeoutError' ? '操作超时，请检查记录状态' : error.message;
  } finally {
    pending = false;
    render();
  }
}

$('record-form').addEventListener('submit', event => {
  event.preventDefault();
  void action('start', { label: $('label').value });
});
$('stop').addEventListener('click', () => void action('stop', {}));
$('mode').addEventListener('click', () => { demo = !demo; render(); });
window.addEventListener('resize', drawCharts);
void poll();
