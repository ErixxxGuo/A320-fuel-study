'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const Core = require('../core')
const Log = require('../logbook')

// 地速 360 kt、每秒耗油 1 kg。第 25 秒调速，250 秒后到顶，1000 秒后到 100 NM。
function trial(overrides = {}, modify = () => {}) {
  const settings = { ...Core.defaults, ...overrides }
  const rows = Array.from({ length: 1030 }, (_, sim) => {
    const row = { line: sim + 2, sim, pressure: Math.min(35000, 10000 + Math.max(0, sim - 25) * 100),
      ias: sim <= 25 ? 250 : sim < 220 ? 300 : Math.max(265, 300 - (sim - 220)),
      setSpeed: sim < 25 ? 250 : sim < 27 ? 254 : sim < 220 ? 300 : 0.78,
      mach: sim < 220 ? 0.55 : 0.78, gs: 360, mass: 50800 - sim, fuel: 3000 - sim,
      n1_1: 84, n1_2: 84 }
    modify(row)
    return row
  })
  const result = Core.analyze(rows, 'pressure', settings, 15)
  return { settings, rows, result, key: 'pressure', segment: { meta: {} }, file: { name: 'Data.txt', digest: 'flight-A' },
    inspection: Core.inspectClimb(rows, 'pressure', 15, result) }
}

test('从调速第一行计量，计入加速，区分选速、转 Mach、到顶、截断', () => {
  const { result, inspection } = trial()
  assert.equal(result.start.wait, 25)
  assert.equal(result.start.left, 27)
  assert.equal(result.duration, 250)
  assert.equal(result.fuelUsed, 250)
  assert.ok(Math.abs(result.range.duration - 1000) < 1e-7)
  assert.ok(Math.abs(result.range.fuelUsed - 1000) < 1e-7)
  assert.equal(inspection.selectedSpeed, 300)
  assert.equal(inspection.observedSpeed, 300)
  assert.equal(inspection.mach.state, 'selected')
  assert.equal(inspection.mach.altitude, 29500)
  assert.equal(inspection.mach.held, true)
})

test('截断点的 IAS 与 Mach 使用地速积分确定的时刻插值，缺测留空', () => {
  const cutoff = modify => trial({ targetNm: 99.95 }, modify).result.range.end
  const point = cutoff(row => {
    if (row.sim === 1025) Object.assign(row, { ias: 267, mach: 0.784 })
  })
  assert.ok(Math.abs(point.ias - 266) < 1e-7)
  assert.ok(Math.abs(point.mach - 0.782) < 1e-7)
  assert.equal(cutoff(row => { if (row.sim === 1024) row.ias = null }).ias, null)
})

test('100 NM 截断的最后插值点也必须通过 Mach 检查', () => {
  const result = trial({ targetNm: 99.95 }, row => {
    if (row.sim === 1024) row.mach = 0.78
    if (row.sim === 1025) row.mach = 0.81
  })
  assert.equal(result.inspection.mach.held, false)
  assert.ok(result.inspection.mach.deviations >= 1)
})

test('目标 IAS 中途持续偏离会被识别', () => {
  const run = trial({}, row => {
    if (row.sim >= 150 && row.sim <= 218) row.ias = 280
  })
  const check = Core.inspectTargetIas(run.rows, 'pressure', 15,
    run.result.start, run.result.end, run.inspection.mach, 300, run.settings)
  assert.equal(check.state, 'failed')
  assert.ok(check.maxBadSeconds >= 5)
})

test('双发 N1 持续降到 60% 会失败', () => {
  const run = trial({}, row => {
    if (row.sim >= 150 && row.sim <= 170) row.n1_1 = row.n1_2 = 60
  })
  const check = Core.inspectN1(run.rows, 'pressure', 15, run.result.start, run.result.end, run.settings)
  assert.equal(check.state, 'failed')
  assert.ok(check.worst <= 60)
})

test('转 Mach 确认前 3 秒的超差与选速偏离也会计入', () => {
  const run = trial({}, row => {
    if (row.sim === 220) {
      row.setSpeed = 0.784
      row.mach = 0.787
    }
  })
  assert.equal(run.inspection.mach.state, 'selected')
  assert.equal(run.inspection.mach.deviations, 1)
  assert.equal(run.inspection.mach.selectionChanges, 1)
  assert.equal(run.inspection.mach.held, false)
})

test('N1 缺失或断档会重置低推力连续计时', () => {
  const run = trial({}, row => {
    if (row.sim === 150 || row.sim === 156) row.n1_1 = row.n1_2 = 60
    if (row.sim === 153) row.n1_1 = null
  })
  const check = Core.inspectN1(run.rows, 'pressure', 15, run.result.start, run.result.end, run.settings)
  assert.equal(check.state, 'ok')
})

test('手动行和高度模式同时更新两种结果，越界不回退，单点误触不提前计时', () => {
  const { result } = trial({ startMode: 'line', startLine: 24 })
  assert.equal(result.duration, 253)
  assert.ok(Math.abs(result.range.end.sim - 1022) < 1e-6)
  assert.equal(trial({ startMode: 'line', startLine: 100 }).result.start, null)
  assert.equal(trial({ startMode: 'height' }).result.start.sim, 0)
  assert.equal(trial({}, r => { if (r.sim === 11) r.setSpeed = 300 }).result.start.sim, 25)
})

test('实际 Mach 短暂经过不能证明转换，稳定降 IAS 也仅作推测', () => {
  const { inspection } = trial({}, r => { r.setSpeed = null })
  assert.equal(inspection.mach.state, 'inferred')
  assert.equal(Log.suggest(inspection), 300)
  const missing = trial({}, r => { r.setSpeed = null; r.mach = null })
  assert.equal(missing.inspection.mach.state, 'unknown')
  const absent = trial({}, r => {
    if (r.sim >= 220) { r.setSpeed = 300; r.mach = r.sim === 222 ? 0.78 : 0.82 }
  })
  assert.equal(absent.inspection.mach.state, 'absent')
})

test('区分实际 Mach 和选速偏离，截断以后不检查', () => {
  const { mach } = trial({}, r => {
    if (r.sim === 250 || r.sim === 1027) r.mach = 0.795
    if (r.sim === 280) r.setSpeed = 265
  }).inspection
  assert.equal(mach.deviations, 1)
  assert.equal(mach.selectionChanges, 1)
  assert.equal(mach.held, false)
})

test('M0.78505 和 ±0.0055 边界通过，超差判否，短暂选速读数不判为持续偏离', () => {
  const { mach } = trial({}, r => {
    if (r.sim >= 220) r.mach = r.sim === 300 ? 0.7855 : r.sim === 350 ? 0.7745 : 0.78505
    if (r.sim >= 400 && r.sim <= 402) r.setSpeed = 265
  }).inspection
  assert.equal(mach.held, true)
  assert.equal(mach.selectionChanges, 3)
  assert.equal(mach.sustainedChange, false)
  const over = trial({}, r => { if (r.sim >= 220) r.mach = r.sim === 300 ? 0.78625 : 0.78 })
  assert.equal(over.inspection.mach.held, false)
  const selOver = trial({}, r => { if (r.sim >= 220) r.setSpeed = 0.78306 })
  assert.equal(selOver.inspection.mach.sustainedChange, true)
  const change = trial({}, r => { if (r.sim > 400) r.setSpeed = 265 })
  assert.equal(change.inspection.mach.sustainedChange, true)
})

test('全程流量积分只计算到插值截断点，后段缺流量不影响爬升', () => {
  const run = trial({ targetNm: 99.95 }, r => { r.flow = r.sim === 1025 ? 7200 : 3600 })
  const { result } = run
  assert.equal(result.integrated, 250)
  assert.ok(Math.abs(result.range.integrated - 999.625) < 1e-6)
  assert.equal(result.range.flowOk, true)
  const missing = trial({}, r => { r.flow = r.sim === 500 ? null : 3600 })
  assert.equal(missing.result.flowOk, true)
  assert.equal(missing.result.range.integrated, null)
  assert.equal(missing.result.range.flowOk, null)
  const bad = trial({}, r => { r.flow = r.sim > 300 ? 7200 : 3600 })
  assert.equal(bad.result.range.flowOk, false)
  assert.equal(bad.result.flowOk, true)
})

test('同一文件优先选择既完成爬升又覆盖统一航程的片段', () => {
  const records = [trial({ targetNm: 130 }), trial()].map(r => ({
    ...r, status: r.result.status, rows: [{},{}], info: { spikes: 0, profile: { peakRise: 25000, climbSeconds: 250 } },
  }))
  assert.equal(Core.recommend(records).record, records[1])
})

const draft = { label: 'IAS300-Run1', speed: 300, type: '正式', batch: '50.8 t', note: '' }
test('按库中目标 IAS 计数，自定义标签和预试也计入，跳过重名', () => {
  const runs = [
    { target_ias_kt: 300, label: '自定义', type: '预试' },
    { target_ias_kt: 300, label: 'IAS300-Run2', type: '正式' },
    { target_ias_kt: 320, label: 'IAS320-Run1' },
  ]
  assert.equal(Log.nextLabel(runs, 300), 'IAS300-Run3')
  assert.equal(Log.nextLabel(runs, 320), 'IAS320-Run2')
  assert.equal(Log.nextLabel(runs, 290), 'IAS290-Run1')
  assert.equal(Log.nextLabel(runs, NaN), '')
  runs[1].label = 'IAS300-Run3'
  assert.equal(Log.nextLabel(runs, 300), 'IAS300-Run4')
})

test('批次按测量起点质量舍入，不受旧草稿影响', () => {
  assert.equal(Log.massBatch(50749.99), '50.7 t')
  assert.equal(Log.massBatch(50750), '50.8 t')
  assert.equal(Log.massBatch(50849.99), '50.8 t')
  assert.equal(Log.massBatch(50850), '50.9 t')
  assert.equal(Log.massBatch(null), '')
  const record = trial()
  const run = Log.snapshot(record, { ...draft, batch: '72 t' })
  assert.equal(run.batch, '50.8 t')
  assert.equal(run.initial_mass_kg, record.result.start.mass)
  record.result.start.mass = 50921.3
  assert.equal(Log.snapshot(record, draft).batch, '50.9 t')
})

test('总表只保留逐趟数据，重读不重复，标签冲突或相同原始区间不覆盖', () => {
  const run = Log.snapshot(trial(), draft)
  const json = Log.encode([run])
  assert.ok(json.length < 2000)
  assert.doesNotMatch(json, /raw|samples|rows/)
  assert.deepEqual(Log.decode(json), [run])
  assert.equal(Log.merge([run], Log.decode(json)).length, 1)
  assert.throws(() => Log.merge([run], [{ ...run, first_line: 32, label: 'B' }]), /区间/)
  assert.throws(() => Log.merge([run], [{ ...run, source_hash: 'B' }]), /标签/)
  assert.throws(() => Log.decode(Log.encode([{ ...run, total_fuel_kg: null }])))
  assert.throws(() => Log.decode(Log.encode([{ ...run, quality_ok: false }])))
  assert.throws(() => Log.decode('{"runs":[]}'))
  assert.equal(Log.nextLabel([run], 300), 'IAS300-Run2')
})

test('同档取均值，预试排除，缺口只计纯爬升，Pareto 按各档均值计算', () => {
  const run = Log.snapshot(trial(), draft)
  const short = Log.snapshot(trial({ targetNm: 120 }), draft)
  assert.equal(short.total_duration_s, null)
  assert.notEqual(Log.condition(short), Log.condition(run))
  assert.notEqual(Log.condition({ ...run, batch: '72 t' }), Log.condition(run))
  const data = [run, { ...run, total_duration_s: 900, total_fuel_kg: 900 },
    { ...run, type: '预试', total_duration_s: 600 },
    { ...run, target_ias_kt: 310, total_duration_s: 960, total_fuel_kg: 970 },
    { ...run, target_ias_kt: 320, total_duration_s: 920, total_fuel_kg: 990 },
    { ...short, target_nm: 100, target_ias_kt: 280 }]
  const { means, frontier } = Log.compare(data, 'total')
  assert.equal(means.length, 3)
  assert.equal(means[0].count, 2)
  assert.ok(Math.abs(means[0].duration - 950) < 1e-7)
  assert.deepEqual(frontier.map(m => m.speed), [320, 300])
  assert.equal(Log.compare(data, 'climb').means.length, 4)
})

function repeatRun(label, speed, duration, fuel, extra = {}) {
  return { label, type: '正式', target_ias_kt: speed, quality_ok: true, range_status: '已截断',
    climb_duration_s: duration, climb_fuel_kg: fuel, total_duration_s: duration + 300,
    total_fuel_kg: fuel + 200, raw_sha256: label + '-raw', review_notes: '', ...extra }
}

test('速度档重复统计覆盖样本不足、重复差异、稳健统计和缺失值', () => {
  const data = [
    repeatRun('IAS280-Run1', 280, 600, 900),
    repeatRun('IAS290-Run1', 290, 600, 900), repeatRun('IAS290-Run2', 290, 660, 990),
    repeatRun('IAS300-Run1', 300, 600, 900), repeatRun('IAS300-Run2', 300, 610, 910), repeatRun('IAS300-Run3', 300, 630, 930),
    repeatRun('Pilot-Run', 300, 1200, 1500, { type: '预试' }),
    repeatRun('Missing-Run', 310, NaN, null, { total_duration_s: null, total_fuel_kg: null }),
  ]
  const result = Log.repeatAnalysis(data)
  assert.equal(result.formalCount, 7)
  const one = result.groups.find(group => group.speed === 280)
  assert.equal(one.metrics.climb_duration_s.stats.n, 1)
  assert.equal(one.metrics.climb_duration_s.stats.sd, null)
  assert.match(one.warnings.join(' '), /样本数不足/)
  const two = result.groups.find(group => group.speed === 290)
  assert.equal(two.metrics.climb_duration_s.stats.n, 2)
  assert.ok(two.hasLargeDifference)
  assert.match(two.warnings.join(' '), /超过 3\.0% 阈值，请复核/)
  assert.doesNotMatch(two.warnings.join(' '), /离群值/)
  const three = result.groups.find(group => group.speed === 300)
  assert.equal(three.metrics.climb_duration_s.stats.n, 3)
  assert.equal(three.metrics.climb_duration_s.stats.median, 610)
  assert.ok(three.metrics.climb_duration_s.stats.mad > 0)
  assert.ok(three.metrics.climb_duration_s.stats.iqr > 0)
  assert.equal(three.metrics.climb_duration_s.magnitudeReasonable, true)
  const missing = result.groups.find(group => group.speed === 310)
  assert.equal(missing.metrics.climb_duration_s.stats.n, 0)
  assert.equal(missing.metrics.total_duration_s.stats.n, 0)
  const magnitude = Log.repeatAnalysis([repeatRun('A', 330, 100, 100), repeatRun('B', 330, 2000, 2000)])
  assert.equal(magnitude.groups[0].metrics.climb_duration_s.magnitudeReasonable, false)
  assert.match(magnitude.groups[0].warnings.join(' '), /数量级差异较大，请复核/)
  assert.equal(data.find(run => run.label === 'IAS290-Run1').label, 'IAS290-Run1')
})

test('航程不足不进入统一航程统计，趋势提示可追溯标签且不修改记录', () => {
  const data = [
    repeatRun('IAS280-Run1', 280, 700, 950, { range_status: '航程不足', total_duration_s: null, total_fuel_kg: null }),
    repeatRun('IAS290-Run1', 290, 650, 900), repeatRun('IAS300-Run1', 300, 600, 850),
    repeatRun('IAS310-Run1', 310, 550, 800), repeatRun('IAS320-Run1', 320, 500, 750),
    repeatRun('IAS300-Run2', 300, 900, 1250),
  ]
  const before = JSON.stringify(data)
  const repeats = Log.repeatAnalysis(data)
  const short = repeats.groups.find(group => group.speed === 280)
  assert.equal(short.metrics.total_duration_s.stats.n, 0)
  const trend = Log.trendAnalysis(data)
  assert.ok(trend.count >= 4)
  assert.ok(trend.speedCount >= 3)
  assert.ok(trend.warnings.every(warning => /与其他速度档的趋势不一致/.test(warning.text)))
  assert.ok(trend.warnings.every(warning => data.some(run => run.label === warning.label)))
  assert.equal(JSON.stringify(data), before)
})

test('310 KIAS 两次实验的趋势提示标为辅助证据', () => {
  const data = [
    repeatRun('IAS280-Run1', 280, 700, 950), repeatRun('IAS290-Run1', 290, 650, 900),
    repeatRun('IAS300-Run1', 300, 600, 850), repeatRun('IAS310-Run1', 310, 550, 800),
    repeatRun('IAS310-Run2', 310, 900, 1300), repeatRun('IAS320-Run1', 320, 500, 750),
  ]
  const trend = Log.trendAnalysis(data)
  const warning = trend.warnings.find(item => item.speed === 310)
  if (warning) assert.match(warning.text, /只能作为辅助证据/)
})

test('分口径阈值允许轻微爬升波动，同时识别 310-Run1 离群点和全程超差', () => {
  const data = [
    repeatRun('IAS280-Run1', 280, 568, 829),
    repeatRun('IAS280-Run2', 280, 581, 844),
    repeatRun('IAS290-Run1', 290, 574, 846),
    repeatRun('IAS300-Run1', 300, 587, 866),
    repeatRun('IAS310-Run1', 310, 611.5, 904.7, { total_duration_s: 837.3, total_fuel_kg: 1084.0 }),
    repeatRun('IAS310-Run2', 310, 595.4, 885.7, { total_duration_s: 838.1, total_fuel_kg: 1069.9 }),
    repeatRun('IAS310-Run3', 310, 599.1, 887.8, { total_duration_s: 838.9, total_fuel_kg: 1070.1 }),
    repeatRun('IAS320-Run1', 320, 609.3, 909.7),
  ]
  const g280 = Log.repeatAnalysis(data).groups.find(g => g.speed === 280)
  assert.equal(g280.metrics.climb_duration_s.large, false)
  const g310 = Log.repeatAnalysis(data).groups.find(g => g.speed === 310)
  assert.equal(g310.metrics.total_fuel_kg.large, true)
  assert.deepEqual(g310.metrics.climb_duration_s.outliers, ['IAS310-Run1'])
  assert.deepEqual(g310.metrics.climb_fuel_kg.outliers, ['IAS310-Run1'])
  const trend = Log.trendAnalysis(data)
  assert.ok(trend.warnings.some(w => w.label === 'IAS310-Run1'))
  const s = Log.insights(data, 'climb')
  assert.ok(s && s.fuelSpan > 0 && s.timeSpan > 0)
})
