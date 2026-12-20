'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createServer } = require('../server.cjs')
const Log = require('../logbook.js')

test('项目总表保留旧版记录，写前备份，拒绝过期版本和损坏文件', async t => {
  const temp = path.resolve(__dirname, '../../../ai_temp')
  fs.mkdirSync(temp, { recursive: true })
  const folder = fs.mkdtempSync(path.join(temp, 'log-test-'))
  const file = path.join(folder, 'flight-log.json')
  const server = createServer(folder)
  t.after(() => {
    server.close()
    if (path.dirname(folder) === temp && path.basename(folder).startsWith('log-test-'))
      fs.rmSync(folder, { recursive: true, force: true })
  })
  const old = { label: 'IAS300-Run1', batch: '50.8 t', type: '正式', source_hash: 'sample-1', first_line: 50,
    last_line: 650, altitude: 'pressure', lower_ft: 10000, upper_ft: 35000, target_ias_kt: 300, target_mach: 0.78,
    mach_state: 'selected', target_nm: 100, range_status: '记录不足', climb_duration_s: 610, climb_fuel_kg: 900,
    total_duration_s: null, total_fuel_kg: null }
  const previous = Log.encode([old])
  fs.writeFileSync(file, previous)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const url = origin + '/api/log'
  const response = await fetch(url)
  assert.equal(await response.text(), previous)
  const headers = { origin, 'Content-Type': 'application/json', 'X-Revision': response.headers.get('X-Revision') }
  const put = body => fetch(url, { method: 'PUT', headers, body })
  assert.equal((await put('{}')).status, 400)
  const next = Log.encode([old, { ...old, source_hash: 'sample-2', label: 'IAS300-Run2', climb_integrated_kg: 899.5 }])
  assert.equal((await put(next)).status, 200)
  assert.equal((await put(previous)).status, 409)
  assert.equal(fs.readFileSync(file, 'utf8'), next)
  const backups = path.join(folder, 'backups')
  const copies = fs.readdirSync(backups)
  assert.equal(copies.length, 1)
  assert.equal(fs.readFileSync(path.join(backups, copies[0]), 'utf8'), previous)
})
