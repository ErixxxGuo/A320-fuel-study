import { buildSeries, chartTimeWindow, niceScale, seriesSegments, timeTicks } from './charts.js';

const $ = id => document.getElementById(id);
const fieldInputs = [...document.querySelectorAll('input[name="record-field"]')];
const selectedFields = () => fieldInputs.filter(input => input.checked).map(input => input.value);
const chartFont = '11px "Bahnschrift", "Cascadia Mono", Consolas, monospace';
const chartTitleFont = '600 12px "Aptos", "Segoe UI Variable Text", "Microsoft YaHei UI", sans-serif';
const chartEmptyFont = '13px "Aptos", "Segoe UI Variable Text", "Microsoft YaHei UI", sans-serif';
const trendMeta = {
  ias_kt: { label: '指示空速', unit: 'kt', color: '#205843', digits: 1 },
  true_airspeed_kt: { label: '真空速', unit: 'kt', color: '#6a63a6', digits: 1 },
  mach: { label: '马赫数', unit: 'Mach', color: '#456a8e', digits: 3 },
  altitude_ft: { label: '海拔高度', unit: 'ft', color: '#345d9b', digits: 0 },
  total_fuel_flow_kg_h: { label: '瞬时耗油量', unit: 'kg/h', color: '#985323', digits: 0 },
  groundspeed_kt: { label: '地速', unit: 'kt', color: '#366f8c', digits: 1 },
  vertical_speed_fpm: { label: '垂直速度', unit: 'ft/min', color: '#5574a5', digits: 0 },
  fuel_remaining_kg: { label: '剩余燃油', unit: 'kg', color: '#9b6b1e', digits: 0 },
};
const trendState = { selected: ['ias_kt', 'altitude_ft', 'total_fuel_flow_kg_h'], mode: 'combined' };
const selectedTrends = () => trendState.selected;
const number = (value, digits = 0) => Number.isFinite(value)
  ? value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—';
const measure = (value, unit, digits = 0) => Number.isFinite(value) ? `${number(value, digits)} ${unit}` : '—';
const put = (id, text) => {
  const element = $(id);
  if (element && element.textContent !== text) element.textContent = text;
};
const info = (id, text) => {
  const element = $(id);
  if (!element) return;
  element.hidden = !text;
  if (text) put(id, text);
};
const utc = value => value?.slice(11, 19) || '—';
const flagLabels = {
  disconnected: '连接中断', missing_data: '关键字段缺失', paused: '模拟器已暂停', time_rate: '模拟倍率不是 1×',
  replay: '正在回放', previous_invalid: '上一采样不可用', source_changed: '采样来源变化',
  state_changed: '两次采样间状态变化', aircraft_changed: '飞机或发动机数量变化', flight_reset: '飞行计时重置',
  sample_gap: '采样间隔过长', sim_clock: '模拟器计时停滞或跳变', fuel_increase: '燃油读数增加',
  first_sample: '第一条采样', wrong_aircraft: '未识别到 ToLiss A320neo', engine_configuration: '需要两台发动机均有正流量',
  unsynced: '遥测采集时间窗超限', position_jump: '位置跳变', gate_order: '越线顺序或航段距离无效',
  missed_start_gate: '错过起点门或缺少越线前采样', missed_end_gate: '偏离终点门',
};
const phases = { armed: '等待起点', recording: '记录中', completed: '航段完成', invalid: '航段无效', cancelled: '已取消', stopped: '旧版记录', interrupted: '记录中断' };
const experimentInputIds = [
  'target-ias', 'target-mach', 'target-altitude', 'engine-model',
  'cost-index', 'route', 'run-number', 'start-reference', 'end-reference',
  'start-lat', 'start-lon', 'start-course', 'end-lat', 'end-lon', 'end-course', 'setup-confirmed',
];
let state = null;
let demo = false;
let pending = false;
let actionSequence = 0;
let requestError = null;
let online = true;
let chartData = [];
let chartSequence = 0;
let chartSignature = '';
let chartViews = [];

function demoTelemetry() {
  const now = Math.floor(Date.now() / 1000);
  const history = Array.from({ length: 120 }, (_, index) => {
    const at = now - 119 + index;
    const climb = Math.max(0, Math.sin(at / 24));
    return {
      timestamp: new Date(at * 1000).toISOString(),
      altitude_ft: 30000 + 2000 * climb,
      ias_kt: 273 + 8 * climb,
      true_airspeed_kt: 398 + 11 * climb,
      mach: 0.72 + 0.025 * climb,
      groundspeed_kt: 451 + 4 * climb,
      vertical_speed_fpm: 280 * Math.cos(at / 24),
      fuel_remaining_kg: 7480 - index * 2.1,
      total_fuel_flow_kg_h: 2310 + 260 * climb + 28 * Math.sin(at / 7),
    };
  });
  const latest = history.at(-1);
  return {
    history,
    latest: {
      ...latest,
      flags: [],
      raw: {
        ias_kt: latest.ias_kt,
        true_airspeed_kt: latest.true_airspeed_kt,
        mach: latest.mach,
        vertical_speed_fpm: latest.vertical_speed_fpm,
        fuel_remaining_kg: latest.fuel_remaining_kg,
        latitude: 35.62,
        longitude: 117.26,
        total_weight_kg: 63480,
        sim_time: now % 86400,
      },
    },
  };
}

function experimentValues() {
  const value = id => $(id)?.value ?? '';
  return {
    target_ias_kt: Number(value('target-ias')),
    target_mach: Number(value('target-mach')),
    target_altitude_ft: Number(value('target-altitude')),
    engine_model: value('engine-model'),
    cost_index: Number(value('cost-index')),
    route: value('route'),
    run_number: Number(value('run-number')),
    start_reference: value('start-reference'),
    end_reference: value('end-reference'),
    start_lat: $('start-lat').valueAsNumber, start_lon: $('start-lon').valueAsNumber, start_course: $('start-course').valueAsNumber,
    end_lat: $('end-lat').valueAsNumber, end_lon: $('end-lon').valueAsNumber, end_course: $('end-course').valueAsNumber,
    setup_confirmed: $('setup-confirmed').checked,
  };
}

function experimentIsValid() {
  return experimentInputIds.every(id => $(id)?.checkValidity());
}

function renderExperimentSummary() {
  const experiment = experimentValues();
  const flightLevel = Math.round(experiment.target_altitude_ft / 100);
  put('experiment-summary',
    `${number(experiment.target_ias_kt, 0)} KIAS · M${experiment.target_mach.toFixed(2)} · FL${flightLevel} · 第 ${experiment.run_number} 次${experiment.engine_model ? '' : ' · 发动机未选'}`);
}

function render() {
  const run = state?.run;
  const recording = ['armed', 'recording'].includes(run?.phase);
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

  const liveFlags = sample?.flags?.filter(flag => flag !== 'disconnected').map(flag => flagLabels[flag] ?? flag);
  let message = '';
  if (demo) message = '演示数据由浏览器生成，不会写入记录，也不能导出正式实验数据。';
  else if (!online) message = '本地面板服务暂不可用，正在重试。';
  else if (!transport) message = `等待 127.0.0.1:${state?.simPort ?? 8086}。请启动 X-Plane 并加载航班。${sample?.error ? `（${sample.error}）` : ''}`;
  else if (liveFlags?.length) message = `采样告警：${liveFlags.join(' · ')}`;
  info('notice', message);

  put('source', demo ? '演示数据' : transport ? ['X-Plane', sample.xplaneVersion, sample.version].filter(Boolean).join(' · ') : 'X-Plane Local Web API');
  const latestRow = data?.history?.at(-1);
  const latestAt = Date.parse(latestRow?.timestamp ?? sample?.timestamp);
  const age = Number.isFinite(latestAt) ? Math.max(0, (Date.now() - latestAt) / 1000) : null;
  const hasHistoryValues = data?.history?.some(row => ['ias_kt', 'altitude_ft', 'total_fuel_flow_kg_h', 'groundspeed_kt', 'vertical_speed_fpm', 'fuel_remaining_kg']
    .some(key => Number.isFinite(row?.[key])));
  const ageText = !demo && !transport ? hasHistoryValues ? '连接中断 · 保留最近读数' : '尚无 X-Plane 读数'
    : age === null ? '尚未采样' : age < 2 ? '正在更新' : `最后采样 ${Math.round(age)} 秒前`;
  const inspectHint = window.matchMedia('(hover: hover)').matches ? '悬停查看数值' : '点按曲线查看数值';
  put('trend-source', `${demo ? '演示 · ' : ''}最近 ${data?.history?.length ?? 0} 点 · ${ageText}${hasHistoryValues ? ` · ${inspectHint}` : ''}`);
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
  renderExperimentSummary();
  renderCharts();
  renderRecorder(demo ? null : run, transport, demo ? null : sample);
  $('diagnostics').hidden = demo;
  if (!demo) renderDiagnostics(sample);
}

function renderRecorder(run, transport, sample) {
  const busy = ['armed', 'recording'].includes(run?.phase);
  const m = run?.metrics;
  const chosen = selectedFields();
  const readiness = sample?.recording;
  const blockers = (readiness?.blockers ?? []).map(flag => flagLabels[flag] ?? flag);
  const ready = Boolean(transport && readiness?.ready);
  experimentInputIds.forEach(id => { $(id).disabled = busy || pending || demo; });
  const experimentReady = experimentIsValid();
  $('start').disabled = demo || pending || busy || !ready || !chosen.length || !experimentReady;
  $('stop').disabled = demo || pending || !online || !busy;
  $('label').disabled = demo || busy || pending;
  fieldInputs.forEach(input => { input.disabled = demo || busy || pending; });
  $('select-all').disabled = demo || busy || pending;
  $('select-none').disabled = demo || busy || pending;
  $('run-status').dataset.recording = String(busy);
  const recordedCount = run?.selectedFields?.length ?? 0;
  put('run-status', demo ? '演示模式' : run
    ? `${phases[run.phase] ?? run.phase} · ${run.label} · ${run.rows} 点${recordedCount ? ` · ${recordedCount} 项` : ''}`
    : '尚未记录');
  put('selected-count', `已选 ${chosen.length} 项`);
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
    const currentFlags = run?.terminalFlags ?? [];
    if (state?.recoveryWarnings?.length) quality.push(...state.recoveryWarnings);
    if (currentFlags.length) quality.push(currentFlags.map(flag => flagLabels[flag] ?? flag).join('、'));
    if (requestError || state?.recordingError) quality.push(requestError || state.recordingError);
  }
  info('quality', quality.join(' · '));

  let readinessText;
  if (demo) readinessText = '演示模式仅用于预览，不能开始正式记录。';
  else if (run?.phase === 'armed') readinessText = '已待命，等待从上游穿过起点门。';
  else if (busy) readinessText = '正在记录共同航段。穿过终点门后自动完成。';
  else if (!transport) readinessText = '连接 X-Plane 并加载航班后才能开始记录。';
  else if (!chosen.length) readinessText = '至少选择一列原始 CSV 数据。';
  else if (!experimentReady) readinessText = '请展开实验条件，填写起止门并确认配置。';
  else if (!ready) readinessText = `暂不可开始：${blockers.join('、') || '数据尚未就绪'}。`;
  else readinessText = '记录条件就绪。请在飞越起点门之前待命。';
  put('record-readiness', readinessText);
  $('record-readiness').dataset.tone = ready && !busy ? 'ready' : busy ? 'recording' : 'idle';
  $('start').title = ready ? '' : readinessText;

  $('exports').hidden = !run || busy || !run.rows;
  if (run && !busy) {
    $('raw-export').href = `/api/recordings/${run.id}/raw.csv`;
    $('full-export').href = `/api/recordings/${run.id}/full.jsonl`;
    $('metrics-export').href = `/api/recordings/${run.id}/metrics.csv`;
  }
}

let diagnosticsSignature;
function renderDiagnostics(sample) {
  put('aircraft', `当前机型：${sample?.aircraft || '—'}`);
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

function axisNumber(value, step) {
  const digits = Math.abs(step) >= 1 ? 0 : Math.min(2, Math.ceil(-Math.log10(Math.abs(step))));
  return number(value, digits);
}

function drawEmptyChart(canvas, text) {
  const { width, height } = canvas.getBoundingClientRect();
  if (width < 80 || !height) return;
  const dpi = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpi);
  canvas.height = Math.round(height * dpi);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpi, 0, 0, dpi, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#54635a';
  ctx.font = chartEmptyFont;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, width / 2, height / 2);
}

function drawChart(canvas, trendKeys) {
  const { width, height } = canvas.getBoundingClientRect();
  if (width < 80 || !height) return;
  const dpi = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpi);
  canvas.height = Math.round(height * dpi);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpi, 0, 0, dpi, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const viewport = chartTimeWindow(chartData);
  const series = trendKeys.map(key => ({ key, ...trendMeta[key], points: buildSeries(chartData, key) }));
  if (!viewport || !series.some(item => item.points.length)) {
    drawEmptyChart(canvas, '暂无有效读数');
    return null;
  }

  const left = width < 430 ? 58 : 68;
  const right = width - 14;
  const top = 10;
  const bottom = height - 34;
  const gap = series.length > 1 ? 16 : 6;
  const bandHeight = (bottom - top - gap * (series.length - 1)) / series.length;
  const x = time => left + (time - viewport.first) / viewport.span * (right - left);

  ctx.font = chartFont;
  ctx.textBaseline = 'middle';
  for (const [index, item] of series.entries()) {
    const bandTop = top + index * (bandHeight + gap);
    const bandBottom = bandTop + bandHeight;
    const labelSpace = series.length > 1 ? 23 : 6;
    const plotTop = bandTop + labelSpace;
    const scale = niceScale(item.points.map(point => point.value), 3);

    if (series.length > 1) {
      ctx.fillStyle = item.color;
      ctx.font = chartTitleFont;
      ctx.textAlign = 'left';
      ctx.fillText(`${item.label} · ${item.unit}`, left, bandTop + 8);
      ctx.font = chartFont;
    }
    if (!scale) continue;

    const y = value => bandBottom - (value - scale.min) / (scale.max - scale.min) * (bandBottom - plotTop);
    ctx.strokeStyle = '#dce1d7';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    for (const value of scale.ticks) {
      const yPosition = y(value);
      ctx.beginPath();
      ctx.moveTo(left, yPosition);
      ctx.lineTo(right, yPosition);
      ctx.stroke();
      ctx.fillStyle = '#54635a';
      ctx.textAlign = 'right';
      ctx.fillText(axisNumber(value, scale.step), left - 9, yPosition);
    }
    ctx.setLineDash([]);

    ctx.save();
    ctx.beginPath();
    ctx.rect(left, plotTop, right - left, bandBottom - plotTop);
    ctx.clip();
    ctx.strokeStyle = item.color;
    ctx.lineWidth = 2.4;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const segments = seriesSegments(item.points);
    for (const segment of segments) {
      if (segment.length > 1) {
        ctx.beginPath();
        segment.forEach((point, pointIndex) => {
          const pointX = x(point.time);
          const pointY = y(point.value);
          if (pointIndex === 0) ctx.moveTo(pointX, pointY);
          else ctx.lineTo(pointX, pointY);
        });
        ctx.stroke();
      }
      if (segment.length === 1) {
        ctx.beginPath();
        ctx.arc(x(segment[0].time), y(segment[0].value), 2.4, 0, Math.PI * 2);
        ctx.fillStyle = item.color;
        ctx.fill();
      }
    }
    ctx.restore();
    const last = item.points.at(-1);
    if (last) {
      ctx.beginPath();
      ctx.arc(x(last.time), y(last.value), 3.6, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = item.color;
      ctx.stroke();
    }
  }

  ctx.fillStyle = '#54635a';
  ctx.font = chartFont;
  const ticks = timeTicks(viewport.first, viewport.last, width < 430 ? 3 : 4);
  for (const [index, time] of ticks.entries()) {
    const label = utc(new Date(time).toISOString());
    if (index === 0) {
      ctx.textAlign = 'left';
      ctx.fillText(label, left, height - 9);
    } else if (index === ticks.length - 1) {
      ctx.textAlign = 'right';
      ctx.fillText(label, right, height - 9);
    } else {
      ctx.textAlign = 'center';
      ctx.fillText(label, x(time), height - 9);
    }
  }
  return { left, right, top, bottom, viewport, series };
}

function closestPoint(points, time) {
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (points[middle].time < time) low = middle + 1;
    else high = middle;
  }
  const candidate = points[low];
  const previous = points[Math.max(0, low - 1)];
  return !candidate || (previous && Math.abs(previous.time - time) < Math.abs(candidate.time - time)) ? previous : candidate;
}

function attachChartInteraction(figure, canvas) {
  const guide = document.createElement('span');
  guide.className = 'chart-guide';
  guide.hidden = true;
  guide.setAttribute('aria-hidden', 'true');
  const tooltip = document.createElement('div');
  tooltip.className = 'chart-tooltip';
  tooltip.hidden = true;
  tooltip.setAttribute('aria-hidden', 'true');
  figure.append(guide, tooltip);

  const hide = () => {
    canvas._lastPointer = null;
    guide.hidden = true;
    tooltip.hidden = true;
    figure.classList.remove('is-inspecting');
  };
  const inspect = event => {
    const chart = canvas._chartModel;
    if (!chart) {
      hide();
      return;
    }
    const bounds = canvas.getBoundingClientRect();
    const localX = event.clientX - bounds.left;
    if (localX < chart.left || localX > chart.right) {
      hide();
      return;
    }
    const time = chart.viewport.first + (localX - chart.left) / (chart.right - chart.left) * chart.viewport.span;
    const nearestTime = chart.series
      .flatMap(item => item.points)
      .reduce((nearest, point) => Math.abs(point.time - time) < Math.abs(nearest.time - time) ? point : nearest).time;
    const values = chart.series.map(item => {
      const point = closestPoint(item.points, nearestTime);
      return point && Math.abs(point.time - nearestTime) <= 2500 ? { item, point } : null;
    }).filter(Boolean);
    if (!values.length) {
      hide();
      return;
    }

    const heading = document.createElement('strong');
    heading.textContent = utc(new Date(nearestTime).toISOString());
    const rows = values.map(({ item, point }) => {
      const row = document.createElement('span');
      row.className = 'chart-tooltip-row';
      const swatch = document.createElement('i');
      swatch.style.background = item.color;
      const label = document.createElement('span');
      label.textContent = item.label;
      const value = document.createElement('b');
      value.textContent = measure(point.value, item.unit, item.digits);
      row.append(swatch, label, value);
      return row;
    });
    tooltip.replaceChildren(heading, ...rows);

    const guideX = canvas.offsetLeft + chart.left + (nearestTime - chart.viewport.first) / chart.viewport.span * (chart.right - chart.left);
    guide.style.left = `${guideX}px`;
    guide.style.top = `${canvas.offsetTop + chart.top}px`;
    guide.style.height = `${chart.bottom - chart.top}px`;
    guide.hidden = false;

    tooltip.hidden = false;
    const tooltipWidth = tooltip.offsetWidth;
    const maxLeft = figure.clientWidth - tooltipWidth - 4;
    const preferredLeft = guideX + 10 <= maxLeft ? guideX + 10 : guideX - tooltipWidth - 10;
    tooltip.style.left = `${Math.max(4, Math.min(preferredLeft, maxLeft))}px`;
    tooltip.style.top = `${canvas.offsetTop + chart.top + 4}px`;
    figure.classList.add('is-inspecting');
    canvas._lastPointer = { clientX: event.clientX, clientY: event.clientY };
  };
  canvas._refreshInspect = () => {
    if (canvas._lastPointer) inspect(canvas._lastPointer);
  };
  canvas.addEventListener('pointermove', inspect);
  canvas.addEventListener('pointerdown', inspect);
  canvas.addEventListener('pointerleave', hide);
  canvas.addEventListener('pointercancel', hide);
}

function chartDescription(trendKeys) {
  return trendKeys.map(key => {
    const meta = trendMeta[key];
    const points = buildSeries(chartData, key);
    if (!points.length) return `${meta.label}暂无有效读数`;
    const values = points.map(point => point.value);
    return `${meta.label} ${meta.unit}：当前 ${measure(values.at(-1), meta.unit, meta.digits)}，最低 ${measure(Math.min(...values), meta.unit, meta.digits)}，最高 ${measure(Math.max(...values), meta.unit, meta.digits)}`;
  }).join('；');
}

function latestDisplayValue(key) {
  const item = buildSeries(chartData, key).at(-1);
  return item ? measure(item.value, trendMeta[key].unit, trendMeta[key].digits) : '无有效读数';
}

function renderCharts() {
  const container = $('trend-charts');
  const trends = selectedTrends();
  const groups = trendState.mode === 'split' ? trends.map(key => [key]) : [trends];
  const signature = `${trendState.mode}:${trends.join(',')}`;
  const rebuild = signature !== chartSignature || groups.length !== chartViews.length;
  container.dataset.count = String(trends.length);
  container.classList.toggle('charts--combined', trendState.mode === 'combined');
  if (!trends.length) {
    chartSignature = signature;
    chartViews = [];
    if (rebuild) {
      const empty = document.createElement('p');
      empty.className = 'chart-empty';
      empty.textContent = '请选择至少一项数据';
      container.replaceChildren(empty);
    }
    return;
  }
  if (rebuild) {
    container.replaceChildren();
    chartViews = [];
    chartSequence = 0;
    for (const group of groups) {
      const figure = document.createElement('figure');
      figure.className = 'trend-chart' + (trendState.mode === 'combined' ? ' trend-chart--combined' : '');
      const caption = document.createElement('figcaption');
      const title = document.createElement('strong');
      title.textContent = group.length === 1 ? trendMeta[group[0]].label : '同一时间轴';
      const detail = document.createElement('span');
      caption.append(title, detail);
      const canvas = document.createElement('canvas');
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `${group.map(key => trendMeta[key].label).join('、')}趋势图`);
      const description = document.createElement('p');
      description.className = 'sr-only';
      description.id = `chart-description-${++chartSequence}`;
      canvas.setAttribute('aria-describedby', description.id);
      if (group.length > 1) canvas.style.height = `${Math.max(320, group.length * 90 + 24)}px`;
      figure.append(caption, canvas, description);
      container.append(figure);
      attachChartInteraction(figure, canvas);
      chartViews.push({ figure, canvas, group, detail, description });
    }
    chartSignature = signature;
  }

  for (const view of chartViews) {
    view.detail.textContent = view.group.length === 1
      ? `当前 ${latestDisplayValue(view.group[0])}`
      : '各指标使用独立纵轴';
    view.description.textContent = chartDescription(view.group);
    view.canvas._chartModel = drawChart(view.canvas, view.group);
    view.canvas._refreshInspect?.();
  }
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
  const experiment = experimentValues();
  const automaticLabel = `${experiment.target_ias_kt} KIAS run ${String(experiment.run_number).padStart(2, '0')}`;
  void action('start', {
    label: $('label').value.trim() || automaticLabel,
    fields: selectedFields(),
    experiment,
  });
});
$('stop').addEventListener('click', () => void action('stop', {}));
$('mode').addEventListener('click', () => { demo = !demo; render(); });
$('trend-picker').addEventListener('change', event => {
  if (!event.target.matches('input[name="trend-field"]')) return;
  trendState.selected = [...document.querySelectorAll('input[name="trend-field"]:checked')].map(input => input.value);
  renderCharts();
});
document.querySelector('.trend-mode').addEventListener('click', event => {
  const button = event.target.closest('[data-chart-mode]');
  if (!button) return;
  trendState.mode = button.dataset.chartMode;
  document.querySelectorAll('[data-chart-mode]').forEach(item => {
    const active = item.dataset.chartMode === trendState.mode;
    item.classList.toggle('is-active', active);
    item.setAttribute('aria-pressed', String(active));
  });
  renderCharts();
});
$('select-all').addEventListener('click', () => { fieldInputs.forEach(input => { input.checked = true; }); render(); });
$('select-none').addEventListener('click', () => { fieldInputs.forEach(input => { input.checked = false; }); render(); });
fieldInputs.forEach(input => input.addEventListener('change', render));
experimentInputIds.forEach(id => $(id).addEventListener('input', renderExperimentSummary));
window.addEventListener('resize', renderCharts);
void poll();
