function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function buildSeries(rows, key) {
  if (!Array.isArray(rows)) return [];
  const points = [];
  for (const row of rows) {
    const time = Date.parse(row?.timestamp);
    const raw = row?.[key];
    if (raw === null || raw === undefined || raw === '') continue;
    const value = Number(raw);
    if (!Number.isFinite(time) || !finite(value)) continue;
    if (points.length && time <= points.at(-1).time) continue;
    points.push({ time, value });
  }
  return points;
}

export function seriesSegments(points, maxGapMs = 3000) {
  const segments = [];
  let segment = [];
  let previousTime = null;
  for (const point of points ?? []) {
    if (!Number.isFinite(point?.time) || !finite(point?.value)) {
      if (segment.length) segments.push(segment);
      segment = [];
      previousTime = null;
      continue;
    }
    if (previousTime !== null && (point.time <= previousTime || point.time - previousTime > maxGapMs)) {
      if (segment.length) segments.push(segment);
      segment = [];
    }
    segment.push(point);
    previousTime = point.time;
  }
  if (segment.length) segments.push(segment);
  return segments;
}

export function chartTimeWindow(rows, minimumSpanMs = 15000) {
  if (!Array.isArray(rows)) return null;
  let first = Infinity;
  let last = -Infinity;
  for (const row of rows) {
    const time = Date.parse(row?.timestamp);
    if (!Number.isFinite(time)) continue;
    if (time < first) first = time;
    if (time > last) last = time;
  }
  if (!Number.isFinite(first) || !Number.isFinite(last)) return null;
  if (last - first < minimumSpanMs) first = last - minimumSpanMs;
  return { first, last, span: Math.max(1, last - first) };
}

export function timeTicks(first, last, count = 3) {
  if (!Number.isFinite(first) || !Number.isFinite(last) || last <= first || count < 2) return [];
  return Array.from({ length: Math.floor(count) }, (_, index) => first + (last - first) * index / (Math.floor(count) - 1));
}

export function niceScale(values, targetIntervals = 4) {
  const finiteValues = (values ?? []).filter(finite);
  if (!finiteValues.length) return null;
  const low = Math.min(...finiteValues);
  const high = Math.max(...finiteValues);
  const extent = high - low;
  const padding = extent > 0 ? Math.max(extent * 0.08, 1e-9) : Math.max(Math.abs(high) * 0.01, 1);
  const paddedLow = low - padding;
  const paddedHigh = high + padding;
  const intervals = Math.max(2, Math.floor(targetIntervals));
  const roughStep = (paddedHigh - paddedLow) / intervals;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const normalized = roughStep / magnitude;
  const factor = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
  const step = factor * magnitude;
  let min = Math.floor(paddedLow / step) * step;
  let max = Math.ceil(paddedHigh / step) * step;
  if (max - min < step * 2) max = min + step * 2;
  const ticks = [];
  for (let value = min; value <= max + step * 0.001; value += step) {
    ticks.push(Math.abs(value) < step * 1e-9 ? 0 : Number(value.toPrecision(12)));
  }
  return { min, max, step, ticks };
}
