// Experiment calculations, data quality rules and CSV schemas.
export const flowScale = 3600;

// The recorder samples the complete telemetry set for calculations. These
// fields control what is retained in the raw black-box export.
export const recordingFields = [
  { key: 'ias_kt', label: '指示空速 IAS', unit: 'kt', group: '速度' },
  { key: 'true_airspeed_kt', label: '真空速 TAS', unit: 'kt', group: '速度' },
  { key: 'mach', label: '马赫数', unit: 'Mach', group: '速度' },
  { key: 'groundspeed_kt', label: '地速 GS', unit: 'kt', group: '速度' },
  { key: 'vertical_speed_fpm', label: '垂直速度', unit: 'ft/min', group: '速度' },
  { key: 'altitude_ft', label: '海拔高度', unit: 'ft MSL', group: '高度' },
  { key: 'fuel_remaining_kg', label: '剩余燃油', unit: 'kg', group: '燃油' },
  { key: 'total_fuel_flow_kg_h', label: '发动机总燃油流量', unit: 'kg/h', group: '燃油' },
  { key: 'latitude', label: '纬度', unit: '°', group: '位置' },
  { key: 'longitude', label: '经度', unit: '°', group: '位置' },
  { key: 'heading_true_deg', label: '真航向', unit: '°', group: '位置' },
  { key: 'total_weight_kg', label: '飞机总重', unit: 'kg', group: '状态' },
  { key: 'outside_air_temp_c', label: '外界温度', unit: '°C', group: '环境' },
  { key: 'wind_speed_kt', label: '风速', unit: 'kt', group: '环境' },
  { key: 'wind_direction_deg', label: '风向', unit: '°', group: '环境' },
  { key: 'engine_1_fuel_flow_kg_s', label: '1 号发动机流量', unit: 'kg/s', group: '发动机' },
  { key: 'engine_2_fuel_flow_kg_s', label: '2 号发动机流量', unit: 'kg/s', group: '发动机' },
];

export const defaultRecordingFields = recordingFields.map(field => field.key);

export const experimentColumns = [
  'target_ias_kt', 'target_mach', 'target_altitude_ft', 'engine_model',
  'route', 'cost_index', 'run_number', 'start_reference', 'end_reference',
];

export const experimentDefaults = {
  target_ias_kt: 300,
  target_mach: 0.78,
  target_altitude_ft: 30000,
  engine_model: '未确认',
  route: 'EGLL-LFMN',
  cost_index: 0,
  run_number: 1,
  start_reference: '',
  end_reference: '',
};

export function normalizeExperiment(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('缺少实验条件');
  const numeric = (key, min, max, integer = false) => {
    const number = Number(value[key]);
    if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) {
      throw new Error(`${key} 超出有效范围`);
    }
    return number;
  };
  const text = (key, maxLength, required = true) => {
    const result = typeof value[key] === 'string' ? value[key].trim() : '';
    if ((required && !result) || result.length > maxLength) throw new Error(`${key} 格式无效`);
    return result;
  };
  return {
    target_ias_kt: numeric('target_ias_kt', 100, 400),
    target_mach: numeric('target_mach', 0.3, 0.95),
    target_altitude_ft: numeric('target_altitude_ft', 3000, 45000),
    engine_model: text('engine_model', 80),
    route: text('route', 120),
    cost_index: numeric('cost_index', 0, 999, true),
    run_number: numeric('run_number', 1, 999, true),
    start_reference: text('start_reference', 120, false),
    end_reference: text('end_reference', 120, false),
  };
}

export function sampleFlags(sample) {
  if (!sample.transport) return ['disconnected'];
  const r = sample.raw;
  const flags = [];
  if ([r.sim_time, r.paused, r.sim_speed, r.sim_speed_actual, r.ground_speed_multiplier, r.replay,
    r.fuel_remaining_kg, r.latitude, r.longitude, r.mach, r.true_airspeed_m_s,
    sample.groundspeed_kt, sample.flow].some(value => value === null)) flags.push('missing_data');
  if (r.paused === 1 || r.sim_speed === 0 || r.sim_speed_actual === 0) flags.push('paused');
  if ((r.sim_speed !== null && ![0, 1].includes(r.sim_speed)) ||
      (r.ground_speed_multiplier !== null && Math.abs(r.ground_speed_multiplier - 1) > 0.001) ||
      (r.sim_speed_actual !== null && r.sim_speed_actual > 1.1)) flags.push('time_rate');
  if (r.replay === 1) flags.push('replay');
  return flags;
}

export function recordingReadiness(sample) {
  if (!sample) return { ready: false, blockers: ['disconnected'] };
  const blockers = [...new Set(sampleFlags(sample))];
  if (!Number.isFinite(sample.flow) || !(sample.raw?.engine_count > 0)) {
    blockers.push('missing_data');
  }
  return { ready: blockers.length === 0, blockers: [...new Set(blockers)] };
}

const earthRadiusNm = 3440.065;
const toRadians = value => value * Math.PI / 180;

function geodesicDistanceNm(latitude1, longitude1, latitude2, longitude2) {
  const lat1 = toRadians(latitude1);
  const lat2 = toRadians(latitude2);
  const deltaLat = lat2 - lat1;
  const deltaLon = toRadians(longitude2 - longitude1);
  const haversine = Math.sin(deltaLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return 2 * earthRadiusNm * Math.asin(Math.min(1, Math.sqrt(haversine)));
}

function initialBearingDeg(latitude1, longitude1, latitude2, longitude2) {
  const lat1 = toRadians(latitude1);
  const lat2 = toRadians(latitude2);
  const deltaLon = toRadians(longitude2 - longitude1);
  const angle = Math.atan2(
    Math.sin(deltaLon) * Math.cos(lat2),
    Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(deltaLon),
  );
  return (angle * 180 / Math.PI + 360) % 360;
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
      const geoDistance = geodesicDistanceNm(
        previous.raw.latitude, previous.raw.longitude, sample.raw.latitude, sample.raw.longitude,
      );
      interval = {
        dt,
        tank,
        distance: (previous.groundspeed_kt + sample.groundspeed_kt) / 2 * dt / 3600,
        geo_distance: geoDistance,
        ground_track_deg: geoDistance > 0 ? initialBearingDeg(
          previous.raw.latitude, previous.raw.longitude, sample.raw.latitude, sample.raw.longitude,
        ) : null,
        flow: (previous.flow + sample.flow) / 2 * dt,
      };
    }
  }
  const included = (last?.included ?? 0) + Number(interval !== null);
  const excluded = (last?.excluded ?? 0) + Number(previous !== null && interval === null);
  const total = key => included ? (last?.[key] ?? 0) + (interval?.[key] ?? 0) : null;
  const tank = total('tank');
  const distance = total('distance');
  const geoDistance = total('geo_distance');
  const flow = total('flow');
  const invalidRun = Boolean(last?.invalid_run || blocking.some(flag => flags.has(flag)));
  return {
    flags: [...flags], included, excluded, invalid_run: invalidRun,
    interval_wall_seconds: wall, interval_sim_seconds: interval?.dt ?? null,
    dt: total('dt'), distance, geo_distance: geoDistance, tank, flow,
    ground_track_deg: interval?.ground_track_deg ?? null,
    mean_flow_kg_h: flow === null ? null : flow / total('dt') * flowScale,
    fuel_difference_kg: tank === null ? null : tank - flow,
    kg_nm: distance > 0 && tank >= 0 && !invalidRun ? tank / distance : null,
    kg_nm_geo: geoDistance > 0 && tank >= 0 && !invalidRun ? tank / geoDistance : null,
  };
}

export const rawColumns = [
  'timestamp', 'sim_time', 'latitude', 'longitude', 'altitude_ft', 'ias_kt', 'groundspeed_kt',
  'true_airspeed_kt', 'mach', 'heading_true_deg', 'vertical_speed_fpm', 'fuel_remaining_kg',
  'engine_1_fuel_flow_kg_s', 'engine_2_fuel_flow_kg_s', 'total_fuel_flow_kg_h', 'total_weight_kg',
  'outside_air_temp_c', 'wind_speed_kt', 'wind_direction_deg', 'recording_label', 'aircraft_path',
  'engine_count', 'paused', 'sim_speed', 'sim_speed_actual', 'ground_speed_multiplier', 'replay',
  'api_version', 'xplane_version', 'transport', 'quality_flags', ...experimentColumns,
];

export function rawRow(sample, label, flags, selectedFields = defaultRecordingFields, experiment = null) {
  const r = sample.raw;
  const selected = new Set(selectedFields);
  const engineFlow = index => {
    const value = r.engine_fuel_flow_kg_s?.[index];
    return index < r.engine_count && Number.isFinite(value) && value >= 0 ? value : null;
  };
  const row = {
    ...r, timestamp: sample.timestamp, altitude_ft: sample.altitude_ft, groundspeed_kt: sample.groundspeed_kt,
    true_airspeed_kt: sample.trueAirspeedKt,
    total_fuel_flow_kg_h: sample.total_fuel_flow_kg_h, aircraft_path: sample.aircraft,
    engine_1_fuel_flow_kg_s: engineFlow(0), engine_2_fuel_flow_kg_s: engineFlow(1),
    recording_label: label, api_version: sample.version, xplane_version: sample.xplaneVersion,
    transport: sample.transport, quality_flags: flags.join('|'), bindings_json: sample.bindings,
  };
  for (const column of ['latitude', 'longitude', 'altitude_m', 'altitude_ft', 'ias_kt', 'groundspeed_m_s',
    'groundspeed_kt', 'true_airspeed_m_s', 'true_airspeed_kt', 'mach', 'heading_true_deg', 'vertical_speed_fpm',
    'fuel_remaining_kg', 'engine_fuel_flow_kg_s',
    'engine_1_fuel_flow_kg_s', 'engine_2_fuel_flow_kg_s', 'total_fuel_flow_kg_h', 'total_weight_kg',
    'outside_air_temp_c', 'wind_speed_kt', 'wind_direction_deg']) {
    if (!selected.has(column)) row[column] = null;
  }
  for (const column of experimentColumns) row[column] = experiment?.[column] ?? null;
  return row;
}

export const metricColumns = [
  'timestamp', 'recording_label', 'quality_flags', 'included', 'excluded', 'invalid_run',
  'interval_wall_seconds', 'interval_sim_seconds',
  'valid_sim_seconds', 'distance_nm', 'distance_geo_nm', 'ground_track_deg', 'fuel_used_kg', 'fuel_integrated_kg',
  'mean_flow_kg_h', 'fuel_difference_kg', 'kg_nm', 'kg_nm_geo', ...experimentColumns,
];

export function metricRow(timestamp, value, experiment = null) {
  const row = {
    timestamp, recording_label: experiment?.recording_label ?? null,
    quality_flags: value.flags.join('|'), included: value.included, excluded: value.excluded,
    invalid_run: value.invalid_run, interval_wall_seconds: value.interval_wall_seconds,
    interval_sim_seconds: value.interval_sim_seconds, valid_sim_seconds: value.dt,
    distance_nm: value.distance, distance_geo_nm: value.geo_distance, ground_track_deg: value.ground_track_deg,
    fuel_used_kg: value.tank, fuel_integrated_kg: value.flow,
    mean_flow_kg_h: value.mean_flow_kg_h, fuel_difference_kg: value.fuel_difference_kg,
    kg_nm: value.kg_nm, kg_nm_geo: value.kg_nm_geo,
  };
  for (const column of experimentColumns) row[column] = experiment?.[column] ?? null;
  return row;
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
