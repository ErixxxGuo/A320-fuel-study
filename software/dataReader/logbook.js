(function (root) {
  'use strict'
  const Core = typeof module === 'object' ? require('./core.js') : root.DataReader
  const { finite } = Core
  const format = 'dataReader/runs-v1'
  const archiveFormat = 'dataReader/archive-v1'
  const hashPattern = /^[a-f0-9]{64}$/
  const normalize = text => text.replace(/\r\n?/g, '\n').trim()
  const maxRaw = 64 * 1024 * 1024
  const maxArchive = 192 * 1024 * 1024
  async function digest(bytes) {
    const hash = await crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
  }

  async function identify(bytes) {
    const text = new TextDecoder().decode(bytes)
    return { text, raw_sha256: await digest(bytes),
      source_hash: await digest(new TextEncoder().encode(normalize(text))) }
  }

  function checkSource(run, source) {
    if (run.raw_sha256 !== source.raw_sha256 || run.source_hash !== source.source_hash)
      throw Error('原始 TXT 与记录不符，请从完整备份恢复。')
  }

  // 只还原当时的片段，不沿用当前页面的航程或自动推荐。
  function replay(run, source) {
    checkSource(run, source)
    const file = Core.parse(source.text, run.source, run.raw_bytes)
    file.digest = source.source_hash
    file.mapping = Core.Fields.defaultMapping(file.columns)
    file.key = run.altitude
    file.settings = { ...Core.trialSettings, lower: run.lower_ft, upper: run.upper_ft,
      altitude: run.altitude, acceptMsl: run.altitude === 'msl', altitudeToleranceFt: run.tolerance_ft,
      kgPerGallon: run.kg_per_us_gal, targetNm: run.target_nm, startMode: run.start_method === 'speed' ? 'auto' : run.start_method,
      startLine: run.first_line }
    const rows = Core.markHeightSpikes(Core.Fields.project(file, file.mapping, file.settings), file.key)
    file.gap = Core.gapThreshold(rows, file.settings)
    const ranges = Core.detectSegments(rows, file.key, file.gap)
    const index = ranges.findIndex(s => s.startLine === run.segment_first && s.endLine === run.segment_last)
    if (index < 0) throw Error('原文件中找不到入库时的飞行片段。')
    const segment = { ...ranges[index], id: index + 1, meta: {}, startMode: file.settings.startMode,
      measureLine: run.first_line }
    const samples = rows.filter(r => r.line >= segment.startLine && r.line <= segment.endLine)
    const result = Core.analyze(samples, file.key, file.settings, file.gap, file.warnings)
    if (result.start?.left !== run.first_line || result.end?.right !== run.last_line ||
        result.start.sim !== run.start_sim_s || result.end.sim !== run.end_sim_s)
      throw Error('复算起止点与总表不符，请核对原文件和测量设置。')
    const record = { file, key: file.key, rows: samples, segment, settings: file.settings, result,
      inspection: Core.inspectClimb(samples, file.key, file.gap, result) }
    file.selected = record
    file.archived = run
    return file
  }

  function encodeBytes(bytes) {
    const chunks = []
    for (let i = 0; i < bytes.length; i += 24576)
      chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))))
    return chunks.join('')
  }

  function pack(runs, files) {
    const size = files.reduce((sum, [, bytes]) => sum + 4 * Math.ceil(bytes.length / 3), 0)
    if (size + new TextEncoder().encode(encode(runs)).length + files.length * 80 + 100 > maxArchive)
      throw Error('备份超过 192 MiB，请复制整个实验数据库文件夹。')
    return JSON.stringify({ format: archiveFormat, runs,
      files: Object.fromEntries(files.map(([hash, bytes]) => [hash, encodeBytes(bytes)])) })
  }

  function unpack(text, { partial = false } = {}) {
    const value = JSON.parse(text.replace(/^\uFEFF/, ''))
    if (value?.format === format && !Object.hasOwn(value, 'files')) return { runs: decode(text), files: new Map() }
    if (value?.format !== archiveFormat || !Array.isArray(value.runs) || !value.files ||
        typeof value.files !== 'object' || Array.isArray(value.files)) throw Error('请选择总表或完整备份 JSON。')
    const runs = merge([], value.runs)
    const hashes = new Set(runs.map(r => r.raw_sha256).filter(Boolean))
    const files = new Map()
    for (const [hash, data] of Object.entries(value.files)) {
      if (!hashes.has(hash) || typeof data !== 'string' || data.length > 4 * Math.ceil(maxRaw / 3))
        throw Error('备份内含无效原件。')
      const binary = atob(data)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      files.set(hash, bytes)
    }
    if (!partial && files.size !== hashes.size) throw Error('完整备份缺少原始 TXT。')
    return { runs, files }
  }
  const machLabels = { selected: '选速已转 Mach', inferred: '疑似转 Mach', absent: '未见转换', unknown: '证据不足' }
  const encode = runs => JSON.stringify({ format, runs }, null, 2)
  // 先按 100 kg 舍入，避免换成吨后 50.85 等边界值的浮点误差。
  const massBatch = kg => finite(kg) ? (Math.round(kg / 100) / 10).toFixed(1) + ' t' : ''
  const condition = r => JSON.stringify([r.batch, r.altitude, r.lower_ft, r.upper_ft, r.target_mach, r.target_nm])
  const sameFlight = (a, b) => a.source_hash === b.source_hash &&
    a.first_line <= b.last_line && b.first_line <= a.last_line

  function suggest(inspection) {
    const speed = inspection?.selectedSpeed ?? inspection?.observedSpeed
    return finite(speed) ? Math.round(speed) : null
  }

  function rawNumber(run) {
    const match = /^(?:Pilot-)?IAS([0-9.]+)-Run([1-9]\d{0,8})$/.exec(run.label)
    return match && Number(match[1]) === run.target_ias_kt ? Number(match[2]) : null
  }

  function rawPath(run, number = run.raw_number ?? rawNumber(run) ?? 1) {
    const speed = run.target_ias_kt
    const batch = massBatch(run.initial_mass_kg).replace(' ', '')
    if (!batch || !finite(speed) || speed <= 0 || !Number.isSafeInteger(number) || number < 1)
      throw Error('原始 TXT 缺少有效的质量、速度或趟次。')
    const pilot = run.type === '预试'
    return batch + '-FL' + Math.round(run.upper_ft / 100) + '/' + (pilot ? 'Pilot/' : '') +
      speed + '/' + (pilot ? 'Pilot-' : '') + 'IAS' + speed + '-Run' + number + '.txt'
  }

  function nextLabel(runs, speed) {
    if (!finite(speed) || speed <= 0) return ''
    const prefix = 'IAS' + speed + '-Run'
    let index = runs.filter(r => r.target_ias_kt === speed).length + 1
    const labels = new Set(runs.map(r => r.label))
    while (labels.has(prefix + index)) index++
    return prefix + index
  }

  function checklist(record, speed) {
    const unit = (n, suffix, digits = 2) => finite(n) ? n.toFixed(digits) + ' ' + suffix : '—'
    const ft = n => finite(n) ? Math.round(n).toLocaleString('zh-CN') + ' ft' : '—'
    const { result, inspection, file, segment, settings } = record
    const { start, range } = result
    const { mach, initial, observedSpeed } = inspection
    const targetIas = Core.inspectTargetIas(record.rows, record.key, file.gap, start, result.end, mach, speed, settings)
    const n1 = inspection.n1 ?? Core.inspectN1(record.rows, record.key, file.gap, start, result.end, settings)
    const massTarget = settings.expectedMassKg ?? 50800
    const massTolerance = settings.massToleranceKg ?? 500
    const massOk = finite(start?.mass) && Math.abs(start.mass - massTarget) <= massTolerance
    const fuelOk = finite(start?.fuel) && start.fuel >= 0 && (!finite(start?.mass) || start.fuel <= start.mass)
    const warnings = file.warnings.filter(w => w.line >= segment.startLine && w.line <= segment.endLine)
    const items = []
    const add = (label, ok, detail, critical = true) => items.push({ label, ok: !!ok, detail, critical })
    add('数据解析', !warnings.length, warnings.length
      ? '本片段有 ' + warnings.length + ' 条解析警告，首条在第 ' + warnings[0].line + ' 行。'
      : '第 ' + segment.startLine + ' 至 ' + segment.endLine + ' 行无解析警告。')
    add('爬升区间', result.status === 'valid', result.status === 'valid'
      ? ft(start.altitude) + ' 至 ' + ft(result.end.altitude) + '，爬升数据有效。'
      : result.notes.at(-1) || Core.statuses[result.status])
    add('调速起点', start?.method === 'speed' || start?.method === 'line',
      !start ? '未找到测量起点。' : (start.method === 'speed' ? '自动识别调速' :
        start.method === 'line' ? '手动指定' : '按高度定位，请核对调速时刻') + '，第 ' + start.left + ' 行。')
    add('恢复时间', finite(start?.wait) && start.wait >= 20,
      '调速前至少等待 20 s。' + (finite(start?.wait) ? '实际等待 ' + unit(start.wait, 's', 1) + '。' : '无法确定等待时间。'))
    add('初始 IAS', initial.ok && initial.state === 'direct',
      '要求 250 ± 5 kt。起点读数 ' + unit(initial.raw, 'kt', 1) +
      (initial.state === 'recovered' ? '，恢复用时 ' + unit(initial.seconds, 's', 1) : initial.state === 'pending' ? '，尚在恢复' : '') + '。')
    add('初始重量和油量', massOk && fuelOk,
      '起点总质量 ' + unit(start?.mass, 'kg', 1) + '，目标 ' + unit(massTarget, 'kg', 0) + ' ± ' +
      unit(massTolerance, 'kg', 0) + '。起点余油 ' + unit(start?.fuel, 'kg', 1) +
      (fuelOk ? '，读数存在且不超过总质量。' : '，读数缺失或不合理。'))
    add('稳定 IAS', finite(speed) && finite(observedSpeed) && Math.abs(observedSpeed - speed) <= 3,
      '目标 ' + unit(speed, 'kt', 0) + '，允许 ±3 kt。稳定读数 ' + unit(observedSpeed, 'kt', 1) + '。')
    add('目标 IAS 持续', targetIas.state === 'held',
      '转 Mach 前检查目标 ' + unit(speed, 'kt', 0) + '，允许 ±' +
      unit(settings.targetIasToleranceKt ?? 3, 'kt', 0) + '。' +
      (targetIas.state === 'failed' ? '发现持续偏离，最远读数 ' + unit(targetIas.worst, 'kt', 1) + '。' :
        targetIas.state === 'held' ? '未发现达到持续阈值的偏离。' : '没有足够的目标 IAS 读数。'))
    add('双发推力 N1', n1.state === 'ok',
      '起始 ' + (settings.n1GraceSeconds ?? 30) + ' s 后检查双发 N1，要求不低于 ' +
      (settings.n1MinimumPercent ?? 70) + '% 并持续核查。' +
      (n1.state === 'failed' ? '发现持续低 N1，最低约 ' + unit(n1.worst, '%', 1) + '。' :
        n1.state === 'unknown' ? '缺少双发 N1 连续读数。' : '未发现持续推力异常。'))
    const converted = mach?.state === 'selected'
    add('转 Mach', converted, machLabels[mach?.state ?? 'unknown'] +
      (mach?.line ? '，高度 ' + ft(mach.altitude) : '') + '。需有 IAS 转 Mach 后持续至少 3 s 的选速记录。')
    add('保持 M0.78', converted && mach.held && !mach.sustainedChange, !converted ? '未确认转换，无法核对保持情况。' :
      '容差 ±' + Core.machTolerance + '。' + (mach.held == null ? '实际 Mach 读数不完整。' :
        '偏差最大处 M' + mach.worstMach.toFixed(5) + '，超差 ' + mach.deviations + ' 点。') +
      (mach.selectionChanges ? '选速偏离或缺失 ' + mach.selectionChanges + ' 点' + (mach.sustainedChange ? '，持续 ≥5 s。' : '，未持续 5 s。') : ''))
    add(settings.targetNm + ' NM 截断', range?.end, range?.end ? '已按地速积分截断，平飞 ' + unit(range.levelNm, 'NM') + '。' :
      (range?.status || '缺少完整爬升记录') + (finite(range?.missingNm) ? '，还差 ' + unit(range.missingNm, 'NM') : '') + '。', false)
    const phases = [['爬升', result]]
    if (range?.end) phases.push(['全程', range])
    add('燃油积分', phases.every(([, x]) => x.flowOk), '油箱耗油减流量积分，' +
      phases.map(([name, x]) => name + (x.flowOk == null ? '缺少完整读数' : '差 ' + unit(x.fuelDelta, 'kg') + (x.flowOk ? '' : '，超限'))).join('，') +
      '。容差取 5 kg 与耗油量 2% 中的较大值。')
    return items
  }

  function snapshot(record, draft) {
    const { file, segment, key, result, inspection, settings } = record
    const { start, end, range } = result
    const { mach } = inspection
    const rows = record.rows ?? []
    const targetIas = Core.inspectTargetIas(rows, key, file.gap, start, end, mach, draft.speed, settings)
    const n1 = inspection.n1 ?? Core.inspectN1(rows, key, file.gap, start, end, settings)
    const massTarget = settings.expectedMassKg ?? 50800
    const massTolerance = settings.massToleranceKg ?? 500
    const initialMassOk = finite(start?.mass) && Math.abs(start.mass - massTarget) <= massTolerance
    const initialFuelOk = finite(start?.fuel) && start.fuel >= 0 && (!finite(start?.mass) || start.fuel <= start.mass)
    return {
      label: draft.label.trim(), batch: massBatch(start.mass), type: draft.type, note: draft.note.trim(),
      target_ias_kt: draft.speed, selected_ias_kt: inspection.selectedSpeed, stable_ias_kt: inspection.observedSpeed,
      target_mach: segment.meta.targetMach ?? 0.78, mach_state: mach.state, mach_held: mach.held,
      mach_tolerance: Core.machTolerance, sustained_selection_change: mach.sustainedChange,
      mach_deviation_count: mach.deviations, mach_worst: mach.worstMach, selection_warning_count: mach.selectionChanges,
      mach_ft: mach.altitude ?? null, mach_sim_s: mach.sim ?? null, mach_selected: mach.selected ?? null,
      altitude: key, lower_ft: settings.lower, upper_ft: settings.upper, tolerance_ft: settings.altitudeToleranceFt,
      start_method: start.method ?? 'height', wait_s: start.wait ?? null,
      start_ft: start.altitude, end_ft: end.altitude, start_sim_s: start.sim, end_sim_s: end.sim,
      initial_ias_kt: start.ias, initial_mass_kg: start.mass, initial_fuel_kg: start.fuel,
      expected_mass_kg: massTarget, mass_tolerance_kg: massTolerance, initial_mass_ok: initialMassOk,
      initial_fuel_ok: initialFuelOk, target_ias_state: targetIas.state, target_ias_worst_kt: targetIas.worst,
      n1_state: n1.state, n1_minimum_percent: n1.minimumSeen, n1_worst_percent: n1.worst,
      quality_ok: null,
      climb_duration_s: result.duration, climb_fuel_kg: result.fuelUsed, climb_nm: result.climbNm,
      kg_per_us_gal: settings.kgPerGallon, climb_integrated_kg: result.integrated,
      climb_delta_kg: result.fuelDelta, climb_flow_ok: result.flowOk,
      total_integrated_kg: range?.integrated ?? null, total_delta_kg: range?.fuelDelta ?? null,
      total_flow_ok: range?.flowOk ?? null,
      target_nm: range?.targetNm ?? null, range_status: range?.status ?? '关闭',
      reached_nm: range?.reachedNm ?? null, missing_nm: range?.missingNm ?? null,
      cutoff_sim_s: range?.end?.sim ?? null, total_duration_s: range?.duration ?? null,
      total_fuel_kg: range?.fuelUsed ?? null, source: file.name, source_hash: file.digest,
      ...(file.rawHash && { raw_sha256: file.rawHash, raw_bytes: file.size,
        segment_first: segment.startLine, segment_last: segment.endLine }),
      first_line: start.left, last_line: end.right, saved_at: new Date().toISOString(),
    }
  }

  function validate(r) {
    const positive = v => finite(v) && v > 0
    const text = v => typeof v === 'string' && v.trim()
    if (r && Object.hasOwn(r, 'raw_number') && (!Number.isSafeInteger(r.raw_number) ||
        r.raw_number < 1 || r.raw_number > 999999999)) throw Error('原件序号无效。')
    if (r && ['raw_sha256','raw_bytes','segment_first','segment_last','raw_number'].some(k => Object.hasOwn(r, k)) &&
        (!text(r.raw_sha256) || !hashPattern.test(r.raw_sha256) || !text(r.source_hash) || !hashPattern.test(r.source_hash) ||
        !text(r.source) || !positive(r.initial_mass_kg) || !Number.isSafeInteger(r.raw_bytes) || r.raw_bytes < 1 || r.raw_bytes > maxRaw ||
        !Number.isSafeInteger(r.segment_first) || !Number.isSafeInteger(r.segment_last) ||
        r.segment_first < 1 || r.segment_first > r.first_line || r.segment_last < r.last_line ||
        !positive(r.tolerance_ft) || !positive(r.kg_per_us_gal) || !positive(r.target_nm) ||
        !['speed','line','height'].includes(r.start_method))) throw Error('原始 TXT 标识、行号或测量设置不完整。')
    if (!r || !text(r.label) || !text(r.batch) || !['正式','预试'].includes(r.type) ||
        !['pressure','msl','custom'].includes(r.altitude) || !Object.hasOwn(machLabels, r.mach_state) ||
        !positive(r.target_ias_kt) || !positive(r.target_mach) || !positive(r.climb_duration_s) ||
        !finite(r.climb_fuel_kg) || r.climb_fuel_kg < 0 || !finite(r.lower_ft) || !finite(r.upper_ft) ||
        r.upper_ft <= r.lower_ft || !text(r.source_hash) || !Number.isInteger(r.first_line) ||
        !Number.isInteger(r.last_line) || r.first_line >= r.last_line ||
        (Object.hasOwn(r, 'quality_ok') && r.quality_ok !== null && r.quality_ok !== true) ||
        (r.target_nm !== null && !positive(r.target_nm)) ||
        (r.range_status === '已截断' ? !positive(r.target_nm) || !positive(r.total_duration_s) ||
          r.total_duration_s < r.climb_duration_s || !finite(r.total_fuel_kg) || r.total_fuel_kg < r.climb_fuel_kg :
          r.total_duration_s !== null || r.total_fuel_kg !== null) ||
        Object.values(r).some(v => v !== null && !finite(v) && !['string','boolean'].includes(typeof v))) {
      throw Error('实验字段或数值不完整，请核对总表。')
    }
  }

  function merge(existing, incoming) {
    const runs = [...existing]
    for (const r of incoming) {
      validate(r)
      const found = runs.find(item => sameFlight(item, r))
      if (found && JSON.stringify(found, omitNumber) === JSON.stringify(r, omitNumber)) continue
      if (found) throw Error('相同原始区间已经保存为 ' + found.label + '。请先核对已有记录。')
      if (runs.some(item => item.label === r.label)) throw Error('标签 ' + r.label + ' 已存在，请换一个。')
      runs.push(r)
    }
    return runs
  }

  function decode(text) {
    const value = JSON.parse(text.replace(/^\uFEFF/, ''))
    if (value?.format !== format || !Array.isArray(value.runs) || Object.hasOwn(value, 'files'))
      throw Error('请选择 dataReader 实验总表 JSON。')
    return merge([], value.runs)
  }

  function compare(runs, metric) {
    const groups = new Map()
    for (const run of runs) {
      if (run.type !== '正式' || (metric === 'total' && run.range_status !== '已截断')) continue
      const speed = run.target_ias_kt
      if (!groups.has(speed)) groups.set(speed, [])
      groups.get(speed).push(run)
    }
    const means = [...groups].sort(([a], [b]) => a - b).map(([speed, group]) => {
      const times = Core.stats(group.map(r => r[metric + '_duration_s']))
      const fuel = Core.stats(group.map(r => r[metric + '_fuel_kg']))
      return { speed, count: group.length, duration: times.mean, fuelUsed: fuel.mean, timeSD: times.sd, fuelSD: fuel.sd }
    })
    const frontier = Core.pareto(means)
    return { means, frontier }
  }

  const omitNumber = (key, value) => key === 'raw_number' ? undefined : value
  const api = { encode, decode, merge, condition, massBatch, suggest, nextLabel, rawPath, rawNumber, snapshot, compare, sameFlight, machLabels,
    normalize, identify, replay, checkSource, pack, unpack, maxRaw, maxArchive, checklist }
  if (typeof module === 'object') module.exports = api
  else root.DataReaderLog = api
})(globalThis)
