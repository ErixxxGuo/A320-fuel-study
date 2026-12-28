'use strict'
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const Log = require('./logbook.js')
const project = path.resolve(__dirname, '../../experiments/实验数据库')
const assets = new Set(['index.html','style.css','app.js','core.js','charts.js','fields.js','logbook.js','review.js','route.svg','sample.js'])
const types = { html:'text/html', js:'text/javascript', svg:'image/svg+xml', css:'text/css' }
const version = data => createHash('sha256').update(data).digest('hex')
const maxLog = 16 * 1024 * 1024
const sampleHash = version(Log.normalize(require('./sample.js').data))

function invalid(message) {
  throw Object.assign(Error(message), { status: 422 })
}

function verify(bytes, run) {
  if (bytes.length !== run.raw_bytes || version(bytes) !== run.raw_sha256 ||
      version(Log.normalize(new TextDecoder().decode(bytes))) !== run.source_hash)
    invalid('原始 TXT 校验失败，请核对原件或完整备份。')
}

function verifyMeasurement(bytes, run) {
  if (run.source_hash === sampleHash) invalid('合成示例不能入库。')
  let record
  try {
    record = Log.replay(run, { text: new TextDecoder().decode(bytes), source_hash: run.source_hash, raw_sha256: run.raw_sha256 }).selected
  } catch { invalid('原始 TXT 无法复现该趟飞行，请核对文件、片段和起止行。') }
  const measured = Log.snapshot(record, { label: run.label, speed: run.target_ias_kt, note: '', type: run.type })
  const issue = Log.checklist(record, run.target_ias_kt).find(item => item.critical && !item.ok)
  if (issue) invalid('原始 TXT 复核未通过。' + issue.label + '。' + issue.detail)
  const snapshot = JSON.parse(JSON.stringify(measured))
  if (run.quality_ok !== true || Object.keys(snapshot).some(k =>
    !['saved_at','note','quality_ok'].includes(k) && snapshot[k] !== run[k]))
    invalid('原始 TXT 复算结果与入库数据不一致。')
}

function createServer(folder = project) {
  const db = path.join(folder, 'flight-log.json')
  const backups = path.join(folder, 'backups')
  const raw = path.join(folder, 'raw')
  const legacyPath = run => path.join(raw, run.raw_sha256 + '.txt')
  function rawPath(run, number, create = false) {
    const parts = Log.rawPath(run, number).split('/')
    const name = parts.pop()
    let dir = raw
    for (const part of ['', ...parts]) {
      dir = path.join(dir, part)
      if (create && !fs.existsSync(dir)) fs.mkdirSync(dir)
      if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory()) invalid('原件目录无效。')
    }
    return path.join(dir, name)
  }
  function ensureDirectory(dir) {
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.lstatSync(dir).isDirectory()) invalid('实验库子目录无效。')
  }
  function readRaw(run, file = rawPath(run)) {
    if (!fs.existsSync(file)) file = legacyPath(run)
    if (!fs.existsSync(file)) invalid('原始 TXT 缺失，请合并完整备份恢复。')
    const stat = fs.lstatSync(file)
    if (!fs.lstatSync(raw).isDirectory() || !stat.isFile() || stat.size !== run.raw_bytes)
      invalid('原始 TXT 文件或大小异常。')
    const bytes = fs.readFileSync(file)
    verify(bytes, run)
    return bytes
  }
  function load() {
    const text = fs.readFileSync(db, 'utf8')
    Log.decode(text)
    return text
  }
  // 同一个进程中同步校验和替换。若另一个启动窗口正在写入，保留两边原始状态。
  function save(expected, next, files, checkAll, newFlight) {
    const file = db + '.lock'
    const token = fs.openSync(file, 'wx')
    const temp = db + '.' + randomUUID() + '.tmp'
    const created = []
    let committed = false
    try {
      const old = load()
      if (version(old) !== expected) return false
      const previous = Log.decode(old)
      const pending = new Map()
      const reserved = new Set()
      const sources = new Map()
      for (const run of next) {
        const prior = previous.find(r => Log.sameFlight(r, run))
        if (!run.raw_sha256) {
          if (prior?.raw_sha256) invalid('不能取消原件关联。')
          continue // 兼容旧版摘要
        }
        const hash = run.raw_sha256
        const bytes = files.get(hash)
        if (bytes) verify(bytes, run)
        const unchanged = prior && Object.keys({ ...prior, ...run }).every(k =>
          ['label','note','type','raw_number'].includes(k) || prior[k] === run[k])
        const sameName = prior?.raw_sha256 === hash && prior.label === run.label && prior.type === run.type &&
          prior.target_ias_kt === run.target_ias_kt
        const preferred = Log.rawNumber(run)
        let number = (sameName ? prior.raw_number : prior ? null : run.raw_number) ?? preferred ?? 1
        let dest = rawPath(run, number)
        const current = sameName && dest === rawPath(prior)
        const autoLabel = newFlight && !prior && preferred && next.at(-1) === run
        const labelFor = n => run.label.replace(/Run\d+$/, 'Run' + n)
        if (!current) {
          while (reserved.has(dest) || (fs.existsSync(dest) && !matches(dest, run)) ||
              (autoLabel && next.some(r => r !== run && r.label === labelFor(number)))) {
            if (++number > 999999999) invalid('原件序号已用完。')
            dest = rawPath(run, number)
          }
        }
        if (autoLabel) run.label = labelFor(number)
        if (number !== Log.rawNumber(run)) run.raw_number = number
        else delete run.raw_number
        reserved.add(dest)
        const exists = fs.existsSync(dest)
        if (current && exists && unchanged && !bytes && !checkAll) continue
        const original = previous.find(r => r.raw_sha256 === hash && fs.existsSync(rawPath(r)))
        const source = exists ? readRaw(run, dest) : bytes ?? sources.get(hash) ??
          (original ? readRaw(original) : fs.existsSync(legacyPath(run)) ? readRaw(run) : null)
        if (!source) invalid('缺少原始 TXT，请合并包含原件的完整备份。')
        verify(source, run)
        if (!unchanged) verifyMeasurement(source, run)
        sources.set(hash, source)
        if (!exists) pending.set(rawPath(run, number, true), source)
      }
      const data = Log.encode(next)
      if (Buffer.byteLength(data) > maxLog) invalid('总表超过 16 MiB。')
      if (old !== data) {
        ensureDirectory(backups)
        const stamp = new Date().toISOString().replace(/:/g, '-')
        fs.writeFileSync(path.join(backups, stamp + '-' + randomUUID().slice(0,8) + '.json'), old, { flag: 'wx', flush: true })
      }
      fs.writeFileSync(temp, data, { flag: 'wx', flush: true })
      for (const [dest, bytes] of pending) {
        const staging = path.join(raw, randomUUID() + '.tmp')
        try {
          fs.writeFileSync(staging, bytes, { flag: 'wx', flush: true })
          fs.linkSync(staging, dest)
          created.push(dest)
        } finally {
          if (fs.existsSync(staging)) fs.unlinkSync(staging)
        }
      }
      fs.renameSync(temp, db)
      committed = true
      return data
    } finally {
      try {
        if (!committed) for (const file of created) fs.unlinkSync(file)
        if (fs.existsSync(temp)) fs.unlinkSync(temp)
      } finally {
        fs.closeSync(token)
        fs.unlinkSync(file)
      }
    }
  }
  function matches(file, run) {
    const stat = fs.lstatSync(file)
    return stat.isFile() && stat.size === run.raw_bytes && version(fs.readFileSync(file)) === run.raw_sha256
  }
  function listRawFiles(dir = raw, prefix = '') {
    if (!fs.existsSync(dir)) return []
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const relative = prefix ? prefix + '/' + entry.name : entry.name
      const target = path.join(dir, entry.name)
      if (entry.isDirectory()) return listRawFiles(target, relative)
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.txt')) return []
      const stat = fs.statSync(target)
      return [{ path: relative, size: stat.size, modified: stat.mtime.toISOString() }]
    })
  }
  function rawFileByRelative(relative) {
    if (typeof relative !== 'string' || !relative || relative.includes('\0')) invalid('原始 TXT 路径无效。')
    const normalized = relative.replaceAll('\\', '/').split('/').filter(Boolean)
    if (!normalized.length || normalized.some(part => part === '.' || part === '..')) invalid('原始 TXT 路径无效。')
    const file = path.resolve(raw, ...normalized)
    if (file !== raw && !file.startsWith(raw + path.sep)) invalid('原始 TXT 路径无效。')
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile() || !file.toLowerCase().endsWith('.txt')) invalid('原始 TXT 不存在。')
    return fs.readFileSync(file)
  }
  const server = http.createServer(async (req, res) => {
    const host = '127.0.0.1:' + server.address().port
    const send = (code, message, type = 'text/plain') => {
      res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' })
      res.end(message)
    }
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host))
      return send(403, '仅限本机网页。')
    try {
      const pathname = req.url.split('?')[0]
      const asset = pathname === '/' ? 'index.html' : pathname.slice(1)
      if (req.method === 'GET' && assets.has(asset))
        return send(200, fs.readFileSync(path.join(__dirname, asset)), types[asset.split('.').at(-1)])
      const match = /^\/api\/raw\/([0-9a-f]{64})$/.exec(pathname)
      if (req.method === 'GET' && match) {
        const data = load()
        if (version(data) !== req.headers['x-revision']) return send(409, '实验库已更新，请刷新后重试。')
        const run = Log.decode(data).find(r => r.raw_sha256 === match[1])
        if (!run) return send(404, '当前实验库没有对应的原件。')
        return send(200, readRaw(run), 'application/octet-stream')
      }
      if (req.method === 'GET' && pathname === '/api/raw-files')
        return send(200, JSON.stringify(listRawFiles(raw)), 'application/json')
      if (req.method === 'GET' && pathname === '/api/raw-file') {
        const relative = new URL(req.url, 'http://' + host).searchParams.get('path')
        return send(200, rawFileByRelative(relative), 'application/octet-stream')
      }
      if (pathname !== '/api/log') return send(404, '没有找到此页面。')
      if (req.method === 'GET') {
        const data = load()
        res.setHeader('X-Revision', version(data))
        res.setHeader('X-Raw-Layout', 'runs')
        return send(200, data, 'application/json')
      }
      if (req.method !== 'PUT' || !req.headers.origin || req.headers['content-type'] !== 'application/json')
        return send(403, '请求无效。')
      const chunks = []
      let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > Log.maxArchive) return send(413, '备份超过 192 MiB。')
        chunks.push(chunk)
      }
      let payload
      try { payload = Log.unpack(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)), { partial: true }) }
      catch { return send(400, '总表或备份数据无效。') }
      const data = save(req.headers['x-revision'], payload.runs, payload.files,
        req.headers['x-check-all'] === '1', req.headers['x-new-flight'] === '1')
      if (!data)
        return send(409, '其他窗口已更新总表，请刷新后重试。')
      if (req.headers.accept === 'application/json') {
        res.setHeader('X-Revision', version(data))
        return send(200, data, 'application/json')
      }
      return send(200, version(data))
    } catch (error) {
      if (error.status === 422) return send(422, error.message)
      if (error.code === 'EEXIST') return send(409, '实验库正在写入，请稍后刷新再试。')
      console.error(error.message)
      return send(500, '实验库读写失败，请检查文件占用和启动窗口。')
    }
  })
  return server
}

module.exports = { createServer }
if (require.main === module) {
  const server = createServer()
  server.listen(0, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:' + server.address().port + '/'
    console.log('dataReader  ' + url)
    console.log('使用时请保留这个窗口。完成后关闭窗口即可停止服务。')
    if (process.argv.includes('--open')) spawn('explorer.exe', [url], { windowsHide: true, stdio: 'ignore' }).unref()
  })
}
