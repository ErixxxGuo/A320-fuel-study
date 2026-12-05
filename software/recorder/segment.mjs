import { gatePosition, metrics, sampleFlags } from './experiment.mjs';

export const gateHalfWidthNm = 0.5;
const interpolate = (a, b, t) => a + (b - a) * t;
const longitudeDelta = (a, b) => (b - a + 540) % 360 - 180;

export function gateCrossing(gate, before, after) {
  const a = gatePosition(gate, before.raw);
  const b = gatePosition(gate, after.raw);
  if (!(a.along < 0 && b.along >= 0)) return null;
  const fraction = -a.along / (b.along - a.along);
  return Math.abs(interpolate(a.cross, b.cross, fraction)) <= gateHalfWidthNm ? fraction : null;
}

function interpolateSample(before, after, fraction) {
  if (fraction === 1) return after;
  const lerp = (a, b) => interpolate(a, b, fraction);
  const a = before.raw;
  const b = after.raw;
  return {
    ...after,
    monotonic: lerp(before.monotonic, after.monotonic),
    timestamp: new Date(lerp(Date.parse(before.timestamp), Date.parse(after.timestamp))).toISOString(),
    groundspeed_kt: lerp(before.groundspeed_kt, after.groundspeed_kt),
    flow: lerp(before.flow, after.flow),
    raw: {
      ...b,
      sim_time: lerp(a.sim_time, b.sim_time),
      latitude: lerp(a.latitude, b.latitude),
      longitude: (a.longitude + longitudeDelta(a.longitude, b.longitude) * fraction + 540) % 360 - 180,
      fuel_remaining_kg: lerp(a.fuel_remaining_kg, b.fuel_remaining_kg),
    },
  };
}

export function observe(run, sample) {
  const previous = run.previous;
  const gate = run.gates;
  if (run.phase === 'armed') {
    if (sampleFlags(sample).length) {
      run.previous = null;
      return null;
    }
    run.previous = sample;
    if (gatePosition(gate.start, sample.raw).along < 0) return null;
    const fraction = previous ? gateCrossing(gate.start, previous, sample) : null;
    if (fraction === null) {
      const entries = previous ? [[previous, 'start_before']] : [];
      entries.push([sample, 'rejected']);
      return { entries, terminal: 'invalid', result: { flags: ['missed_start_gate'], invalid_run: true } };
    }
    const interval = metrics(previous, sample, null);
    if (interval.invalid_run || interval.interval_sim_seconds === null) {
      return { entries: [[previous, 'start_before'], [sample, 'rejected']], terminal: 'invalid', result: interval };
    }
    run.startFraction = fraction;
    run.startSample = interpolateSample(previous, sample, fraction);
    run.cursor = run.startSample;
    run.phase = 'recording';
  }

  const first = run.cursor === run.startSample && !run.accumulated;
  const entries = first && run.rows === 0 ? [[previous, 'start_before']] : [];
  const interval = metrics(previous, sample, null);
  if (interval.invalid_run || interval.interval_sim_seconds === null) {
    entries.push([sample, 'rejected']);
    return { entries, terminal: 'invalid', result: { ...interval, included: run.accumulated?.included ?? 0 } };
  }

  const fraction = gateCrossing(gate.end, previous, sample);
  if (fraction === null && gatePosition(gate.end, sample.raw).along >= 0) {
    entries.push([sample, 'rejected']);
    return { entries, terminal: 'invalid', result: { flags: ['missed_end_gate'], invalid_run: true } };
  }
  if (fraction !== null && first && run.rows === 0 && fraction <= run.startFraction) {
    entries.push([sample, 'rejected']);
    return { entries, terminal: 'invalid', result: { flags: ['gate_order'], invalid_run: true } };
  }
  const last = fraction === null ? sample : interpolateSample(previous, sample, fraction);
  const totals = last.monotonic > run.cursor.monotonic ? metrics(run.cursor, last, run.accumulated) : run.accumulated;
  entries.push([sample, fraction !== null ? (entries.length ? 'both_after' : 'end_after') : entries.length ? 'start_after' : 'in_segment']);
  run.previous = sample;
  run.cursor = last;
  if (totals?.invalid_run) return { entries, terminal: 'invalid', result: totals };
  run.accumulated = totals;
  if (fraction === null) return { entries };
  if (!totals || !totals.distance || !totals.geo_distance) {
    return { entries, terminal: 'invalid', result: { flags: ['gate_order'], invalid_run: true } };
  }
  const start = run.startSample.raw;
  const end = last.raw;
  const tank = start.fuel_remaining_kg - end.fuel_remaining_kg;
  if (tank < 0) return { entries, terminal: 'invalid', result: { flags: ['fuel_increase'], invalid_run: true } };
  return {
    entries, terminal: 'completed',
    result: {
      ...totals, dt: end.sim_time - start.sim_time, tank, kg_nm: tank / totals.distance, kg_nm_geo: tank / totals.geo_distance,
      fuel_difference_kg: tank - totals.flow, start_fraction: run.startFraction, end_fraction: fraction,
      start_sim_time: start.sim_time, end_sim_time: end.sim_time,
      start_fuel_kg: start.fuel_remaining_kg, end_fuel_kg: end.fuel_remaining_kg,
    },
  };
}
