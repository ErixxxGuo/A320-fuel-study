export const flowScale = 3600;

export function sampleFlags(sample) {
  if (!sample.transport) return ['disconnected'];
  const r = sample.raw;
  const flags = [];
  if ([r.sim_time, r.paused, r.sim_speed, r.sim_speed_actual, r.ground_speed_multiplier, r.replay,
    r.fuel_remaining_kg, sample.groundspeed_kt, sample.flow].some(value => value === null)) flags.push('missing_data');
  if (r.paused === 1 || r.sim_speed === 0 || r.sim_speed_actual === 0) flags.push('paused');
  if ((r.sim_speed !== null && ![0, 1].includes(r.sim_speed)) ||
      (r.ground_speed_multiplier !== null && Math.abs(r.ground_speed_multiplier - 1) > 0.001) ||
      (r.sim_speed_actual !== null && r.sim_speed_actual > 1.1)) flags.push('time_rate');
  if (r.replay === 1) flags.push('replay');
  return flags;
}

export function metrics(previous, sample, last, lastObserved = previous) {
  const flags = new Set(sampleFlags(sample));
  const blocking = ['aircraft_changed', 'flight_reset'];
  if (previous) {
    const prevFlags = sampleFlags(previous);
    if (prevFlags.length) flags.add('previous_invalid');
    if (previous.generation !== sample.generation) flags.add('source_changed');
    if (previous.changes !== sample.changes && !prevFlags.length && !flags.size) flags.add('state_changed');
  } else {
    flags.add('first_sample');
  }

  if (lastObserved && sample.transport) {
    if (lastObserved.aircraft && sample.aircraft && lastObserved.aircraft !== sample.aircraft) flags.add('aircraft_changed');
    const priorCount = lastObserved.raw.engine_count;
    const count = sample.raw.engine_count;
    if (priorCount && count && priorCount !== count) flags.add('aircraft_changed');
    const priorTime = lastObserved.raw.sim_time;
    if (priorTime !== null && sample.raw.sim_time !== null && sample.raw.sim_time < priorTime) flags.add('flight_reset');
  }

  const wall = previous ? (sample.monotonic - previous.monotonic) / 1000 : null;
  let interval = null;
  if (!flags.size) {
    const dt = sample.raw.sim_time - previous.raw.sim_time;
    const tank = previous.raw.fuel_remaining_kg - sample.raw.fuel_remaining_kg;
    if (wall <= 0 || wall > 3) flags.add('sample_gap');
    if (dt <= 0 || dt > wall * 1.5 + 0.25) flags.add('sim_clock');
    if (tank < -0.1) flags.add('fuel_increase');
    if (!flags.size) {
      interval = { dt, tank, distance: (previous.groundspeed_kt + sample.groundspeed_kt) / 2 * dt / 3600,
        flow: (previous.flow + sample.flow) / 2 * dt };
    }
  }
  const included = (last?.included ?? 0) + Number(interval !== null);
  const excluded = (last?.excluded ?? 0) + Number(previous !== null && interval === null);
  const total = key => included ? (last?.[key] ?? 0) + (interval?.[key] ?? 0) : null;
  const tank = total('tank');
  const distance = total('distance');
  const flow = total('flow');
  const invalidRun = Boolean(last?.invalid_run || blocking.some(flag => flags.has(flag)));
  return {
    flags: [...flags], included, excluded, invalid_run: invalidRun,
    interval_wall_seconds: wall, interval_sim_seconds: interval?.dt ?? null,
    dt: total('dt'), distance, tank, flow,
    mean_flow_kg_h: flow === null ? null : flow / total('dt') * flowScale,
    fuel_difference_kg: tank === null ? null : tank - flow,
    kg_nm: distance > 0 && tank >= 0 && !invalidRun ? tank / distance : null,
  };
}

export const rawColumns = [
  'timestamp', 'sim_time', 'latitude', 'longitude', 'altitude_m', 'altitude_ft', 'ias_kt', 'groundspeed_m_s',
  'groundspeed_kt', 'vertical_speed_fpm', 'fuel_remaining_kg', 'engine_fuel_flow_kg_s', 'engine_1_fuel_flow_kg_s',
  'engine_2_fuel_flow_kg_s', 'total_fuel_flow_kg_h', 'total_weight_kg', 'recording_label', 'aircraft_path',
  'aircraft_path_base64', 'engine_count', 'paused', 'sim_speed', 'sim_speed_actual', 'ground_speed_multiplier',
  'replay', 'api_version', 'xplane_version', 'transport', 'quality_flags', 'bindings_json',
];

export function rawRow(sample, label, flags) {
  const r = sample.raw;
  const engineFlow = index => {
    const value = r.engine_fuel_flow_kg_s?.[index];
    return index < r.engine_count && Number.isFinite(value) && value >= 0 ? value : null;
  };
  return {
    ...r, timestamp: sample.timestamp, altitude_ft: sample.altitude_ft, groundspeed_kt: sample.groundspeed_kt,
    total_fuel_flow_kg_h: sample.total_fuel_flow_kg_h, aircraft_path: sample.aircraft,
    engine_1_fuel_flow_kg_s: engineFlow(0), engine_2_fuel_flow_kg_s: engineFlow(1),
    recording_label: label, api_version: sample.version, xplane_version: sample.xplaneVersion,
    transport: sample.transport, quality_flags: flags.join('|'), bindings_json: sample.bindings,
  };
}

export const metricColumns = [
  'timestamp', 'quality_flags', 'included', 'excluded', 'invalid_run', 'interval_wall_seconds', 'interval_sim_seconds',
  'valid_sim_seconds', 'distance_nm', 'fuel_used_kg', 'fuel_integrated_kg', 'mean_flow_kg_h', 'fuel_difference_kg', 'kg_nm',
];

export function metricRow(timestamp, value) {
  return {
    timestamp, quality_flags: value.flags.join('|'), included: value.included, excluded: value.excluded,
    invalid_run: value.invalid_run, interval_wall_seconds: value.interval_wall_seconds,
    interval_sim_seconds: value.interval_sim_seconds, valid_sim_seconds: value.dt,
    distance_nm: value.distance, fuel_used_kg: value.tank, fuel_integrated_kg: value.flow,
    mean_flow_kg_h: value.mean_flow_kg_h, fuel_difference_kg: value.fuel_difference_kg, kg_nm: value.kg_nm,
  };
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') return typeof value === 'object' ? csvCell(JSON.stringify(value)) : String(value);
  const safe = /^[\s\uFEFF]*[=+\-@\t\r\n]/u.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function csv(columns, rows) {
  return '\uFEFF' + [columns.join(','), ...rows.map(row => columns.map(column => csvCell(row[column])).join(','))].join('\r\n') + '\r\n';
}
