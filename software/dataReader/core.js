(function (root) {
  'use strict'

  const Fields = typeof module === 'object' ? require('./fields.js') : root.DataReaderFields
  const statuses = {
    valid: '有效', incomplete: '不完整', missing_data: '数据缺失', time_reset: '时间倒退',
    large_gap: '采样间隔过大', altitude_boundary_missing: '缺少高度边界',
    inconsistent_fuel: '燃油数据不一致', manually_excluded: '手动排除',
  }
  const defaults = { lower: 10000, upper: 35000, altitude: 'auto', altitudeToleranceFt: 100, acceptMsl: false,
    expectedMassKg: 50800, massToleranceKg: 500, n1MinimumPercent: 70, n1SustainedSeconds: 5,
    targetIasToleranceKt: 3, targetIasSustainedSeconds: 5, n1GraceSeconds: 30, kgPerGallon: null,
    fixedDistance: true, targetNm: 100, gapSeconds: null, fuelToleranceKg: 5, fuelTolerancePercent: 2 }
  const finite = Number.isFinite
  // 300 KIAS 预试约 6.797 lb/US gal。固定同一系数，不按待核对趟次反推。
  const trialSettings = { ...defaults, kgPerGallon: 6.8 * 0.45359237 }
  // 实际 Mach 容差 ±0.0055（兼容转换轻微过冲），选速容差 ±0.003：
  // 放过 280/290/310-Run2 的轻微锁偏，只拦住 0.783+ 明显偏离目标的情况。
  const machTolerance = 0.0055
  const machSelectionTolerance = 0.003
  // 高度在 10 s 内变化超过 max(1500 ft, 250 ft/s × 间隔) 视为跳变或换了位置。
  const JUMP_FT = 1500
  const JUMP_FT_PER_S = 250
  // 连续记录中高度回落超过这个值，认为爬升重新开始计。
  const CLIMB_RESTART_DROP_FT = 300
  // 跳值判定要求前后两条都靠近原高度。
  const SPIKE_TOLERANCE_FT = 500
  const valuePattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
  const number = token => valuePattern.test(token) && finite(Number(token)) ? Number(token) : null
  const rowCells = line => line.replace(/\|\s*$/, '').split('|').map(cell => cell.trim())

  function parse(text, name = 'data.txt', size = new TextEncoder().encode(text).length) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)
    if (lines.at(-1) === '') lines.pop()
    const file = { name, size, lineCount: lines.length, columns: [], blocks: [], rows: [], warnings: [], parsedAt: new Date().toISOString() }
    const columns = new Map()
    let block
    let pendingBlock = false
    let dataset = null
    for (const [index, raw] of lines.entries()) {
      const line = index + 1
      const trimmed = raw.trim()
      const warn = message => file.warnings.push({ line, raw, message })
      if (!trimmed) continue
      if (/^(?:[#;]|\/\/)/.test(trimmed)) {
        if (/^(?:[#;]|\/\/)\s*(?:x-plane\s+data\s+output|new\s+(?:flight|block))\b/i.test(trimmed)) pendingBlock = true
        continue
      }
      const marker = trimmed.match(/^(?:(?:data\s*set|group|block)\s*[:#]?\s*#?(\d+)\b|(?:x-plane\b|data\s+output\b|new\s+(?:flight|block)\b))/i)
      if (marker && !trimmed.includes('|')) {
        dataset = marker[1] ?? null
        pendingBlock = true
        continue
      }
      const cells = rowCells(trimmed)
      const names = cells.filter(cell => /^[^,|]+,[^,|]*[A-Za-z°%][^,|]*$/.test(cell))
      if (cells.length > 1 && names.length > 0 && names.length >= cells.length / 2) {
        const counts = new Map()
        block = { line, dataset, newOutput: pendingBlock, columns: cells.map((cell, columnIndex) => {
          const fieldName = cell || `（无名列 ${columnIndex + 1}）`
          const occurrence = (counts.get(fieldName) ?? 0) + 1
          counts.set(fieldName, occurrence)
          const id = JSON.stringify([fieldName, occurrence])
          const column = { id, name: fieldName, occurrence }
          columns.set(id, column)
          return column
        }) }
        file.blocks.push(block)
        pendingBlock = false
        continue
      }
      if (!block) {
        warn('标题之前的行无法解析')
        continue
      }
      if (pendingBlock) {
        block = { ...block, line, dataset, newOutput: true }
        file.blocks.push(block)
        pendingBlock = false
      }
      if (!trimmed.includes('|') || cells.length !== block.columns.length) {
        warn(`列数或分隔符不符（预期 ${block.columns.length} 列，读取 ${cells.length} 列）`)
        continue
      }
      const values = cells.map(number)
      const invalid = cells.flatMap((cell, cellIndex) =>
        cell && values[cellIndex] === null ? [block.columns[cellIndex].name] : [])
      const warnings = []
      if (invalid.length) warnings.push(`非数值字段：${invalid.join('、')}`)
      if (values.every(value => value === null)) warnings.push('此行没有可用的数值')
      for (const warning of warnings) warn(warning)
      const newOutput = block.newOutput && file.rows.at(-1)?.block !== file.blocks.length - 1
      file.rows.push({ line, block: file.blocks.length - 1, newOutput, cells: values, rawCells: cells, raw, warnings })
    }
    file.columns = [...columns.values()]
    if (!file.rows.some(row => row.cells.some(finite))) {
      file.warnings.push({ line: null, raw: '', message: '未识别出可用数据。请提供原始表头及几行样本，或检查分隔符。' })
    }
    return file
  }

  const median = values => {
    const ordered = values.toSorted((a, b) => a - b)
    const middle = Math.floor(ordered.length / 2)
    return ordered.length ? (ordered[middle] + ordered[Math.floor((ordered.length - 1) / 2)]) / 2 : null
  }
  const elapsed = (previous, next, key = 'sim') => finite(previous[key]) && finite(next[key]) ? next[key] - previous[key] : null
  const altitudeKey = (mapping, settings) => settings.altitude === 'auto'
    ? (mapping.pressure.column ? 'pressure' : mapping.msl.column ? 'msl' : 'custom')
    : settings.altitude
  const timelineDelta = (a, b) => elapsed(a, b) ?? elapsed(a, b, 'clock')
  const edgeGap = (a, b, threshold) => timelineDelta(a, b) > threshold
  const edgeReset = (a, b) => timelineDelta(a, b) < -0.1
  const flightRestart = (a, b) => a.flight >= 30 && finite(b.flight) && b.flight >= 0 && b.flight <= 2
  const outputChanged = (a, b) => a.block !== b.block && (b.newOutput ?? true)
  const abruptChange = (a, b, key) => finite(a[key]) && finite(b[key]) &&
    Math.abs(a[key] - b[key]) > Math.max(JUMP_FT, JUMP_FT_PER_S * Math.max(0, timelineDelta(a, b) ?? 0))
  const altitudeReset = (a, b, key) => !a.altitudeSpike && !b.altitudeSpike && abruptChange(a, b, key)
  const discontinuity = (a, b, key, gap) => outputChanged(a, b) || edgeGap(a, b, gap) ||
    edgeReset(a, b) || flightRestart(a, b) || altitudeReset(a, b, key)

  function markHeightSpikes(rows, key) {
    return rows.map((row, index) => {
      const previous = rows[index - 1]
      const next = rows[index + 1]
      if (!previous || !next || outputChanged(previous, row) || outputChanged(row, next)) return row
      const before = timelineDelta(previous, row)
      const after = timelineDelta(row, next)
      if (!(before > 0 && before <= 10 && after > 0 && after <= 10)) return row
      if (abruptChange(previous, row, key) && abruptChange(row, next, key) &&
        Math.abs(next[key] - previous[key]) <= SPIKE_TOLERANCE_FT)
        return { ...row, altitudeSpike: true }
      return row
    })
  }

  function gapThreshold(rows, settings) {
    if (finite(settings.gapSeconds)) return settings.gapSeconds
    const intervals = []
    for (let index = 1; index < rows.length; index++) {
      const a = rows[index - 1]
      const b = rows[index]
      const delta = timelineDelta(a, b)
      if (!outputChanged(a, b) && delta > 0) intervals.push(delta)
    }
    return Math.max(15, (median(intervals) ?? 1) * 12)
  }

  function detectSegments(rows, key, gap) {
    if (!rows.length) return []
    const segments = []
    let start = 0
    let reasons = ['文件开始']
    for (let end = 1; end <= rows.length; end++) {
      const previous = rows[end - 1]
      const next = rows[end]
      const signals = []
      if (next) {
        if (Boolean(previous.altitudeSpike) !== Boolean(next.altitudeSpike))
          signals.push(next.altitudeSpike ? '单独的高度跳值' : '高度回到原范围')
        if (outputChanged(previous, next)) signals.push('文件标记了新的记录')
        if (edgeReset(previous, next) || flightRestart(previous, next)) signals.push('飞行时间重新开始')
        if (edgeGap(previous, next, gap)) signals.push('飞行记录中断较久')
        if (altitudeReset(previous, next, key)) signals.push('高度突然跳到另一处')
      }
      if (!next || signals.length) {
        segments.push({ startLine: rows[start].line, endLine: previous.line, reasons })
        start = end
        reasons = signals
      }
    }
    return segments
  }

  function flightProfile(rows, key) {
    let min = null
    let max = null
    let peakRise = 0
    let climbSeconds = 0
    let continuousSeconds = 0
    let low = null
    let high = null
    let previous = null
    let duration = 0
    let hasTime = false
    for (const [index, row] of rows.entries()) {
      const step = index ? timelineDelta(rows[index - 1], row) : null
      if (finite(step) && step >= 0) {
        duration += step
        hasTime = true
      }
      if (!finite(row[key]) || row.altitudeSpike) continue
      const height = row[key]
      min = min === null ? height : Math.min(min, height)
      max = max === null ? height : Math.max(max, height)
      if (!previous || outputChanged(previous, row) || edgeReset(previous, row) || flightRestart(previous, row) ||
        altitudeReset(previous, row, key) || height < high - CLIMB_RESTART_DROP_FT) {
        low = height
        high = height
        continuousSeconds = 0
      } else {
        low = Math.min(low, height)
        high = Math.max(high, height)
        if (height > previous[key] + 0.5 && step > 0) continuousSeconds += step
        if (high - low >= peakRise) {
          peakRise = high - low
          climbSeconds = continuousSeconds
        }
      }
      previous = row
    }
    return { min, max, peakRise, climbSeconds, duration: hasTime ? duration : null }
  }

  function recommend(records) {
    if (!records.length) return null
    const eligible = records.filter(record => record.status !== 'manually_excluded' && record.rows.length > 1 &&
      record.info.spikes !== record.rows.length)
    const ranked = (eligible.length ? eligible : records).map(record => {
      const { peakRise, climbSeconds, duration } = record.info.profile
      const complete = Boolean(record.result.start && record.result.end && finite(record.result.duration))
      const climbs = peakRise >= 300 && (climbSeconds >= 5 || peakRise >= 1000)
      const started = Boolean(record.result.start)
      const cutoff = Boolean(record.result.range?.end)
      const planned = Number(record.result.start?.method === 'speed') +
        Number(record.inspection?.mach?.held === true) + Number(finite(record.inspection?.selectedSpeed))
      return { record, complete, started, climbs, peakRise, climbSeconds, cutoff, planned, duration: duration ?? 0 }
    }).sort((a, b) => Number(b.record.status === 'valid') - Number(a.record.status === 'valid') ||
      Number(b.complete) - Number(a.complete) || Number(b.cutoff) - Number(a.cutoff) ||
      Number(b.started) - Number(a.started) || Number(b.climbs) - Number(a.climbs) || b.planned - a.planned ||
      (a.climbs && b.climbs ? b.peakRise - a.peakRise || b.climbSeconds - a.climbSeconds : 0) ||
      b.duration - a.duration || b.record.rows.length - a.record.rows.length)
    const { record, complete, started, climbs } = ranked[0]
    const reason = complete ? '覆盖设定的起点和终点高度' : started ? '已识别爬升起点' : climbs ? '这一段有明显的持续上升' :
      '暂未发现持续上升，先看记录最长的一段'
    return { record, reason }
  }

  function exclusionReason(record, preferred, fileRecords = [preferred]) {
    if (record.info.count && record.info.spikes === record.info.count)
      return '高度突然跳变，紧接着又恢复到附近高度。建议排除这段，再用其余片段分析。'
    if (preferred && preferred.file === record.file && record.segment.endLine < preferred.segment.startLine &&
      preferred.info.profile.peakRise >= 1000 && fileRecords.some(candidate =>
        candidate.segment.startLine > record.segment.endLine && candidate.segment.startLine <= preferred.segment.startLine &&
        candidate.segment.reasons.some(reason => ['文件标记了新的记录', '飞行时间重新开始', '高度突然跳到另一处'].includes(reason))) &&
      record.rows.length > 1 && record.rows.every(row => finite(row.ias) && row.ias < 20) &&
      finite(record.info.profile.min) && record.info.profile.max - record.info.profile.min < 100)
      return '这段在飞行切换之前，飞机几乎静止且高度基本没变，可能是载入实验前的等待记录。'
    return ''
  }

  const diagnosticFields = ['sim', 'fuel', 'mass', 'ias', 'tas', 'mach', 'vvi', 'flow']
  function describe(rows, key, gap) {
    let reset = false
    let largeGap = false
    let maxGap = null
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1]
      const b = rows[i]
      const dt = elapsed(a, b)
      if (finite(dt) && dt >= 0) maxGap = Math.max(maxGap ?? 0, dt)
      reset ||= edgeReset(a, b) || flightRestart(a, b) || dt < 0
      largeGap ||= edgeGap(a, b, gap)
    }
    const missing = rows.filter(row => [...diagnosticFields, key].some(field => !finite(row[field]))).length
    return { first: rows[0], last: rows.at(-1), count: rows.length, reset, largeGap, maxGap, missing,
      spikes: rows.filter(row => row.altitudeSpike).length, profile: flightProfile(rows, key) }
  }

  const endpointFields = ['sim', 'clock', 'fuel', 'mass', 'ias', 'tas', 'gs', 'mach', 'vvi', 'flow', 'ff1', 'ff2']
  function crossing(rows, key, target, gap, minIndex = 1) {
    for (let right = minIndex; right < rows.length; right++) {
      const a = rows[right - 1]
      const b = rows[right]
      if (!finite(a[key]) || !finite(b[key]) || !(a[key] < target && target <= b[key])) continue
      if (discontinuity(a, b, key, gap) || !(elapsed(a, b) > 0)) continue
      const fraction = (target - a[key]) / (b[key] - a[key])
      const values = Object.fromEntries(endpointFields.map(field => [
        field, finite(a[field]) && finite(b[field]) ? a[field] + (b[field] - a[field]) * fraction : null,
      ]))
      return { ...values, altitude: target, left: a.line, right: b.line, index: right, fraction }
    }
    return null
  }

  function measured(row, key, index) {
    const values = Object.fromEntries(endpointFields.map(field => [field, row[field]]))
    return { ...values, altitude: row[key], index, left: row.line, right: row.line, fraction: 0 }
  }

  // 选速从 250 开始变化，保留旋钮经过中间值的时间。只在起点容差带内寻找。
  function speedChange(data, key, settings, gap) {
    if (settings.lower !== 10000) return null
    const nearStart = row => finite(row.sim) && finite(row[key]) &&
      Math.abs(row[key] - settings.lower) <= (settings.altitudeToleranceFt ?? defaults.altitudeToleranceFt)
    let entered = null, stable = null
    for (let i = 0; i < data.length; i++) {
      const row = data[i], prev = data[i - 1]
      if (!nearStart(row) || (prev && discontinuity(prev, row, key, gap))) {
        entered = stable = null
        continue
      }
      entered ??= row
      if (row.setSpeed > 250.5 && row.setSpeed <= 340 && stable &&
          row.sim - stable.sim >= 2 && Math.abs(row.ias - 250) <= 5) {
        // 忽略单点跳变和很快回到 250 的误操作。
        for (let j = i + 1; j < data.length; j++) {
          const next = data[j]
          if (!(next.setSpeed > 250.5 && next.setSpeed <= 340) || !finite(next.sim) ||
              discontinuity(data[j - 1], next, key, gap)) break
          if (next.setSpeed >= 260 && next.sim - row.sim >= 5) {
            return { ...measured(row, key, i), method: 'speed', wait: row.sim - entered.sim }
          }
          if (next.sim - row.sim > 30) break
        }
      }
      if (Math.abs(row.setSpeed - 250) <= 0.5 && Math.abs(row.ias - 250) <= 5) stable ??= row
      else stable = null
    }
    return null
  }

  function boundaries(data, key, settings, gap) {
    const { lower, upper, altitudeToleranceFt = defaults.altitudeToleranceFt } = settings
    const tolerance = Math.min(altitudeToleranceFt, (upper - lower) / 2)
    const first = data.findIndex(r => finite(r[key]) && finite(r.sim))
    let start
    if (settings.startMode === 'line') {
      const i = data.findIndex(r => r.line === settings.startLine && finite(r.sim) && finite(r[key]) &&
        Math.abs(r[key] - lower) <= tolerance)
      if (i < 0) return { start: null, end: null }
      start = { ...measured(data[i], key, i), method: 'line' }
    } else if (settings.startMode !== 'height') start = speedChange(data, key, settings, gap)
    start ??= crossing(data, key, lower, gap)
    if (!start && first >= 0 && data[first][key] >= lower && data[first][key] <= lower + tolerance) {
      for (let i = first + 1; i < data.length; i++) {
        const a = data[i - 1], b = data[i]
        if (!finite(b[key]) || !finite(b.sim) || discontinuity(a, b, key, gap) ||
            b.sim < a.sim || b[key] < lower) break
        if (b[key] > data[first][key] && b.sim > data[first].sim) {
          start = measured(data[first], key, first)
          break
        }
      }
    }
    if (!start) return { start, end: null }
    let end = crossing(data, key, upper, gap, Math.max(1, start.index))
    if (!end) {
      // 未上穿时只接受从下方爬到容差带的最高实测点，不能从下降段补齐。
      for (let i = start.index + 1; i < data.length; i++) {
        const row = data[i]
        if (discontinuity(data[i - 1], row, key, gap) || !finite(row.sim) ||
            row.sim < data[i - 1].sim || !finite(row[key])) break
        const fallbackTolerance = Math.min(50, tolerance)
        if (finite(row[key]) && row[key] >= upper - fallbackTolerance && row[key] <= upper &&
            row[key] > (end?.altitude ?? start.altitude) && row.sim > start.sim &&
            finite(data[i - 1][key]) && data[i - 1][key] < row[key] &&
            row.sim > data[i - 1].sim) end = measured(row, key, i)
      }
    }
    // 如果飞机进入 FL350 容差带后长时间改平，先锁定进入容差带的上升点，
    // 防止几分钟后从 34,999 ft 波动到 35,001 ft 才被当作到顶。
    const holdSeconds = 5
    const holdBand = Math.min(10, tolerance)
    for (let i = start.index + 1; i < data.length; i++) {
      const previous = data[i - 1], row = data[i]
      if (discontinuity(previous, row, key, gap) || !finite(row.sim) || !finite(row[key]) ||
          row.sim <= previous.sim || row[key] < upper - holdBand) continue
      if (row[key] > upper) continue
      let held = row
      for (let j = i + 1; j < data.length; j++) {
        const next = data[j]
        if (discontinuity(data[j - 1], next, key, gap) || !finite(next.sim) || !finite(next[key]) ||
            next.sim <= held.sim || next[key] > upper + tolerance) break
        held = next
        if (held.sim - row.sim >= holdSeconds && held[key] <= upper) {
          end = measured(row, key, i)
          break
        }
      }
      if (end?.left === row.line && end?.right === row.line) break
    }
    return { start, end }
  }

  function initialSpeed(data, key, start, gap) {
    const raw = start?.ias
    const near = value => finite(value) && Math.abs(value - 250) <= 5
    const initial = { raw, value: raw, ok: finite(raw) ? near(raw) : null, state: 'direct' }
    if (!start || !finite(raw) || raw < 0 || raw > 30 || Math.abs(start.altitude - 10000) > 500) return initial
    // Saved Situation 载入时 IAS 有短暂恢复期。只调整速度检查，保留测量起点。
    let previous = raw
    let rising = false
    let candidate = null
    for (let i = start.index; i < data.length; i++) {
      const row = data[i]
      const seconds = elapsed(start, row)
      if (!finite(seconds) || seconds < 0 || seconds > 30 || !finite(row[key]) ||
          row[key] - start.altitude > 1000 || row[key] < start.altitude - 50 ||
          (i > start.index && discontinuity(data[i - 1], row, key, gap))) return initial
      if (!finite(row.ias)) continue
      if (row.ias < previous - 15 || row.ias > 255) return initial
      if (seconds <= 10 && row.ias >= 100) rising = true
      previous = row.ias
      if (near(row.ias) && rising) {
        candidate ??= row
        if (elapsed(candidate, row) >= 0.5) return { raw, state: 'recovered', ok: true,
          value: candidate.ias, altitude: candidate[key], seconds: elapsed(start, candidate), line: candidate.line }
      } else candidate = null
    }
    return rising ? { raw, state: 'pending', value: previous, ok: null } : initial
  }

  function inspectMach(data, key, gap, start, end, range, targetMach = 0.78) {
    const last = range?.end?.sim ?? end?.sim ?? data.at(-1)?.sim
    let sawIas = false, candidate = null, candidateIndex = null, transition = null, plateau = null, inferred = null
    let missing = false, measuredMach = false, setMissing = false
    let maxDeviation = null, worstMach = null, deviations = 0, selectionChanges = 0
    let maxSelectedDeviation = null, worstSelected = null
    let changedAt = null, sustainedChange = false
    const checkSample = sample => {
      const selectedMach = sample.setSpeed >= 0.4 && sample.setSpeed < 1
      const near = finite(sample.mach) && Math.abs(sample.mach - targetMach) <= machTolerance + 1e-9
      if (!finite(sample.mach)) missing = true
      else {
        measuredMach = true
        const deviation = Math.abs(sample.mach - targetMach)
        if (maxDeviation === null || deviation > maxDeviation) {
          maxDeviation = deviation
          worstMach = sample.mach
        }
        if (!near) deviations++
      }
      if (!selectedMach || Math.abs(sample.setSpeed - targetMach) > machSelectionTolerance + 1e-9) {
        selectionChanges++
        if (selectedMach) {
          const selDev = Math.abs(sample.setSpeed - targetMach)
          if (maxSelectedDeviation === null || selDev > maxSelectedDeviation) {
            maxSelectedDeviation = selDev
            worstSelected = sample.setSpeed
          }
        }
        changedAt ??= sample.sim
        if (sample.sim - changedAt >= 5) sustainedChange = true
      } else changedAt = null
    }
    for (let i = start.index; i < data.length; i++) {
      const row = data[i]
      if (!finite(row.sim) || row.sim > last || (i > start.index && discontinuity(data[i - 1], row, key, gap))) break
      const selectedIAS = row.setSpeed >= 260 && row.setSpeed <= 340
      const selectedMach = row.setSpeed >= 0.4 && row.setSpeed < 1
      const near = finite(row.mach) && Math.abs(row.mach - targetMach) <= machTolerance + 1e-9
      if (!end || row.sim <= end.sim) {
        sawIas ||= selectedIAS
        if (sawIas && !selectedIAS && !selectedMach) setMissing = true
        if (sawIas && selectedMach) {
          if (!candidate) {
            candidate = row
            candidateIndex = i
          }
          if (row.sim - candidate.sim >= 3 && !transition) {
            transition = candidate
            // 补查确认转 Mach 之前的候选行，避免漏掉前 3 秒的超差与选速偏离。
            for (let j = candidateIndex; j < i; j++) checkSample(data[j])
          }
        } else {
          candidate = null
          candidateIndex = null
        }
        if (near && row[key] >= 20000 && finite(row.ias)) {
          plateau ??= row
          if (row.sim - plateau.sim >= 20 && row[key] - plateau[key] >= 300 &&
              plateau.ias - row.ias >= 3) inferred ??= plateau
        } else plateau = null
      }
      if (transition) checkSample(row)
    }
    // 固定航程通常落在两个采样点之间，必须把最后的插值点纳入 Mach 核查。
    const cutoff = range?.end
    const cutoffAlreadySampled = cutoff?.fraction >= 1 - 1e-9 ||
      data.some(row => row.line === cutoff?.right && finite(row.sim) && Math.abs(row.sim - cutoff?.sim) < 1e-9)
    if (transition && cutoff && !cutoffAlreadySampled && finite(cutoff.sim) && cutoff.sim > last - 1e-9) {
      checkSample(cutoff)
    }
    const point = transition ?? inferred
    const state = transition ? 'selected' : inferred ? 'inferred' :
      sawIas && end && !setMissing ? 'absent' : 'unknown'
    return { state, sim: point?.sim, altitude: point?.[key], line: point?.line,
      selected: transition?.setSpeed, actual: point?.mach, target: targetMach,
      deviations, selectionChanges, sustainedChange, worstMach, worstSelected,
      held: !transition ? null : deviations ? false : missing || !measuredMach ? null : true }
  }

  function inspectTargetIas(data, key, gap, start, end, mach, target, settings = defaults) {
    if (!start || !finite(target)) return { state: 'unknown', deviations: 0, sustained: false, worst: null }
    const stop = mach?.sim ?? end?.sim ?? data.at(-1)?.sim
    const tolerance = settings.targetIasToleranceKt ?? defaults.targetIasToleranceKt
    const sustainedSeconds = settings.targetIasSustainedSeconds ?? defaults.targetIasSustainedSeconds
    let firstTarget = null, badStart = null, badSeconds = 0, maxBadSeconds = 0, deviations = 0, worst = null
    for (let i = start.index; i < data.length; i++) {
      const row = data[i], previous = data[i - 1]
      if (!finite(row.sim) || row.sim > stop || (previous && discontinuity(previous, row, key, gap))) break
      if (!finite(row.ias)) continue
      if (Math.abs(row.ias - target) <= tolerance) {
        firstTarget ??= row
        badStart = null
        badSeconds = 0
        continue
      }
      if (!firstTarget || row.sim < firstTarget.sim) continue
      deviations++
      worst = worst === null || Math.abs(row.ias - target) > Math.abs(worst - target) ? row.ias : worst
      badStart ??= row
      badSeconds = row.sim - badStart.sim
      maxBadSeconds = Math.max(maxBadSeconds, badSeconds)
    }
    return { state: firstTarget ? (maxBadSeconds >= sustainedSeconds ? 'failed' : 'held') : 'unknown',
      deviations, sustained: maxBadSeconds >= sustainedSeconds, worst, firstTarget: firstTarget?.sim ?? null,
      lastBadSeconds: badSeconds, maxBadSeconds }
  }

  function inspectN1(data, key, gap, start, end, settings = defaults) {
    const stop = end?.sim ?? data.at(-1)?.sim
    const minimum = settings.n1MinimumPercent ?? defaults.n1MinimumPercent
    const sustainedSeconds = settings.n1SustainedSeconds ?? defaults.n1SustainedSeconds
    const grace = settings.n1GraceSeconds ?? defaults.n1GraceSeconds
    let badStart = null, badSeconds = 0, minimumSeen = null, worst = null, missing = false, first = null
    for (let i = start?.index ?? 0; i < data.length; i++) {
      const row = data[i], previous = data[i - 1]
      if (!finite(row.sim) || row.sim > stop || row.sim < (start?.sim ?? 0) + grace) continue
      if (previous && discontinuity(previous, row, key, gap)) {
        badStart = null
        badSeconds = 0
        continue
      }
      if (!finite(row.n1_1) || !finite(row.n1_2)) {
        missing = true
        badStart = null
        badSeconds = 0
        continue
      }
      first ??= row
      const low = Math.min(row.n1_1, row.n1_2)
      minimumSeen = minimumSeen === null ? low : Math.min(minimumSeen, low)
      worst = worst === null || low < worst ? low : worst
      if (low < minimum) {
        badStart ??= row
        badSeconds = row.sim - badStart.sim
      } else {
        badStart = null
        badSeconds = 0
      }
      if (badSeconds >= sustainedSeconds) return { state: 'failed', minimumSeen, worst, missing, badSeconds,
        engine1: first?.n1_1 ?? null, engine2: first?.n1_2 ?? null }
    }
    return { state: missing && minimumSeen === null ? 'unknown' : 'ok', minimumSeen, worst, missing, badSeconds,
      engine1: first?.n1_1 ?? null, engine2: first?.n1_2 ?? null }
  }

  function inspectClimb(rows, key, gap, result, targetMach = 0.78) {
    const data = rows.filter(row => !row.altitudeSpike)
    const reference = crossing(data, key, 1000, gap)
    const { start, end } = result ?? boundaries(data, key, defaults, gap)
    const report = { reference, initial: initialSpeed(data, key, start, gap), selectedSpeed: null, observedSpeed: null,
      targetIas: null, n1: null }
    if (!start) return report
    report.mach = inspectMach(data, key, gap, start, end, result?.range, targetMach)
    report.n1 = inspectN1(data, key, gap, start, end)
    let stop = end?.index ?? data.length
    for (let i = start.index; i < stop; i++) {
      const row = data[i]
      if (row[key] > 25000 || !finite(row.sim) || !finite(row[key]) ||
          (i > start.index && discontinuity(data[i - 1], row, key, gap))) {
        stop = i
        break
      }
    }

    // 只在爬升前段寻找持续读数，避免用末段 IAS 或加速时短暂经过的档位。
    function plateau(field, seconds, tolerance, ceiling) {
      let first = null
      let values = []
      for (let i = start.index; i < stop; i++) {
        const row = data[i]
        if (row[key] > ceiling) break
        const value = row[field]
        if (row[key] < 9950 || !(value >= 260 && value <= 340)) {
          first = null
          values = []
          continue
        }
        if (!first || Math.abs(value - first[field]) > tolerance) {
          first = row
          values = []
        }
        values.push(value)
        if (values.length >= 3 && elapsed(first, row) >= seconds &&
            (field === 'setSpeed' || row[key] - first[key] >= 300)) return median(values)
      }
      return null
    }
    report.selectedSpeed = plateau('setSpeed', 10, 0.5, 15000)
    report.observedSpeed = plateau('ias', 30, 3, 25000)
    return report
  }

  function* climbPoints(rows, key, result) {
    const { start, end } = result
    if (!start || !end || !finite(result.duration)) return
    yield start
    for (const row of rows) {
      if (row.line <= start.left || row.line >= end.right || row.altitudeSpike ||
          !(row.sim > start.sim && row.sim < end.sim)) continue
      yield { ...row, altitude: row[key] }
    }
    yield end
  }

  function integral(points, key) {
    let total = 0
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]
      const b = points[i]
      const delta = elapsed(a, b)
      if (delta === 0) continue
      if (!(delta > 0) || !finite(a[key]) || !finite(b[key])) return null
      total += delta * (a[key] + b[key]) / 2
    }
    return total
  }

  function fuelCheck(fuelUsed, integrated, settings) {
    const fuelDelta = finite(fuelUsed) && finite(integrated) ? fuelUsed - integrated : null
    const tolerance = Math.max(settings.fuelToleranceKg ?? 0,
      Math.abs(fuelUsed ?? 0) * (settings.fuelTolerancePercent ?? 0) / 100)
    return { integrated, fuelDelta, flowOk: finite(fuelDelta) ? Math.abs(fuelDelta) <= tolerance : null }
  }

  function fixedRange(rows, key, settings, gap, result) {
    const { start, end, climbNm } = result
    const targetNm = settings.targetNm ?? defaults.targetNm
    let distance = climbNm
    const stop = status => ({ status, targetNm, reachedNm: distance })
    if (!finite(distance)) return stop('缺少有效地速')
    if (!(targetNm > climbNm)) return stop('目标未超过爬升航程')
    if (result.status !== 'valid') return stop('请先核对爬升结果')
    // 到顶插值点后的半个采样间隔也属于平飞段。
    let a = end
    let integrated = result.integrated
    for (let i = end.index; i < rows.length; i++) {
      const b = rows[i]
      const dt = elapsed(a, b)
      if (i > end.index && discontinuity(rows[i - 1], b, key, gap)) return stop('平飞记录中断')
      if (dt === 0) continue
      if (!(dt > 0) || dt > gap) return stop('模拟时间异常')
      if (!finite(b.gs) || b.gs < 0) return stop('缺少有效地速')
      if (!finite(b.fuel) || b.fuel > a.fuel + 0.1) return stop('平飞余油异常')
      if (!finite(b[key])) return stop('平飞高度缺失')
      const step = (a.gs + b.gs) * dt / 7200
      const hit = step > 0 && distance + step >= targetNm - 1e-9
      // 假设采样间地速线性变化，反解梯形面积对应的时间比例。
      const area = Math.max(0, targetNm - distance) * 3600 / dt
      const speed = Math.sqrt(Math.max(0, a.gs ** 2 + 2 * (b.gs - a.gs) * area))
      const f = hit ? Math.min(1, 2 * area / (a.gs + speed)) : 1
      // 截断间隔只积到比例 f，流量与地速都按线性变化处理。
      if (finite(integrated) && finite(a.flow) && finite(b.flow) && a.flow >= 0 && b.flow >= 0)
        integrated += (2 * a.flow + (b.flow - a.flow) * f) * dt * f / 7200
      else integrated = null
      const altitude = (a === end ? end.altitude : a[key]) * (1 - f) + b[key] * f
      const rangeTolerance = settings.rangeAltitudeToleranceFt ?? Math.min(settings.altitudeToleranceFt ?? defaults.altitudeToleranceFt, 50)
      if (Math.abs(altitude - settings.upper) > rangeTolerance)
        return stop('平飞高度超出容差')
      if (hit) {
        const sim = a.sim + dt * f
        const fuel = a.fuel + (b.fuel - a.fuel) * f
        const interpolate = field => finite(a[field]) && finite(b[field])
          ? a[field] + (b[field] - a[field]) * f : null
        return { status: '已截断', targetNm, reachedNm: targetNm, levelNm: targetNm - climbNm,
          ...fuelCheck(start.fuel - fuel, integrated, settings),
          duration: sim - start.sim, fuelUsed: start.fuel - fuel, levelSeconds: sim - end.sim,
          end: { sim, fuel, altitude, ias: interpolate('ias'), mach: interpolate('mach'),
            setSpeed: interpolate('setSpeed'),
            left: a.line ?? end.left, right: b.line, fraction: f } }
      }
      distance += step
      a = b
    }
    return { ...stop('记录不足'), missingNm: targetNm - distance }
  }

  function analyze(rows, key, settings, gap, fileWarnings = []) {
    const result = { status: 'incomplete', notes: [], start: null, end: null, duration: null,
      fuelUsed: null, cumulativeFuel: null, integrated: null, fuelDelta: null, meanFlow: null,
      meanIas: null, meanTas: null, meanMach: null, meanVvi: null, validCount: 0, missingCount: 0, maxGap: null }
    if (rows.length < 2 || !(settings.upper > settings.lower)) {
      result.notes.push(rows.length < 2 ? '这一段只有一条或没有记录。选另一段，或继续记录飞行。' : '请把终点设在起点上方。')
      return result
    }
    if (!rows.some(row => finite(row[key])) || !rows.some(row => finite(row.sim))) {
      result.status = 'missing_data'
      const missing = [!rows.some(row => finite(row[key])) && '高度', !rows.some(row => finite(row.sim)) && '模拟时间'].filter(Boolean)
      result.notes.push(`缺少${missing.join('和')}。到「原始数据」检查对应的列。`)
      return result
    }
    const usable = rows.filter(row => !row.altitudeSpike)
    const { start, end } = boundaries(usable, key, settings, gap)
    for (const [point, title, target] of [[start, '起点', settings.lower], [end, '终点', settings.upper]]) {
      if (point?.method) result.notes.push((point.method === 'speed' ? '自动识别调速' : '手动指定') +
        '起点为第 ' + point.left + ' 行，' + point.sim + ' s，' + point.altitude.toFixed(1) + ' ft。')
      else if (point && point.altitude !== target)
        result.notes.push(title + '采用容差内实测值 ' + point.altitude.toFixed(2) + ' ft，用时和耗油按实际区间计算。')
    }
    Object.assign(result, { start, end })
    if (!start || !end) {
      const { min, max } = flightProfile(rows, key)
      const ft = value => new Intl.NumberFormat('en', { maximumFractionDigits: 0 }).format(value) + ' ft'
      const range = min === null ? '' : `这段记录的高度为 ${ft(min)} 至 ${ft(max)}。`
      const target = start ? settings.upper : settings.lower
      result.status = 'altitude_boundary_missing'
      const reason = max < target ? `还没飞到${start ? '终点' : '起点'} ${ft(target)}。如果只是起飞记录，可以直接查看上升剖面。` :
        min >= target ? `记录开始时已达到或高于 ${ft(target)}。请检查起点容差和上升方向。` :
        `找不到上升经过 ${ft(target)} 的连续读数。检查是否选错片段，或在跨过该高度时暂停了记录。`
      result.notes.push(!start && settings.startMode === 'line' ? '指定行无有效时间或高度超出起点容差，请重新选行。' :
        range + reason + ' 想测其他高度，可在「分析设置」调整起点和终点。')
      return result
    }
    const raw = rows.filter(row => row.line >= start.left && row.line <= end.right)
    const info = describe(raw, key, gap)
    result.maxGap = info.maxGap
    // 孤立高度跳值不进积分：它会把梯形面积和累计油量一起带偏。
    const points = [start, ...raw.slice(1, -1).filter(row => !row.altitudeSpike &&
      (!finite(row.sim) || (row.sim >= start.sim && row.sim <= end.sim))), end]
    const duration = elapsed(start, end)
    // 同一条记录可能既缺字段又是跳值，只计一次。
    const badRows = raw.filter(row => row.altitudeSpike || [...diagnosticFields, key].some(field => !finite(row[field]))).length
    const present = new Set(raw.map(row => row.line))
    const malformed = new Set(fileWarnings.filter(w => w.line > start.left && w.line < end.right && !present.has(w.line)).map(w => w.line)).size
    result.missingCount = badRows + malformed
    result.validCount = raw.length - badRows
    if (info.reset || !(duration > 0)) {
      result.status = 'time_reset'
      result.notes.push('这两个高度之间的飞行时间重新开始了。请选同一趟飞行里的片段，或在时间跳回处拆分。')
      return result
    }
    if (info.largeGap || raw.some((row, index) => index > 0 && discontinuity(raw[index - 1], row, key, gap))) {
      result.status = 'large_gap'
      result.notes.push(`两个高度之间有较长断档、飞行切换或高度跳变。最长模拟时间间隔为 ${info.maxGap?.toFixed(1) ?? '未知'} 秒。请查看剖面并选连续的一段。`)
      return result
    }
    const fuelUsed = finite(start.fuel) && finite(end.fuel) ? start.fuel - end.fuel : null
    const cumulativeFuel = points.every(point => finite(point.fuel)) ? points.slice(1).reduce(
      (sum, point, index) => sum + Math.max(0, points[index].fuel - point.fuel), 0) : null
    const flowIntegral = points.some(p => p.flow < 0) ? null : integral(points, 'flow')
    const integrated = finite(flowIntegral) ? flowIntegral / 3600 : null
    const mean = field => {
      const area = integral(points, field)
      return finite(area) ? area / duration : null
    }
    Object.assign(result, { duration, fuelUsed, cumulativeFuel, ...fuelCheck(fuelUsed, integrated, settings), meanFlow: mean('flow'),
      meanIas: mean('ias'), meanTas: mean('tas'), meanMach: mean('mach'), meanVvi: mean('vvi') })
    const fuelIncrease = points.some((point, index) => index > 0 && finite(point.fuel) &&
      finite(points[index - 1].fuel) && point.fuel - points[index - 1].fuel > 0.1)
    if (fuelIncrease || fuelUsed < 0 || result.flowOk === false) {
      result.status = 'inconsistent_fuel'
      result.notes.push('燃油量出现增加或油箱差与流量积分超出容差')
    } else if (!finite(fuelUsed)) {
      result.status = 'missing_data'
      result.notes.push('起点或终点缺少油箱余量。飞行用时仍可查看。需要耗油结果时，请检查剩余燃油列，或换一段含完整读数的记录。')
    } else if (key !== 'msl' || settings.acceptMsl) result.status = 'valid'
    if (key === 'msl' && !settings.acceptMsl)
      result.notes.push('当前用海拔高度试算。确认可以作为本次实验的高度依据后，在设置中勾选确认，结果才进入正式汇总。')
    const gsArea = points.every(p => finite(p.gs) && p.gs >= 0) ? integral(points, 'gs') : null
    result.climbNm = finite(gsArea) ? gsArea / 3600 : null
    if (settings.fixedDistance !== false) result.range = fixedRange(usable, key, settings, gap, result)
    if (malformed) result.notes.push(`有 ${malformed} 行无法对齐。时间和油箱差按两个端点计算，请在原始数据中核对这些行。`)
    if (integrated === null) result.notes.push('流量核对暂缺。请检查双发流量读数，若原始单位是 gal/h，可在设置中填质量换算系数。')
    return result
  }

  function stats(values) {
    const valid = values.filter(finite)
    if (!valid.length) return { mean: null, sd: null, min: null, max: null }
    const mean = valid.reduce((sum, value) => sum + value, 0) / valid.length
    const sd = valid.length > 1 ? Math.sqrt(valid.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (valid.length - 1)) : null
    return { mean, sd, min: Math.min(...valid), max: Math.max(...valid) }
  }

  function summarize(records) {
    const groups = new Map()
    for (const record of records) {
      const { mode, targetIas } = record.segment.meta
      const target = mode === 'managed ECON' ? null : number(String(targetIas))
      const key = JSON.stringify([mode, target, record.key, record.settings.lower, record.settings.upper])
      if (!groups.has(key)) groups.set(key, { mode, target, altitude: record.key, lower: record.settings.lower, upper: record.settings.upper, records: [] })
      groups.get(key).records.push(record)
    }
    const summary = [...groups.values()].map(({ records: group, ...info }) => {
      const included = group.filter(record => record.included)
      const by = field => stats(included.map(record => record.result[field]))
      const ranges = included.map(record => record.result.range).filter(Boolean)
      const completed = ranges.filter(range => finite(range.duration) && finite(range.fuelUsed))
      return { ...info, count: group.length, valid: included.length, time: by('duration'), fuel: by('fuelUsed'),
        targetNm: ranges[0]?.targetNm ?? null, rangeCount: completed.length,
        rangeTime: stats(completed.map(r => r.duration)), rangeFuel: stats(completed.map(r => r.fuelUsed)),
        integral: by('integrated'), vvi: by('meanVvi') }
    }).filter(group => group.valid > 0)
    return summary.map(group => {
      const baseline = summary.find(row => row.mode === 'fixed IAS' && row.target === 300 &&
        row.altitude === group.altitude && row.lower === group.lower && row.upper === group.upper)
      const difference = field => finite(group[field].mean) && finite(baseline?.[field].mean) ? group[field].mean - baseline[field].mean : null
      return { ...group, timeVs300: difference('time'), fuelVs300: difference('fuel') }
    })
  }

  function pareto(records) {
    return records.filter(current => !records.some(other => other.duration <= current.duration && other.fuelUsed <= current.fuelUsed &&
      (other.duration < current.duration || other.fuelUsed < current.fuelUsed)))
      .toSorted((a, b) => a.duration - b.duration)
  }

  function csv(headers, rows) {
    const quote = value => {
      if (value == null) return ''
      // \u975E\u6709\u9650\u6570\u5B57\u5BFC\u51FA\u4E3A\u7A7A\uFF0C\u907F\u514D Excel \u91CC\u51FA\u73B0 NaN / Infinity \u6587\u672C\u3002
      if (typeof value === 'number') return finite(value) ? '"' + String(value) + '"' : ''
      const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
      const safe = /^[\s\uFEFF]*[=+@-]/.test(text) && number(text.trim()) === null ? "'" + text : text
      return '"' + safe.replaceAll('"', '""') + '"'
    }
    return '\uFEFF' + [headers, ...rows].map(row => row.map(quote).join(',')).join('\r\n') + '\r\n'
  }

  const api = { Fields, parse, number, defaults, trialSettings, machTolerance, machSelectionTolerance, statuses, stats, altitudeKey, gapThreshold, detectSegments, describe,
    analyze, inspectClimb, inspectTargetIas, inspectN1, climbPoints, summarize, pareto, csv, finite, discontinuity, markHeightSpikes, recommend, exclusionReason }
  if (typeof module === 'object') module.exports = api
  else root.DataReader = api
})(globalThis)
