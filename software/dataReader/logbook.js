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
      inspection: Core.inspectClimb(samples, file.key, file.gap, result, run.target_mach ?? 0.78) }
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
  const isExcluded = type => type === '已剔除' || type === '预试'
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
    const excluded = isExcluded(run.type)
    return batch + '-FL' + Math.round(run.upper_ft / 100) + '/' + (excluded ? 'Pilot/' : '') +
      speed + '/' + (excluded ? 'Pilot-' : '') + 'IAS' + speed + '-Run' + number + '.txt'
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
    const iasTolerance = settings.targetIasToleranceKt ?? 3
    const targetMach = segment.meta.targetMach ?? 0.78
    add('稳定 IAS', finite(speed) && finite(observedSpeed) && Math.abs(observedSpeed - speed) <= iasTolerance,
      '目标 ' + unit(speed, 'kt', 0) + '，允许 ±' + unit(iasTolerance, 'kt', 0) + '。稳定读数 ' + unit(observedSpeed, 'kt', 1) + '。')
    add('目标 IAS 持续', targetIas.state === 'held',
      '转 Mach 前检查目标 ' + unit(speed, 'kt', 0) + '，允许 ±' +
      unit(iasTolerance, 'kt', 0) + '。' +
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
    const machActualDetail = mach?.held == null ? '实际 Mach 读数不完整。' :
      '实际最大偏离 M' + mach.worstMach.toFixed(5) + '（超差 ' + mach.deviations + ' 点）。'
    const machSelectionDetail = '选速容差 ±' + (Core.machSelectionTolerance ?? Core.machTolerance) + '，' +
      (mach?.selectionChanges ? '选速偏离或缺失 ' + mach.selectionChanges + ' 点' +
        (finite(mach.worstSelected) ? '（最远 M' + mach.worstSelected.toFixed(5) + '）' : '') +
        (mach.sustainedChange ? '，持续 ≥5 s。' : '，未持续 5 s。') : '未超差。')
    add('保持 M' + targetMach, converted && mach.held && !mach.sustainedChange, !converted ? '未确认转换，无法核对保持情况。' :
      '实际容差 ±' + Core.machTolerance + '，' + machActualDetail + machSelectionDetail)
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
    if (!r || !text(r.label) || !text(r.batch) || !['正式','已剔除','预试'].includes(r.type) ||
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

  function robustStats(values) {
    const valid = values.filter(finite).toSorted((a, b) => a - b)
    if (!valid.length) return { n: 0, mean: null, sd: null, min: null, max: null, median: null, mad: null, iqr: null }
    const mean = valid.reduce((sum, value) => sum + value, 0) / valid.length
    const sd = valid.length > 1 ? Math.sqrt(valid.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (valid.length - 1)) : null
    const middle = values => values.length % 2 ? values[(values.length - 1) / 2] : (values[values.length / 2 - 1] + values[values.length / 2]) / 2
    const median = middle(valid)
    const deviations = valid.map(value => Math.abs(value - median)).toSorted((a, b) => a - b)
    const quartile = fraction => {
      if (valid.length === 1) return valid[0]
      const position = (valid.length - 1) * fraction
      const lower = Math.floor(position), upper = Math.ceil(position)
      return valid[lower] + (valid[upper] - valid[lower]) * (position - lower)
    }
    return { n: valid.length, mean, sd, min: valid[0], max: valid.at(-1), median,
      mad: middle(deviations), iqr: quartile(.75) - quartile(.25) }
  }

  const repeatMetrics = [
    ['climb_duration_s', '爬升用时', 'climb'], ['climb_fuel_kg', '爬升耗油', 'climb'],
    ['total_duration_s', '统一航程用时', 'total'], ['total_fuel_kg', '统一航程耗油', 'total'],
  ]

  function fitStats(points, xFn, yFn, degree = 1) {
    const n = points.length
    if (n < degree + 2) return null
    const xs = points.map(xFn), ys = points.map(yFn)
    const x0 = xs.reduce((sum, x) => sum + x, 0) / n
    const yMean = ys.reduce((sum, y) => sum + y, 0) / n
    const size = degree + 1
    const mat = Array.from({ length: size }, () => Array(size + 1).fill(0))
    for (let i = 0; i < n; i++) {
      const z = xs[i] - x0, y = ys[i]
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) mat[r][c] += z ** (r + c)
        mat[r][size] += (z ** r) * y
      }
    }
    for (let i = 0; i < size; i++) {
      let pivot = i
      for (let k = i + 1; k < size; k++) if (Math.abs(mat[k][i]) > Math.abs(mat[pivot][i])) pivot = k
      if (Math.abs(mat[pivot][i]) < 1e-12) return null
      ;[mat[i], mat[pivot]] = [mat[pivot], mat[i]]
      for (let k = i + 1; k < size; k++) {
        const factor = mat[k][i] / mat[i][i]
        for (let j = i; j <= size; j++) mat[k][j] -= factor * mat[i][j]
      }
    }
    const coef = Array(size).fill(0)
    for (let i = size - 1; i >= 0; i--) {
      let val = mat[i][size]
      for (let j = i + 1; j < size; j++) val -= mat[i][j] * coef[j]
      coef[i] = val / mat[i][i]
    }
    const predict = x => coef.reduce((sum, c, p) => sum + c * ((x - x0) ** p), 0)
    const ssRes = points.reduce((sum, _, i) => sum + (ys[i] - predict(xs[i])) ** 2, 0)
    const ssTot = ys.reduce((sum, y) => sum + (y - yMean) ** 2, 0)
    return { x0, coef, predict, r2: ssTot > 0 ? 1 - ssRes / ssTot : null, rmse: Math.sqrt(ssRes / n) }
  }

  function insights(runs, metric) {
    const { means, frontier } = compare(runs, metric)
    const formal = runs.filter(r => r.type === '正式' && finite(r.target_ias_kt) &&
      (metric !== 'total' || r.range_status === '已截断') &&
      finite(r[metric + '_duration_s']) && finite(r[metric + '_fuel_kg']))
    if (means.length < 2) return null
    const lo = means[0], hi = means.at(-1)
    const base = means.find(m => m.speed === 300) ?? means[Math.floor(means.length / 2)]
    const meanOf = (speed, fn) => {
      const vals = formal.filter(r => r.target_ias_kt === speed).map(fn).filter(finite)
      return vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : null
    }
    const tKey = metric + '_duration_s', fKey = metric + '_fuel_kg'
    const timeFit = fitStats(formal, r => r.target_ias_kt, r => r[tKey], 1)
    const fuelFit = fitStats(formal, r => r.target_ias_kt, r => r[fKey], 2)
    const timeSpan = hi.duration - lo.duration
    const fuelSpan = hi.fuelUsed - lo.fuelUsed
    const fuelPerMin = timeSpan < 0 ? fuelSpan / (-timeSpan / 60) : null
    const lowHalf = base !== lo && base.duration < lo.duration
      ? (base.fuelUsed - lo.fuelUsed) / ((lo.duration - base.duration) / 60) : null
    const highHalf = base !== hi && hi.duration < base.duration
      ? (hi.fuelUsed - base.fuelUsed) / ((base.duration - hi.duration) / 60) : null
    const diminishingRatio = finite(lowHalf) && lowHalf > 0 && finite(highHalf) ? highHalf / lowHalf : null

    // 巡航抵消率（空客“远到顶”分解）：高速爬升多烧的油，有多少被更短的巡航尾段抵消。
    const loClimbFuel = meanOf(lo.speed, r => r.climb_fuel_kg)
    const hiClimbFuel = meanOf(hi.speed, r => r.climb_fuel_kg)
    const loTailFuel = meanOf(lo.speed, r => finite(r.total_fuel_kg) && finite(r.climb_fuel_kg) ? r.total_fuel_kg - r.climb_fuel_kg : null)
    const hiTailFuel = meanOf(hi.speed, r => finite(r.total_fuel_kg) && finite(r.climb_fuel_kg) ? r.total_fuel_kg - r.climb_fuel_kg : null)
    const extraClimbFuel = finite(hiClimbFuel) && finite(loClimbFuel) ? hiClimbFuel - loClimbFuel : null
    const savedCruiseFuel = finite(hiTailFuel) && finite(loTailFuel) ? loTailFuel - hiTailFuel : null
    const cruiseOffsetPct = finite(extraClimbFuel) && extraClimbFuel > 0 && finite(savedCruiseFuel)
      ? savedCruiseFuel / extraClimbFuel * 100 : null

    // 重复误差占比：同档平均极差 ÷ 全部速度档总跨度，用来直白判断结论有没有被噪声淹没。
    const repeatGroups = repeatAnalysis(runs).groups.filter(g => g.n >= 2)
    const avgSpread = key => {
      const vals = repeatGroups.map(g => g.metrics[key].spread).filter(finite)
      return vals.length ? vals.reduce((sum, v) => sum + v, 0) / vals.length : null
    }
    const avgSpreadTime = avgSpread(tKey), avgSpreadFuel = avgSpread(fKey)
    const errPctTime = finite(avgSpreadTime) && Math.abs(timeSpan) > 0 ? avgSpreadTime / Math.abs(timeSpan) * 100 : null
    const errPctFuel = finite(avgSpreadFuel) && Math.abs(fuelSpan) > 0 ? avgSpreadFuel / Math.abs(fuelSpan) * 100 : null

    // 爬升距离、平均爬升率（高度差 ÷ 用时）、转 Mach 高度、每海里耗油（ICAO 1/SAR）。
    const loClimbNm = meanOf(lo.speed, r => r.climb_nm)
    const hiClimbNm = meanOf(hi.speed, r => r.climb_nm)
    const loRoc = meanOf(lo.speed, r => finite(r.end_ft) && finite(r.start_ft) && r.climb_duration_s > 0
      ? (r.end_ft - r.start_ft) / (r.climb_duration_s / 60) : null)
    const hiRoc = meanOf(hi.speed, r => finite(r.end_ft) && finite(r.start_ft) && r.climb_duration_s > 0
      ? (r.end_ft - r.start_ft) / (r.climb_duration_s / 60) : null)
    const loMachFt = meanOf(lo.speed, r => r.mach_ft)
    const hiMachFt = meanOf(hi.speed, r => r.mach_ft)
    const machDrop = finite(loMachFt) && finite(hiMachFt) ? loMachFt - hiMachFt : null
    const loClimbKgPerNm = meanOf(lo.speed, r => r.climb_nm > 0 ? r.climb_fuel_kg / r.climb_nm : null)
    const hiClimbKgPerNm = meanOf(hi.speed, r => r.climb_nm > 0 ? r.climb_fuel_kg / r.climb_nm : null)
    const cruiseKgPerNm = meanOf(hi.speed, r => finite(r.total_fuel_kg) && finite(r.climb_fuel_kg) && finite(r.target_nm) && r.target_nm > r.climb_nm
      ? (r.total_fuel_kg - r.climb_fuel_kg) / (r.target_nm - r.climb_nm) : null)

    return { lo, hi, base, timeSpan, fuelSpan, fuelPerMin, lowHalf, highHalf, diminishingRatio,
      extraClimbFuel, savedCruiseFuel, cruiseOffsetPct,
      avgSpreadTime, avgSpreadFuel, errPctTime, errPctFuel,
      loClimbNm, hiClimbNm, loRoc, hiRoc, loMachFt, hiMachFt, machDrop,
      loClimbKgPerNm, hiClimbKgPerNm, cruiseKgPerNm,
      timeFit, fuelFit, frontier }
  }

  // 分口径阈值：固定翼仿真的纯爬升受俯仰/A-THR 瞬态影响较大（参考实飞/FSTD 爬升率 ±5%），
  // 100 NM 全程经巡航段积分平滑后噪声显著更低，因此收紧到 1.0%（极差）检出异常锁速。
  const repeatThresholds = {
    climb_duration_s: { spreadPct: 3.0, outlierFloorPct: 1.5 },
    climb_fuel_kg: { spreadPct: 2.5, outlierFloorPct: 1.5 },
    total_duration_s: { spreadPct: 1.0, outlierFloorPct: 0.5 },
    total_fuel_kg: { spreadPct: 1.0, outlierFloorPct: 0.5 },
  }

  function repeatAnalysis(runs) {
    const eligible = runs.filter(run => run.type === '正式' && finite(run.target_ias_kt))
    const groups = new Map()
    for (const run of eligible) {
      if (!groups.has(run.target_ias_kt)) groups.set(run.target_ias_kt, [])
      groups.get(run.target_ias_kt).push(run)
    }
    const relative = (value, mean) => finite(value) && finite(mean) && mean !== 0 ? Math.abs(value - mean) / Math.abs(mean) * 100 : null
    const result = [...groups].sort(([a], [b]) => a - b).map(([speed, records]) => {
      const metrics = Object.fromEntries(repeatMetrics.map(([key, label, scope]) => {
        const rule = repeatThresholds[key]
        const source = scope === 'total' ? records.filter(run => run.range_status === '已截断') : records
        const stats = robustStats(source.map(run => run[key]))
        const differences = source.map(run => ({ label: run.label, value: finite(run[key]) ? run[key] : null,
          absolute: finite(run[key]) && finite(stats.mean) ? Math.abs(run[key] - stats.mean) : null,
          percent: relative(run[key], stats.mean) }))
        const spread = finite(stats.min) && finite(stats.max) ? stats.max - stats.min : null
        const spreadPercent = relative(stats.max, stats.mean) != null && finite(stats.min) ?
          Math.abs(stats.max - stats.min) / Math.abs(stats.mean || 1) * 100 : null
        const large = stats.n >= 2 && finite(spreadPercent) && spreadPercent >= rule.spreadPct
        const magnitudeReasonable = stats.n < 2 || (stats.min > 0 && stats.max / stats.min <= 10)
        // n ≥ 3 时用 MAD × 3 与 IQR × 1.5 检出离群点，按阶段设置下限，避免正常 A/THR 微差误报。
        const outlierThreshold = stats.n >= 3 ? Math.max((stats.mad ?? 0) * 3, (stats.iqr ?? 0) * 1.5, Math.abs(stats.mean ?? 0) * (rule.outlierFloorPct / 100)) : null
        const outliers = outlierThreshold > 0 ? differences.filter(item => finite(item.value) && Math.abs(item.value - stats.median) > outlierThreshold).map(item => item.label) : []
        return [key, { key, label, scope, stats, differences, spread, spreadPercent, thresholdPct: rule.spreadPct, large, magnitudeReasonable, outliers }]
      }))
      const warnings = Object.values(metrics).filter(metric => metric.large).map(metric =>
        metric.label + '重复极差 ' + (finite(metric.spread) ? metric.spread.toFixed(2) : '—') +
        '（' + (finite(metric.spreadPercent) ? metric.spreadPercent.toFixed(1) : '—') + '%），超过 ' + metric.thresholdPct.toFixed(1) + '% 阈值，请复核。')
      if (records.length === 1) warnings.push(speed + ' KIAS 样本数不足，无法判断重复性。')
      for (const metric of Object.values(metrics).filter(metric => metric.outliers.length))
        warnings.push(metric.label + '离群提示：' + metric.outliers.join('、') + '。')
      for (const metric of Object.values(metrics).filter(metric => !metric.magnitudeReasonable))
        warnings.push(metric.label + '数值数量级差异较大，请复核。')
      return { speed, records, n: records.length, metrics, warnings, hasLargeDifference: warnings.length > 0 }
    })
    return { groups: result, formalCount: eligible.length, metrics: repeatMetrics }
  }

  function trendAnalysis(runs) {
    const formal = runs.filter(run => run.type === '正式' && finite(run.target_ias_kt))
    const speedCounts = new Map()
    for (const run of formal) speedCounts.set(run.target_ias_kt, (speedCounts.get(run.target_ias_kt) ?? 0) + 1)
    const output = []
    const fit = (rows, key) => {
      const points = rows.filter(run => finite(run[key]))
      if (points.length < 4 || new Set(points.map(run => run.target_ias_kt)).size < 3) return null
      const xMean = points.reduce((sum, run) => sum + run.target_ias_kt, 0) / points.length
      const yMean = points.reduce((sum, run) => sum + run[key], 0) / points.length
      const denominator = points.reduce((sum, run) => sum + (run.target_ias_kt - xMean) ** 2, 0)
      if (!denominator) return null
      const slope = points.reduce((sum, run) => sum + (run.target_ias_kt - xMean) * (run[key] - yMean), 0) / denominator
      const intercept = yMean - slope * xMean
      const residuals = points.map(run => ({ run, predicted: intercept + slope * run.target_ias_kt, residual: run[key] - (intercept + slope * run.target_ias_kt) }))
      const scale = robustStats(residuals.map(item => item.residual))
      // 用稳健残差尺度（MAD × 3 / IQR × 1.5），避免离群点本身拉高 SD 导致漏报；下限为均值 1.5%。
      const threshold = Math.max(Math.abs(yMean) * .015, (scale.mad ?? 0) * 3, (scale.iqr ?? 0) * 1.5)
      return { key, count: points.length, speedCount: new Set(points.map(run => run.target_ias_kt)).size,
        slope, residuals, threshold, warnings: residuals.filter(item => Math.abs(item.residual) > threshold).map(item => ({
          label: item.run.label, speed: item.run.target_ias_kt, residual: item.residual,
          text: '偏离趋势线 ' + (item.residual > 0 ? '+' : '') + item.residual.toFixed(2) + '，与其他速度档的趋势不一致。' +
            (speedCounts.get(item.run.target_ias_kt) === 2 && item.run.target_ias_kt === 310 ? ' 310 KIAS 当前只有两次实验，这条趋势提示只能作为辅助证据。' : '')
        })) }
    }
    for (const [key, label] of [['climb_duration_s', '爬升用时'], ['climb_fuel_kg', '爬升耗油']]) {
      const fitResult = fit(formal, key)
      if (fitResult) output.push({ ...fitResult, label })
    }
    return { count: formal.length, speedCount: new Set(formal.map(run => run.target_ias_kt)).size, metrics: output,
      warnings: output.flatMap(metric => metric.warnings.map(warning => ({ ...warning, metric: metric.label }))) }
  }

  const omitNumber = (key, value) => key === 'raw_number' ? undefined : value
  const api = { encode, decode, merge, condition, massBatch, suggest, nextLabel, rawPath, rawNumber, snapshot, compare, insights, repeatThresholds, repeatAnalysis, trendAnalysis, sameFlight, machLabels, isExcluded,
    normalize, identify, replay, checkSource, pack, unpack, maxRaw, maxArchive, checklist }
  if (typeof module === 'object') module.exports = api
  else root.DataReaderLog = api
})(globalThis)
