'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Core = require('../core')
const { Fields } = Core
const minimal = fs.readFileSync(path.join(__dirname, 'minimal-data.txt'), 'utf8')
const header = minimal.split(/\r?\n/)[2]
const sample = require('../sample')
const close = (actual, expected, tolerance = 1e-6) => {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < tolerance, `${actual} ≈ ${expected}`)
}

function read(text = minimal, overrides = {}) {
  const file = Core.parse(text)
  const mapping = Fields.defaultMapping(file.columns)
  const settings = { ...Core.defaults, gapSeconds: 100, ...overrides }
  const key = Core.altitudeKey(mapping, settings)
  const rows = Core.markHeightSpikes(Fields.project(file, mapping, settings), key)
  const analyze = (input = rows) => Core.analyze(input, key, settings, settings.gapSeconds, file.warnings)
  return { file, mapping, settings, rows, key, analyze }
}

test('管道分列、行号、数据集编号与未知列保持对齐', () => {
  const { file, rows } = read('\uFEFF' + minimal)
  assert.equal(file.rows.length, 4)
  assert.equal(file.columns.length, 13)
  assert.equal(file.blocks[0].dataset, '20')
  assert.equal(rows[0].line, 4)
  assert.deepEqual(rows[0].unknown, [{ field: 'unknown,ratio', occurrence: 1, value: '12' }])
  assert.equal(rows[0].pressure, 9000)
  assert.equal(rows[0].msl, 9020)
})

test('缺失、NaN、非法值不补零，短行记录原文并继续', () => {
  const text = minimal.replace('310 | 340 | 0.52', ' | NaN | oops').replace('1090 | 100', 'bad row\n1090 | 100')
  const { rows, file, analyze } = read(text)
  assert.equal(rows.length, 4)
  assert.deepEqual([rows[1].ias, rows[1].tas, rows[1].mach], [null, null, null])
  assert.equal(rows[0].sim, 0)
  assert.deepEqual(file.warnings.map(item => item.line), [5, 6])
  assert.equal(file.warnings[1].raw, 'bad row')
  const result = analyze()
  assert.equal(result.status, 'valid')
  close(result.duration, 100)
  close(result.fuelUsed, 100)
  assert.equal(result.missingCount, 2)
  assert.equal(result.meanIas, null)
})

test('新输出、飞行重开、长中断和持续的位置变化可以分段', () => {
  const { rows } = read(minimal + '\nData set 62\n' + header + '\n' + minimal.split(/\r?\n/)[3] + '\n')
  const segments = Core.detectSegments(rows, 'pressure', 25)
  assert.equal(segments.length, 3)
  assert.ok(segments[1].reasons.some(text => text.includes('中断')))
  assert.ok(segments[2].reasons.some(text => text.includes('新的记录')))
  assert.ok(segments[2].reasons.some(text => text.includes('重新开始')))
  const artificial = [
    { line: 1, block: 0, sim: 1, flight: 50, pressure: 10000 },
    { line: 2, block: 0, sim: 2, flight: 51, pressure: 900 },
    { line: 3, block: 0, sim: 3, flight: 0, pressure: 910 },
  ]
  assert.deepEqual(Core.detectSegments(artificial, 'pressure', 25).map(part => part.reasons[0]),
    ['文件开始', '高度突然跳到另一处', '飞行时间重新开始'])
})

test('双边界裁切插值与时间加权计算有手算基准', () => {
  const { analyze } = read()
  const result = analyze()
  assert.equal(result.status, 'valid')
  assert.deepEqual([result.start.left, result.start.right, result.end.left, result.end.right], [4, 5, 6, 7])
  close(result.start.fraction, 0.4)
  close(result.end.fraction, 0.4)
  close(result.start.sim, 4)
  close(result.end.sim, 104)
  close(result.duration, 100)
  close(result.fuelUsed, 100)
  close(result.integrated, 100)
  close(result.cumulativeFuel, 100)
  close(result.fuelDelta, 0)
  close(result.start.mass, 57996)
  close(result.end.mass, 57896)
  close(result.meanIas, 309.8)
  close(result.meanVvi, 15000)
})

test('首条高 2 ft 时保留实测起点，终点优先插值，缺跨线才用容差', () => {
  const { rows, analyze } = read()
  const input = rows.map((row, i) => ({ ...row, pressure: [10002, 11500, 34000, 35010][i] }))
  const result = analyze(input)
  assert.equal(result.status, 'valid')
  assert.equal(result.start.altitude, 10002)
  assert.equal(result.start.left, result.start.right)
  assert.equal(result.end.altitude, 35000)
  close(result.duration, 100 + 10 * 1000 / 1010)
  close(result.fuelUsed, result.duration)
  assert.equal(read(minimal, { altitudeToleranceFt: 0 }).analyze(input).status, 'altitude_boundary_missing')
  input[3].pressure = 34950
  assert.equal(analyze(input).end.altitude, 34950)
  input[3].pressure = 34949
  assert.equal(analyze(input).end, null)
})

test('FL350 进入终点附近后长时间改平，不把后续 35001 ft 波动算入爬升', () => {
  const { settings } = read()
  const rows = Array.from({ length: 41 }, (_, sim) => ({
    line: sim + 1, sim, pressure: sim < 35 ? 10000 + sim * 700 : 34999,
    fuel: 5000 - sim, mass: 50800 - sim, gs: 360,
  }))
  rows.push({ line: 42, sim: 41, pressure: 35001, fuel: 4959, mass: 50759, gs: 360 })
  const result = Core.analyze(rows, 'pressure', { ...settings, altitudeToleranceFt: 100 }, 15)
  assert.equal(result.status, 'valid')
  assert.equal(result.end.altitude, 34999)
})

test('MSL 需要明确确认，无实际边界不可算出爬升耗油', () => {
  const raw = minimal.replace('p-alt,ftMSL', 'unverified,ft')
  assert.equal(read(raw).analyze().status, 'incomplete')
  close(read(raw).analyze().duration, 100)
  assert.equal(read(raw, { acceptMsl: true }).analyze().status, 'valid')
  const { rows, analyze } = read()
  const result = analyze(rows.slice(0, 3))
  assert.equal(result.status, 'altitude_boundary_missing')
  assert.equal(result.fuelUsed, null)
})

test('gal/h 系数未设置时保留体积原值，显式换算后才积分', () => {
  const raw = minimal.replaceAll('kg/h', 'gal/h').replaceAll('1800', '600')
  const { rows, analyze } = read(raw)
  assert.equal(rows[0].flow, null)
  assert.equal(rows[0].source.ff1.value, 600)
  assert.equal(analyze().integrated, null)
  assert.equal(analyze().status, 'valid')
  close(analyze().fuelUsed, 100)
  const calibrated = read(raw, { kgPerGallon: 3 })
  assert.equal(calibrated.analyze().status, 'valid')
  close(calibrated.analyze().integrated, 100)
  assert.equal(read(raw, { kgPerGallon: 4 }).analyze().status, 'inconsistent_fuel')
})

test('手动合并后的大间隔或块边界不能参与积分', () => {
  assert.equal(read(minimal, { gapSeconds: 25 }).analyze().status, 'large_gap')
  const text = minimal.replace('1090 | 100', 'Data set 22\n' + header + '\n1090 | 100')
  const result = read(text).analyze()
  assert.equal(result.status, 'large_gap')
  assert.equal(result.integrated, null)
})

test('连续记录遇到重复表头、实际时钟暂停或普通计时器归零仍是一段', () => {
  const text = minimal.replace('1090 | 100', header + '\n1200 | 100').replace('1100 | 110', '1210 | 110')
  const { rows, key, analyze } = read(text)
  rows[0].timer = 4
  rows[1].timer = 0
  assert.equal(Core.detectSegments(rows, key, 100).length, 1)
  assert.equal(analyze().status, 'valid')
})

test('推荐完整爬升，其次推荐持续上升，地面等待再长也不会优先', () => {
  const { rows, key, settings } = read()
  const makeRecord = (input, excluded = false) => ({
    rows: input, info: Core.describe(input, key, 100),
    result: Core.analyze(input, key, settings, 100), status: excluded ? 'manually_excluded' : 'valid',
  })
  const idle = makeRecord(Array.from({ length: 220 }, (_, index) => ({ ...rows[0], sim: index, clock: index, line: index + 1 })))
  const partial = makeRecord(rows.slice(1, 3))
  const full = makeRecord(rows)
  assert.equal(Core.recommend([idle, partial, full]).record, full)
  assert.equal(Core.recommend([idle, partial]).record, partial)
  assert.equal(Core.recommend([idle, partial, makeRecord(rows, true)]).record, partial)
  assert.equal(Core.recommend([partial, idle]).record, partial)
  assert.equal(Core.recommend([makeRecord(rows.slice(0, 1)), idle]).record, idle)
})

test('整份模拟日志中，长时间地面等待、载入杂段和重复表头不会盖过正式爬升', () => {
  const data = [header]
  const row = (time, clock, altitude, ias = 300) => `${clock} | ${time} | ${altitude} | ${altitude + 20} | ${ias} | 350 | 0.7 | 1875 | ${2000 - time} | ${58000 - time} | 1800 | 1800 | 0 |`
  for (let second = 0; second <= 1000; second++) data.push(row(second, second, 80, 0))
  for (let second = 0; second <= 820; second++) {
    if (second === 400) data.push(header)
    const altitude = 6500 + 35 * second
    data.push(row(second, 1020 + second + (second >= 500 ? 25 : 0), second === 80 ? 39000 : altitude))
  }
  const { file, rows, key, analyze } = read(data.join('\n'))
  const gap = Core.gapThreshold(rows, Core.defaults)
  const parts = Core.detectSegments(rows, key, gap)
  assert.equal(parts.length, 4)
  const records = parts.map(part => {
    const input = rows.filter(row => row.line >= part.startLine && row.line <= part.endLine)
    const result = analyze(input)
    return { file, segment: part, rows: input, info: Core.describe(input, key, gap), result, status: result.status }
  })
  assert.equal(Core.recommend(records).record, records[3])
  assert.match(Core.exclusionReason(records[0], records[3], records), /等待记录/)
  assert.equal(records[2].info.spikes, 1)
  assert.match(Core.exclusionReason(records[2], records[3]), /高度突然跳变/)
  assert.equal(Core.exclusionReason(records[3], records[3]), '')
  assert.equal(records[3].result.status, 'valid')
  close(records[3].result.duration, 25000 / 35)
  close(records[3].result.fuelUsed, 25000 / 35)
  close(records[3].result.integrated, 25000 / 35)
})

test('只有与正式爬升明确分开的低速等待段才建议排除', () => {
  const { file, rows, key } = read()
  const idle = rows.map((row, index) => ({ ...row, pressure: 90, ias: 0, sim: index }))
  const before = { file, segment: { endLine: 7 }, rows: idle, info: Core.describe(idle, key, 15) }
  const after = { file, segment: { startLine: 8, reasons: ['飞行时间重新开始'] }, info: Core.describe(rows, key, 100) }
  assert.match(Core.exclusionReason(before, after), /等待记录/)
  assert.equal(Core.exclusionReason(before, { ...after, segment: { ...after.segment, reasons: ['高度回到原范围'] } }), '')
  assert.equal(Core.exclusionReason(before, { ...after, file: {} }), '')
  assert.equal(Core.exclusionReason({ ...before, rows }, after), '')
})

test('CSV 引号与行号、重复数、样本标准差、300 KIAS 和 Pareto', () => {
  const makeRun = (mode, targetIas, duration, fuelUsed, included = true) => ({
    segment: { meta: { mode, targetIas } }, result: { duration, fuelUsed }, included,
    key: 'pressure', settings: Core.defaults,
  })
  const list = [makeRun('fixed IAS', 300, 100, 50), makeRun('fixed IAS', 300, 102, 52),
    makeRun('fixed IAS', 300, 50, 50, false), makeRun('managed ECON', null, 103, 47)]
  const [fixed, econ] = Core.summarize(list)
  assert.equal(fixed.count, 3)
  assert.equal(fixed.valid, 2)
  assert.equal(fixed.time.mean, 101)
  close(fixed.time.sd, Math.SQRT2)
  assert.equal(econ.target, null)
  assert.equal(econ.timeVs300, 2)
  assert.equal(econ.fuelVs300, -4)
  assert.equal(Core.summarize([makeRun('fixed IAS', 270, 20, 10, false)]).length, 0)
  assert.equal(Core.pareto(list.filter(item => item.included).map(item => item.result)).length, 2)
  assert.match(Core.csv(['line', 'note'], [[2, 'a,"b"'], [3, '=cmd'], [4, null]]), /"2","a,""b"""\r\n"3","'=cmd"\r\n"4",/)
})

test('内置示例与磁盘文件一致，三趟合成爬升均有效', () => {
  assert.equal(fs.readFileSync(path.join(__dirname, '..', 'sample-data.txt'), 'utf8'), sample.data)
  const { rows, key, analyze } = read(sample.data, { kgPerGallon: sample.kgPerGallon })
  const segments = Core.detectSegments(rows, key, 20)
  assert.equal(segments.length, 3)
  for (const [index, segment] of segments.entries()) {
    const result = analyze(rows.filter(row => row.line >= segment.startLine && row.line <= segment.endLine))
    assert.equal(result.status, 'valid')
    close(result.duration, [760, 728, 800][index])
  }
})

test('Situation 载入节选推荐爬升段，速度恢复不修改起点', { skip: !fs.existsSync(
  path.join(__dirname, '..', '..', '..', 'experiments', 'Sample-data-for-test-only.txt')) }, () => {
  const text = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'experiments', 'Sample-data-for-test-only.txt'), 'utf8')
  const { file, mapping, rows, key, analyze } = read(text)
  assert.equal(file.columns.length, 102)
  assert.equal(mapping.ff1.unit, 'gal/h')
  assert.match(mapping.mass.column, /total/)
  assert.ok(rows.some(row => row.ias > 100))
  assert.ok(rows.every(row => row.flow === null))
  assert.equal(file.warnings.length, 0)
  const parts = Core.detectSegments(rows, key, Core.gapThreshold(rows, Core.defaults))
  const records = parts.map(segment => {
    const data = rows.filter(row => row.line >= segment.startLine && row.line <= segment.endLine)
    return { segment, rows: data, info: Core.describe(data, key, 15), result: analyze(data) }
  })
  const part = Core.recommend(records).record
  assert.equal(part.segment.startLine, 15)
  assert.equal(Core.inspectClimb(part.rows, key, 15, part.result).initial.state, 'pending')
  const last = part.rows.at(-1)
  const continued = part.rows.concat([205, 249, 251].map((ias, i) => ({
    ...last, ias, line: last.line + i + 1, sim: last.sim + 4 * (i + 1), [key]: 10200 + i * 150
  })))
  const result = analyze(continued)
  const { initial } = Core.inspectClimb(continued, key, 15, result)
  assert.equal(initial.ok, true)
  assert.equal(initial.altitude, 10350)
  assert.equal(result.start.ias, 0)
  assert.equal(result.start.sim, part.rows[0].sim)
  assert.equal(result.status, 'altitude_boundary_missing')
})

function rangeTrial(settings = {}) {
  return read(['_totl,_time | p-alt,ftMSL | Vtrue,_ktgs | fuel,kg',
    '0 | 9900 | 360 | 1000', '2 | 10100 | 360 | 998',
    '100 | 19900 | 360 | 900', '102 | 20000 | 360 | 898',
    '200 | 29800 | 360 | 800', '250 | 34900 | 360 | 750',
    '252 | 35000 | 360 | 748', '302 | 35000 | 540 | 698'].join('\n'), settings)
}

test('统一航程默认 100 NM，缺口与爬升结果分开，变速区间按面积反解', () => {
  const trial = rangeTrial()
  const x = trial.analyze()
  close(x.climbNm, 25.1)
  close(x.range.missingNm, 68.65)
  assert.equal(x.status, 'valid')
  const y = rangeTrial({ targetNm: 27.9125 }).analyze()
  close(y.range.end.sim, 277)
  close(y.range.duration, 276)
  close(y.range.fuelUsed, 276)
  close(y.range.levelSeconds, 25)
  assert.equal(rangeTrial({ fixedDistance: false }).analyze().range, undefined)
  assert.equal(rangeTrial({ targetNm: 20 }).analyze().range.status, '目标未超过爬升航程')
})

test('到顶插值后继续计程，断档、缺地速和高度偏离不外推', () => {
  const { rows, analyze } = rangeTrial({ targetNm: 25.075 })
  rows[6].pressure = 35025
  close(analyze().range.end.sim, 251.75)
  rows[6].pressure = 35000
  rows[7].sim = 400
  assert.equal(analyze().range.status, '目标未超过爬升航程')
  const t = rangeTrial()
  for (const [field, value, status] of [['sim', 400, '平飞记录中断'], ['gs', null, '缺少有效地速'],
    ['pressure', 35100, '平飞高度超出容差']]) {
    const result = t.analyze([...t.rows.slice(0, -1), { ...t.rows.at(-1), [field]: value }])
    assert.equal(result.range.status, status)
    assert.equal(result.status, 'valid')
  }
})
