'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Core = require('../core.js')
const Log = require('../logbook.js')
const { createServer } = require('../server.cjs')

async function flight(speed = 300, second = false) {
  const block = ['sim,s | pressure_altitude,ft | gs,kt | ias,kt | set,speed | mach,1 | total,kg | fuel,kg | n1_1,pcnt | n1_2,pcnt | ff_total,kg/h']
  for (let i = 0; i <= 400; i++) block.push([
    i, Math.min(35000, 10000 + Math.max(0, i - 25) * 100), 360,
    i <= 25 ? 250 : i < 220 ? speed : Math.max(265, speed - (i - 220)),
    i < 25 ? 250 : i < 220 ? speed : 0.78, i < 220 ? 0.55 : 0.78, 50800 - i, 3000 - i, 84, 84, 3600
  ].join(' | '))
  const bytes = Buffer.from('\uFEFF# 飞行记录\r\n' + [...block, '# new flight', ...block].join('\r\n') + '\r\n')
  const source = await Log.identify(bytes)
  const file = Core.parse(source.text, 'Data.txt', bytes.length)
  Object.assign(file, { digest: source.source_hash, rawHash: source.raw_sha256, gap: 15 })
  const settings = { ...Core.trialSettings, targetNm: 32, kgPerGallon: 3.1 }
  const all = Core.Fields.project(file, Core.Fields.defaultMapping(file.columns), settings)
  const key = 'pressure'
  const segment = Core.detectSegments(all, key, 15)[Number(second)]
  segment.meta = {}
  const rows = all.filter(r => r.line >= segment.startLine && r.line <= segment.endLine)
  const result = Core.analyze(rows, key, settings, 15)
  const inspection = Core.inspectClimb(rows, key, 15, result)
  const run = Log.snapshot({ file, segment, key, settings, rows, result, inspection },
    { speed, label: Log.nextLabel([], speed) + (second ? '-B' : ''), type: '正式', note: '原始日志' })
  run.quality_ok = true
  return { run, source, bytes, pair: [run.raw_sha256, bytes] }
}

async function library(t) {
  const base = path.resolve(__dirname, '../../../ai_temp')
  fs.mkdirSync(base, { recursive: true })
  const folder = fs.mkdtempSync(path.join(base, 'archive-test-'))
  const db = path.join(folder, 'flight-log.json')
  fs.writeFileSync(db, Log.encode([]))
  const server = createServer(folder)
  t.after(() => {
    server.close()
    if (path.dirname(folder) === base && path.basename(folder).startsWith('archive-test-'))
      fs.rmSync(folder, { recursive: true, force: true })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const url = origin + '/api/log'
  const headers = { origin, 'Content-Type': 'application/json', 'X-Revision': (await fetch(url)).headers.get('X-Revision') }
  const put = async (runs, files = [], checkAll = false, newFlight = false) => {
    const body = files.length ? Log.pack(runs, files) : Log.encode(runs)
    const response = await fetch(url, { method: 'PUT', headers: { ...headers, 'X-Check-All': checkAll ? '1' : '0',
      'X-New-Flight': newFlight ? '1' : '0' }, body })
    const message = await response.text()
    if (response.ok) headers['X-Revision'] = message
    return response.status
  }
  const get = hash => fetch(origin + '/api/raw/' + hash, { headers })
  return { put, get, db, raw: path.join(folder, 'raw'), read: () => Log.decode(fs.readFileSync(db, 'utf8')) }
}

test('按片段和历史参数回看，同名不同文件不串趟，原件逐字节往返', async t => {
  const a = await flight(), b = await flight(300, true), c = await flight(320)
  const { put, get, read, raw } = await library(t)
  const runs = [a.run, b.run, c.run]
  assert.equal(await put([a.run], [a.pair]), 200)
  assert.equal(await put(runs, [c.pair]), 200)
  assert.deepEqual(read(), [a.run, { ...b.run, raw_number: 2 }, c.run])
  assert.equal(fs.readdirSync(raw, { recursive: true }).filter(f => f.endsWith('.txt')).length, 3)
  const files = new Map()
  for (const f of [a,b,c]) {
    const bytes = new Uint8Array(await (await get(f.run.raw_sha256)).arrayBuffer())
    assert.ok(f.bytes.equals(bytes))
    const record = Log.replay(f.run, await Log.identify(bytes)).selected
    assert.equal(record.segment.id, f === b ? 2 : 1)
    assert.equal(record.settings.kgPerGallon, 3.1)
    assert.equal(record.settings.targetNm, 32)
    assert.equal(record.result.range.duration, f.run.total_duration_s)
    files.set(f.run.raw_sha256, bytes)
  }
  const backup = Log.unpack(Log.pack(runs, [...files]))
  assert.equal(backup.files.size, 2)
  assert.throws(() => Log.unpack(Log.pack(runs, [a.pair])), /缺少/)
  assert.throws(() => Log.replay(a.run, c.source), /不符/)
  assert.equal(await put([]), 200)
  assert.equal((await get(a.run.raw_sha256)).status, 404)
  assert.equal(fs.readdirSync(raw, { recursive: true }).filter(f => f.endsWith('.txt')).length, 3)
  const restored = await library(t)
  assert.equal(await restored.put(backup.runs, [...backup.files]), 200)
  assert.deepEqual(restored.read(), [a.run, { ...b.run, raw_number: 2 }, c.run])
})

test('手动保存不重复备份，原件命名分正式和预试，补飞不覆盖保留文件', async t => {
  const a = await flight()
  const { put, read, db, raw } = await library(t)
  const backups = path.join(path.dirname(db), 'backups')
  assert.equal(Log.rawPath(a.run), '50.8t-FL350/300/IAS300-Run1.txt')
  assert.equal(await put([a.run], [a.pair]), 200)
  assert.equal(await put(read(), [], true), 200)
  assert.equal(fs.readdirSync(backups).length, 1)
  const pilot = { ...a.run, type: '预试' }
  assert.equal(await put([pilot]), 200)
  assert.equal(Log.rawPath(pilot), '50.8t-FL350/Pilot/300/Pilot-IAS300-Run1.txt')
  assert.ok(fs.readFileSync(path.join(raw, Log.rawPath(pilot))).equals(a.bytes))
  assert.equal(await put([]), 200)
  const prior = path.join(raw, Log.rawPath(a.run))
  fs.writeFileSync(prior, '保留的旧数据')
  assert.equal(await put([a.run], [a.pair], false, true), 200)
  assert.equal(read()[0].label, 'IAS300-Run2')
  assert.equal(fs.readFileSync(prior, 'utf8'), '保留的旧数据')
  const dest = path.join(raw, Log.rawPath(read()[0]))
  assert.ok(fs.readFileSync(dest).equals(a.bytes))
  fs.unlinkSync(dest)
  assert.equal(await put(read(), [], true), 422)
})

test('拒绝缺件、错件、错误行号、改写测量值和错误 IAS，保留原表', async t => {
  const a = await flight(), c = await flight(320)
  const { put, read, get, raw } = await library(t)
  assert.equal(await put([a.run]), 422)
  assert.equal(await put([a.run], [[a.run.raw_sha256, c.bytes]]), 422)
  for (const change of [{ last_line: a.run.last_line + 1 }, { segment_first: 1 }, { target_ias_kt: 310 },
    { total_fuel_kg: 500 }, { source_hash: c.run.source_hash }])
    assert.equal(await put([{ ...a.run, ...change }], [a.pair]), 422)
  assert.throws(() => Log.decode(Log.encode([{ ...a.run, raw_sha256: '../other' }])))
  assert.deepEqual(read(), [])
  assert.equal(await put([a.run], [a.pair]), 200)
  const file = path.join(raw, Log.rawPath(a.run))
  const broken = Buffer.from(a.bytes)
  broken[10] ^= 1
  fs.writeFileSync(file, broken)
  assert.equal((await get(a.run.raw_sha256)).status, 422)
  assert.equal(await put([a.run], [a.pair]), 422)
  assert.ok(fs.readFileSync(file).equals(broken))
  fs.unlinkSync(file)
  assert.equal(await put([a.run], [a.pair]), 200)
  assert.ok(fs.readFileSync(file).equals(a.bytes))
})

test('替换总表失败时撤回本次新原件，不动既有原件，解除写锁', async t => {
  const a = await flight(), c = await flight(320)
  const { put, raw, db, read } = await library(t)
  assert.equal(await put([a.run], [a.pair]), 200)
  const rename = fs.renameSync
  const mock = t.mock.method(fs, 'renameSync', (source, dest) => {
    if (dest === db) throw Error('模拟总表被占用')
    return rename(source, dest)
  })
  assert.equal(await put([a.run, c.run], [c.pair]), 500)
  mock.mock.restore()
  assert.deepEqual(read(), [a.run])
  assert.ok(fs.readFileSync(path.join(raw, Log.rawPath(a.run))).equals(a.bytes))
  assert.ok(!fs.existsSync(path.join(raw, Log.rawPath(c.run))))
  assert.equal(fs.existsSync(db + '.lock'), false)
  assert.equal(await put([a.run, c.run], [c.pair]), 200)
})
