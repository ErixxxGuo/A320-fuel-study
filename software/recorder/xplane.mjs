// Read-only X-Plane 12 Local Web API client.
import { performance } from 'node:perf_hooks';

// Types and native units come from the installed X-Plane 12 DataRefs.txt.
export const refs = {
  sim_time: ['sim/time/total_flight_time_sec', 'float', 's', '飞行计时器'],
  latitude: ['sim/flightmodel/position/latitude', 'double', '°', '纬度'],
  longitude: ['sim/flightmodel/position/longitude', 'double', '°', '经度'],
  altitude_m: ['sim/flightmodel/position/elevation', 'double', 'm MSL', '海拔高度'],
  ias_kt: ['sim/flightmodel/position/indicated_airspeed', 'float', 'kt', '指示空速'],
  groundspeed_m_s: ['sim/flightmodel/position/groundspeed', 'float', 'm/s', '地速'],
  true_airspeed_m_s: ['sim/flightmodel/position/true_airspeed', 'float', 'm/s', '真空速'],
  mach: ['sim/flightmodel/misc/machno', 'float', 'Mach', '马赫数'],
  heading_true_deg: ['sim/flightmodel/position/true_psi', 'float', '°', '真航向'],
  vertical_speed_fpm: ['sim/flightmodel/position/vh_ind_fpm', 'float', 'ft/min', '指示垂直速度'],
  fuel_remaining_kg: ['sim/flightmodel/weight/m_fuel_total', 'float', 'kg', '剩余燃油'],
  engine_fuel_flow_kg_s: ['sim/flightmodel/engine/ENGN_FF_', 'float_array', 'kg/s 每台', '发动机流量数组'],
  engine_count: ['sim/aircraft/engine/acf_num_engines', 'int', '台', '发动机数量'],
  total_weight_kg: ['sim/flightmodel/weight/m_total', 'float', 'kg', '飞机总重'],
  paused: ['sim/time/paused', 'int', '0 / 1', '暂停'],
  sim_speed: ['sim/time/sim_speed', 'int', '×', '模拟倍率'],
  sim_speed_actual: ['sim/time/sim_speed_actual', 'float', '×', '实际模拟倍率'],
  ground_speed_multiplier: ['sim/time/ground_speed_flt', 'float', '×', '地面倍率'],
  replay: ['sim/time/is_in_replay', 'int', '0 / 1', '回放'],
  outside_air_temp_c: ['sim/cockpit2/temperature/outside_air_temp_degc', 'float', '°C', '外界温度'],
  wind_speed_kt: ['sim/cockpit2/gauges/indicators/wind_speed_kts', 'float', 'kt', '风速'],
  wind_direction_deg: ['sim/cockpit2/gauges/indicators/wind_direction_degt', 'float', '°', '风向'],
  aircraft_path_base64: ['sim/aircraft/view/acf_relative_path', 'data', 'Base64', '机型路径'],
};

function valid(key, value) {
  if (key === 'engine_fuel_flow_kg_s') {
    return Array.isArray(value) && value.length > 0 && value.every(item => item === null || Number.isFinite(item));
  }
  if (key === 'aircraft_path_base64') {
    return typeof value === 'string' && value.length > 0;
  }
  if (!Number.isFinite(value)) return false;
  if (['paused', 'replay'].includes(key)) return value === 0 || value === 1;
  if (key === 'engine_count') return Number.isInteger(value) && value >= 1 && value <= 16;
  if (key === 'latitude') return Math.abs(value) <= 90;
  if (key === 'longitude') return Math.abs(value) <= 180;
  if (key === 'heading_true_deg' || key === 'wind_direction_deg') return value >= 0 && value <= 360;
  if (key === 'mach') return value >= 0 && value <= 3;
  if (['altitude_m', 'ias_kt', 'outside_air_temp_c', 'vertical_speed_fpm'].includes(key)) return true;
  return value >= 0;
}

function snapshot(values, meta) {
  const raw = {};
  const diagnostics = Object.entries(refs).map(([key, [name, expected, unit, label]]) => {
    const binding = meta.bindings[key];
    const value = values[key];
    const status = !binding ? '未发现' : binding.type !== expected ? '类型不匹配'
      : value === undefined ? '未收到' : valid(key, value) ? '已读取' : '无效值';
    raw[key] = status === '已读取' ? value : null;
    return { key, name, expected, unit, label, id: binding?.id, type: binding?.type, value: raw[key], status };
  });
  const engineValues = raw.engine_fuel_flow_kg_s?.slice(0, raw.engine_count ?? 0);
  const flow = raw.engine_count && engineValues?.length === raw.engine_count && engineValues.every(value => Number.isFinite(value) && value >= 0)
    ? engineValues.reduce((sum, value) => sum + value, 0) : null;
  let aircraft = null;
  if (raw.aircraft_path_base64) {
    const direct = raw.aircraft_path_base64.split('\0')[0];
    const decoded = Buffer.from(raw.aircraft_path_base64, 'base64').toString('utf8').split('\0')[0];
    aircraft = decoded.includes('.acf') ? decoded : direct.includes('.acf') ? direct : null;
  }
  return {
    raw, diagnostics, ...meta, aircraft, flow,
    altitude_ft: raw.altitude_m === null ? null : raw.altitude_m / 0.3048,
    groundspeed_kt: raw.groundspeed_m_s === null ? null : raw.groundspeed_m_s * 3600 / 1852,
    trueAirspeedKt: raw.true_airspeed_m_s === null ? null : raw.true_airspeed_m_s * 3600 / 1852,
    total_fuel_flow_kg_h: flow === null ? null : flow * 3600,
    timestamp: new Date().toISOString(), monotonic: performance.now(),
  };
}

export const maxCaptureWindowMs = 300;
export const maxCaptureSimSeconds = 0.25;

export class XPlane {
  version = null;
  xplaneVersion = null;
  bindings = {};
  generation = 0;
  changes = 0;
  ws = null;
  wsReady = false;
  requestId = 0;
  wsRetry = 0;
  wsFailures = 0;
  values = {};
  lastMessage = 0;
  rediscoverAt = 0;
  transport = null;

  constructor(port) {
    this.origin = `http://127.0.0.1:${port}`;
  }

  async get(path) {
    const res = await fetch(this.origin + path, {
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(1400), redirect: 'error',
    });
    if (!res.ok) throw Object.assign(new Error(`接口 HTTP ${res.status}`), { status: res.status });
    return res.json();
  }

  async discover() {
    const capabilities = await this.get('/api/capabilities').catch(error => {
      if ([400, 404, 405].includes(error.status)) return { api: { versions: ['v1'] } };
      throw error;
    });
    const version = ['v3', 'v2', 'v1'].find(version => capabilities.api?.versions?.includes(version));
    if (!version) throw new Error('没有可用的 Web API 版本');
    const xplaneVersion = capabilities['x-plane']?.version ?? null;
    const list = async names => {
      const query = new URLSearchParams(names.map(name => ['filter[name]', name]));
      const result = await this.get(`/api/${version}/datarefs?${query}`);
      if (!Array.isArray(result.data)) throw new Error('DataRef 清单格式无效');
      return result.data;
    };
    const names = Object.values(refs).map(([name]) => name);
    const found = await list(names).catch(async error => {
      if (error.status !== 404) throw error;
      const parts = await Promise.all(names.map(name => list([name]).catch(part => {
        if (part.status === 404) return [];
        throw part;
      })));
      return parts.flat();
    });
    const bindings = {};
    for (const [key, [name]] of Object.entries(refs)) {
      const match = found.find(item => item.name === name && Number.isSafeInteger(item.id) && item.id > 0);
      if (match) bindings[key] = { id: match.id, type: match.value_type };
    }
    if (!Object.keys(bindings).length) throw new Error('等待 X-Plane 加载航班');
    if (version !== this.version || xplaneVersion !== this.xplaneVersion ||
        JSON.stringify(bindings) !== JSON.stringify(this.bindings)) {
      this.closeSocket();
      this.wsRetry = 0;
      this.bindings = bindings;
      this.generation++;
    }
    this.version = version;
    this.xplaneVersion = xplaneVersion;
    this.rediscoverAt = Object.keys(bindings).length < names.length ? performance.now() + 15000 : Infinity;
  }

  closeSocket() {
    const socket = this.ws;
    this.ws = null;
    this.wsReady = false;
    if (socket) socket.close();
    this.values = {};
    this.lastMessage = 0;
  }

  connectSocket(entries) {
    this.wsRetry = performance.now() + 12000;
    const socket = new WebSocket(`${this.origin.replace('http:', 'ws:')}/api/${this.version}`);
    this.ws = socket;
    const requestId = ++this.requestId;
    const keysById = new Map(entries.map(([key, binding]) => [binding.id, key]));
    const intervalKeys = new Set(['paused', 'sim_speed', 'ground_speed_multiplier', 'replay', 'aircraft_path_base64', 'engine_count']);
    let acknowledged = false;
    const timer = setTimeout(() => disconnect(), 1400);
    const disconnect = () => {
      clearTimeout(timer);
      if (this.ws === socket) {
        const ready = this.wsReady;
        if (!ready) this.wsFailures = Math.min(this.wsFailures + 1, 5);
        if (ready) this.rediscoverAt = 0;
        this.closeSocket();
        this.wsRetry = performance.now() + Math.min(60000, 8000 * 2 ** Math.min(this.wsFailures, 3));
      }
    };
    const confirmReady = () => {
      if (!this.wsReady && acknowledged && entries.every(([key]) => Object.hasOwn(this.values, key))) {
        this.wsReady = true;
        this.wsFailures = 0;
        clearTimeout(timer);
      }
    };
    socket.addEventListener('open', () => {
      if (this.ws !== socket) return;
      socket.send(JSON.stringify({ req_id: requestId, type: 'dataref_subscribe_values',
        params: { datarefs: entries.map(([, { id }]) => ({ id })) } }));
    });
    socket.addEventListener('message', event => {
      if (this.ws !== socket) return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message?.type === 'result' && message.req_id === requestId) {
        acknowledged = message.success === true;
        if (!acknowledged) {
          if (message.error_code === 'invalid_dataref_id') this.rediscoverAt = 0;
          disconnect();
        } else {
          confirmReady();
        }
        return;
      }
      if (message?.type !== 'dataref_update_values' || !message.data || typeof message.data !== 'object') return;
      for (const [id, value] of Object.entries(message.data)) {
        const key = keysById.get(Number(id));
        if (!key) continue;
        const previous = this.values[key];
        if (intervalKeys.has(key) && previous !== undefined && previous !== value) this.changes++;
        this.values[key] = value;
        this.lastMessage = performance.now();
      }
      confirmReady();
    });
    socket.addEventListener('error', disconnect);
    socket.addEventListener('close', disconnect);
  }

  async capture({ coherent = false } = {}) {
    try {
      if (performance.now() >= this.rediscoverAt) await this.discover();
      const entries = Object.entries(this.bindings).filter(([key, binding]) => binding.type === refs[key][1]);
      if (!entries.length) throw new Error('没有可用的 DataRef 类型');
      if (coherent) return await this.captureBounded(entries);
      if (!this.ws && performance.now() >= this.wsRetry) this.connectSocket(entries);
      if (this.wsReady && performance.now() - this.lastMessage > 2500) {
        this.closeSocket();
        this.wsFailures = Math.min(this.wsFailures + 1, 5);
        this.wsRetry = performance.now() + Math.min(60000, 8000 * 2 ** Math.min(this.wsFailures, 3));
      }
      if (this.wsReady) return this.sample(this.values, 'WebSocket');
      const results = await Promise.allSettled(entries.map(([, { id }]) => this.get(`/api/${this.version}/datarefs/${id}/value`)));
      const values = {};
      results.forEach((result, index) => {
        if (result.status === 'fulfilled' && Object.hasOwn(result.value ?? {}, 'data')) values[entries[index][0]] = result.value.data;
      });
      if (Object.keys(values).length === 0) throw results.find(result => result.status === 'rejected')?.reason ?? new Error('没有收到 DataRef 读数');
      if (results.some(result => result.status === 'rejected' && result.reason.status === 404)) {
        this.closeSocket();
        this.rediscoverAt = 0;
        return this.sample({}, null, 'DataRef ID 已失效，正在重新绑定');
      }
      return this.sample(values, 'REST');
    } catch (error) {
      this.closeSocket();
      this.rediscoverAt = 0;
      this.wsRetry = 0;
      const hint = error.status === 403 ? '检查 X-Plane 的网络入站设置' : error.cause?.code ?? error.message;
      return this.sample({}, null, hint);
    }
  }

  // Read the current values afresh, bounded by two reads of the same flight clock.
  async captureBounded(entries) {
    const path = id => `/api/${this.version}/datarefs/${id}/value`;
    const clock = entries.find(([key]) => key === 'sim_time')?.[1];
    if (!clock) return this.sample({}, null, '没有可用的飞行时钟');
    const started = performance.now();
    const startedUtc = Date.now();
    const before = (await this.get(path(clock.id)))?.data;
    const results = await Promise.allSettled(entries.filter(([key]) => key !== 'sim_time').map(async ([key, { id }]) =>
      [key, (await this.get(path(id)))?.data]));
    if (results.some(result => result.status === 'rejected' && result.reason.status === 404)) {
      this.rediscoverAt = 0;
      return this.sample({}, null, 'DataRef ID 已失效，正在重新绑定');
    }
    const after = (await this.get(path(clock.id)))?.data;
    const windowMs = performance.now() - started;
    const ok = Number.isFinite(before) && Number.isFinite(after) && before >= 0 && after >= before &&
      after - before <= maxCaptureSimSeconds && windowMs <= maxCaptureWindowMs;
    const values = Object.fromEntries(results.filter(result => result.status === 'fulfilled').map(result => result.value));
    values.sim_time = ok ? (before + after) / 2 : null;
    return this.sample(values, 'REST', null, {
      ok, windowMs, simTimeBefore: Number.isFinite(before) ? before : null, simTimeAfter: Number.isFinite(after) ? after : null,
    }, { timestamp: new Date(startedUtc + windowMs / 2).toISOString(), monotonic: started + windowMs / 2 });
  }

  sample(values, transport, error = null, coherence = null, timing = null) {
    if (transport !== this.transport) this.generation++;
    this.transport = transport;
    const row = snapshot(values, {
      bindings: this.bindings, version: this.version, xplaneVersion: this.xplaneVersion, generation: this.generation,
      changes: this.changes, transport, error, coherence,
    });
    return timing ? { ...row, ...timing } : row;
  }
}
