function DataReaderReview(ui) {
  'use strict'
  const { $, element, table, button, field, options, download, render, analyze, updateSettings, fmt, altLabel } = ui
  const Log = globalThis.DataReaderLog
  const Core = globalThis.DataReader
  const { finite } = Core
  const key = 'dataReader/runs-v1'
  const chart = new DataReaderCharts.Plot($('book-chart'), $('book-hover'))
  const drafts = new WeakMap()
  const unit = (n, suffix, digits = 2) => finite(n) ? n.toFixed(digits) + ' ' + suffix : '—'
  const ft = n => finite(n) ? fmt(Math.round(n)) + ' ft' : '—'
  const csv = (rows, name, verifiedOnly = false) => {
    const exportable = rows.filter(row => verifiedOnly ? row.quality_ok === true : row.quality_ok !== false)
    const columns = [...new Set(exportable.flatMap(row => Object.keys(row)))]
    download(Core.csv(columns, exportable.map(r => columns.map(k => r[k]))), 'text/csv;charset=utf-8', name)
  }
  let runs = [], handle = null, original = null, readError = '', busy = false
  let rawDates = new Map()

  const projectMode = location.hostname === '127.0.0.1' && location.protocol === 'http:'
  const locationHint = 'experiments/实验数据库/flight-log.json'
  let revision = null
  async function loadRawDates() {
    if (!projectMode) return
    try {
      const response = await fetch('/api/raw-files')
      if (!response.ok) return
      const files = await response.json()
      rawDates = new Map(files.map(item => [item.path, item.modified]))
    } catch { /* 不影响主表显示 */ }
  }
  async function loadProject() {
    readError = '正在读取实验库…'
    const response = await fetch('/api/log')
    if (!response.ok || !response.headers.has('X-Revision')) throw Error('请通过「启动 dataReader.cmd」打开。')
    if (response.headers.get('X-Raw-Layout') !== 'runs') throw Error('旧版服务仍在运行，请重新启动 dataReader。')
    runs = Log.decode(await response.text())
    revision = response.headers.get('X-Revision')
    readError = ''
    await loadRawDates()
  }

  function showStorage() {
    const info = $('storage-info')
    info.textContent = readError || (projectMode ? locationHint :
      handle ? '已连接 ' + handle.name :
      '请用「启动 dataReader.cmd」连接项目库')
    info.title = projectMode ? '自动保存已开启；修改前的总表备份在 experiments/实验数据库/backups/' : ''
    $('connect').hidden = projectMode || !window.showOpenFilePicker
    $('restore-raw').hidden = !projectMode
    $('restore').disabled = !revision && !handle
    $('save-book').disabled = busy || (!revision && !handle)
  }

  if (!projectMode) {
    try {
      const previous = localStorage.getItem(key)
      if (previous && Log.decode(previous).length) {
        $('legacy').hidden = false
        $('legacy').onclick = () => download(previous, 'application/json', 'legacy-runs.json')
      }
    } catch { /* 不影响文件库 */ }
  }

  // 连接文件时只写该表。写入前核对版本，防止用旧页面覆盖在别处追加的实验。
  async function commit(next, files = [], { checkAll = false, newFlight = false } = {}) {
    if (busy) throw Error('上一次保存还在进行中。')
    if (readError) throw Error(readError)
    busy = true
    $('save-book').disabled = true
    try {
      const data = files.length ? Log.pack(next, files) : Log.encode(next)
      if (handle) {
        if (files.length) throw Error('保存原件请使用「启动 dataReader.cmd」。')
        if (await (await handle.getFile()).text() !== original) throw Error('文件已在别处更新，请重新连接。')
        const writer = await handle.createWritable()
        try {
          await writer.write(data)
          await writer.close()
        } catch (error) {
          await writer.abort().catch(() => {})
          throw error
        }
      } else if (revision) {
        const response = await fetch('/api/log', { method: 'PUT', body: data,
          headers: { 'Content-Type': 'application/json', 'X-Revision': revision, Accept: 'application/json',
            'X-Check-All': checkAll ? '1' : '0', 'X-New-Flight': newFlight ? '1' : '0' } })
        if (!response.ok) throw Error(await response.text())
        next = Log.decode(await response.text())
        revision = response.headers.get('X-Revision')
      } else throw Error('请先连接实验库。')
      runs = next
      if (handle) original = data
      if (projectMode) await loadRawDates()
    } finally {
      busy = false
      $('save-book').disabled = !revision && !handle
    }
  }

  function notify(text) { $('book-message').textContent = text }
  function switchPage(library) {
    $('review-page').hidden = library
    $('library').hidden = !library
    $('review-tab').setAttribute('aria-pressed', String(!library))
    $('library-tab').setAttribute('aria-pressed', String(library))
    if (library) {
      ui.exitArchive()
      renderLibrary()
    }
    window.scrollTo(0, 0)
  }

  $('review-tab').onclick = () => switchPage(false)
  $('library-tab').onclick = () => switchPage(true)
  $('return-book').onclick = $('library-tab').onclick
  async function getRaw(run, expected) {
    const response = await fetch('/api/raw/' + run.raw_sha256, { headers: { 'X-Revision': expected } })
    if (!response.ok) throw Error(await response.text())
    const bytes = new Uint8Array(await response.arrayBuffer())
    const source = await Log.identify(bytes)
    Log.checkSource(run, source)
    if (revision !== expected || busy) throw Error('实验库正在更新，请重试。')
    return { bytes, source }
  }

  let opening = 0
  async function viewRun(run) {
    const request = ++opening
    try {
      notify('正在读取 ' + run.label + '…')
      const { bytes, source } = await getRaw(run, revision)
      if (request !== opening || $('library').hidden || Log.condition(run) !== $('conditions').value) return
      notify('')
      ui.openArchive(run, source, bytes)
      switchPage(false)
    } catch (error) {
      if (request === opening) notify('无法回看 ' + run.label + '。' + error.message)
    }
  }

  async function fullBackup() {
    const expected = revision
    const snapshot = runs
    const files = new Map()
    $('full-backup').disabled = true
    try {
      let size = 0
      for (const run of snapshot) {
        if (!run.raw_sha256) continue
        if (files.has(run.raw_sha256)) continue
        size += 4 * Math.ceil(run.raw_bytes / 3)
        if (size > Log.maxArchive) throw Error('备份超过 192 MiB，请复制整个实验数据库文件夹。')
        notify('正在核对 ' + run.label + ' 的原件…')
        files.set(run.raw_sha256, (await getRaw(run, expected)).bytes)
      }
      const legacy = snapshot.filter(run => !run.raw_sha256).length
      if (legacy && !confirm(legacy + ' 趟旧版记录只有摘要，其他记录包含原始 TXT。继续备份？')) {
        notify('')
        return
      }
      download(Log.pack(snapshot, [...files]), 'application/json', 'flight-archive-' +
        new Date().toISOString().replaceAll(':', '-') + '.json')
      notify('已生成备份，共 ' + snapshot.length + ' 趟，' + files.size + ' 个原始 TXT。' +
        (legacy ? legacy + ' 趟旧记录只有摘要。' : ''))
    } catch (error) { notify('备份失败。' + error.message) }
    finally { $('full-backup').disabled = !runs.length }
  }
  $('full-backup').onclick = fullBackup
  function restoredRecord(bytes, sourcePath, label, type, note) {
    const text = new TextDecoder().decode(bytes)
    const source = { text, source_hash: null, raw_sha256: null }
    const file = Core.parse(text, sourcePath.split('/').at(-1), bytes.length)
    file.mapping = Core.Fields.defaultMapping(file.columns)
    file.settings = { ...Core.trialSettings }
    file.key = Core.altitudeKey(file.mapping, file.settings)
    file.digest = null
    file.rawHash = null
    const rows = Core.markHeightSpikes(Core.Fields.project(file, file.mapping, file.settings), file.key)
    file.gap = Core.gapThreshold(rows, file.settings)
    file.records = Core.detectSegments(rows, file.key, file.gap).map((range, index) => {
      const samples = rows.filter(row => row.line >= range.startLine && row.line <= range.endLine)
      const segment = { ...range, id: index + 1, meta: {} }
      const result = Core.analyze(samples, file.key, file.settings, file.gap, file.warnings)
      return { file, segment, key: file.key, rows: samples, info: Core.describe(samples, file.key, file.gap),
        settings: file.settings, result, status: result.status,
        inspection: Core.inspectClimb(samples, file.key, file.gap, result) }
    })
    const record = Core.recommend(file.records)?.record
    if (!record) throw Error('原始 TXT 没有可分析的飞行片段。')
    return { record, bytes }
  }
  async function restoreRaw() {
    if (!revision || busy) return
    const dialog = element('dialog', null, 'raw-restore')
    const form = element('form', null, 'approve-form')
    form.method = 'dialog'
    form.append(element('h2', '从原始 TXT 恢复记录', 'full'),
      element('p', '文件列表来自 experiments/实验数据库/raw/。已在总表中的原始 TXT 会标记为已入库。', 'muted'))
    const list = element('div', null, 'raw-restore-list')
    form.append(list)
    const close = button('关闭', () => dialog.close())
    form.append(close)
    dialog.append(form)
    document.body.append(dialog)
    dialog.showModal()
    try {
      const response = await fetch('/api/raw-files')
      if (!response.ok) throw Error(await response.text())
      const files = await response.json()
      if (!files.length) {
        list.append(element('p', '原始 TXT 文件夹为空。', 'muted'))
        return
      }
      for (const item of files.toReversed()) {
        const used = runs.some(run => {
          try { return run.raw_sha256 && Log.rawPath(run) === item.path }
          catch { return false }
        })
        const row = element('div', null, 'raw-restore-item')
        const choose = button('', async () => {
          choose.disabled = true
          try {
            const result = await fetch('/api/raw-file?path=' + encodeURIComponent(item.path))
            if (!result.ok) throw Error(await result.text())
            const bytes = new Uint8Array(await result.arrayBuffer())
            const identified = await Log.identify(bytes)
            const existing = runs.find(run => run.raw_sha256 === identified.raw_sha256)
            if (existing) throw Error('这份 TXT 已经对应 ' + existing.label + '，无需重复保存。')
            const match = /(?:^|\/)IAS([0-9]+(?:\.[0-9]+)?)-Run([0-9]+)\.txt$/i.exec(item.path)
            const pilot = /(?:^|\/)Pilot\//i.test(item.path) || /(?:^|\/)Pilot-IAS/i.test(item.path)
            const speed = match ? Number(match[1]) : null
            if (!finite(speed)) throw Error('无法从文件名识别目标 IAS，请先按 IASxxx-RunN.txt 命名。')
            const label = (pilot ? 'Pilot-' : '') + 'IAS' + speed + '-Run' + (match?.[2] ?? '1')
            if (runs.some(run => run.label === label)) throw Error('标签 ' + label + ' 已存在，请先处理标签冲突。')
            const type = pilot ? '已剔除' : '正式'
            const { record } = restoredRecord(bytes, item.path, label, type, '')
            record.file.digest = identified.source_hash
            record.file.rawHash = identified.raw_sha256
            const run = Log.snapshot(record, { label, speed, type, note: '' })
            run.quality_ok = true
            const checks = Log.checklist(record, speed)
            const warnings = checks.filter(check => !check.ok).map(check => check.label + '待核对。' + check.detail)
            run.review_notes = warnings.join(' ')
            if (warnings.length && !confirm('这份原始 TXT 有待核对项目，仍保存为' + type + '记录吗？\n' + warnings.join('\n'))) return
            await commit(Log.merge(runs, [run]), [[run.raw_sha256, bytes]], { newFlight: true })
            dialog.close()
            render()
            renderLibrary(Log.condition(run))
            notify('已从原始 TXT 恢复 ' + run.label + '。')
          } catch (error) {
            notify('恢复失败。' + error.message)
            choose.disabled = false
          }
        }, false)
        choose.append(element('strong', item.path), element('span', fmt(item.size / 1024) + ' KiB'))
        if (used) choose.disabled = true
        row.append(choose, element('span', used ? '已入库' : '可恢复'))
        list.append(row)
      }
    } catch (error) {
      list.replaceChildren(element('p', '无法读取原始 TXT 文件夹。' + error.message, 'review-hint'))
    }
  }
  $('restore-raw').onclick = restoreRaw
  async function connect() {
    if (busy) return
    try {
      const [file] = await window.showOpenFilePicker({ types: [{ description: '实验总表', accept: { 'application/json': ['.json'] } }] })
      const data = await (await file.getFile()).text()
      const parsed = Log.decode(data)
      if (busy) return
      runs = parsed
      original = data
      handle = file
      readError = ''
      notify('')
      render()
      renderLibrary()
    } catch (error) {
      if (error.name !== 'AbortError') {
        notify('未连接。' + error.message)
        if ($('library').hidden) $('message').textContent = '未连接。' + error.message
      }
    }
  }
  $('connect').onclick = connect
  $('save-book').onclick = async () => {
    if (busy) return
    notify('正在保存…')
    try {
      await commit(runs, [], { checkAll: true })
      render()
      renderLibrary()
      notify('已保存 ' + runs.length + ' 趟 · ' + new Date().toLocaleTimeString('zh-CN') +
        (revision ? ' · 已核对 ' + runs.filter(run => run.raw_sha256).length + ' 趟原件' : ' · 仅总表'))
    } catch (error) { notify('保存失败。' + error.message) }
  }
  $('backup').onclick = () => download(Log.encode(runs), 'application/json', 'flight-log.json')
  $('book-csv').onclick = () => csv(runs.map(run => ({ ...run,
    raw_path: run.raw_sha256 ? 'raw/' + Log.rawPath(run) : '' })), 'flight-log.csv', true)
  $('restore').onclick = () => $('restore-file').click()
  $('restore-file').onchange = async event => {
    const file = event.target.files[0]
    if (!file) return
    event.target.value = ''
    try {
      if (file.size > Log.maxArchive) throw Error('备份超过 192 MiB。')
      const { runs: incoming, files } = Log.unpack(await file.text())
      if (handle && (files.size || incoming.some(run => run.raw_sha256)))
        throw Error('合并带原件的记录请使用「启动 dataReader.cmd」。')
      const next = Log.merge(runs, incoming)
      const count = next.length - runs.length
      if (!count && !files.size) return notify('没有新记录。')
      const legacy = incoming.filter(r => !r.raw_sha256).length
      if (!confirm('追加 ' + count + ' 趟记录，核对并补齐 ' + files.size + ' 个原件？' +
          (legacy ? '\n含 ' + legacy + ' 趟旧版摘要，无法回看。' : ''))) return
      await commit(next, [...files])
      render()
      renderLibrary()
      notify('已合并 ' + count + ' 趟，核对 ' + files.size + ' 个原件。')
    } catch (error) { notify('合并失败。' + error.message) }
  }

  async function remove(run) {
    if (!confirm('从当前实验库移除 ' + run.label + '？原始 TXT 会保留。')) return
    try {
      await commit(runs.filter(r => r !== run))
      render()
      renderLibrary()
      notify('已移除 ' + run.label + '。')
    } catch (error) { notify('移除失败。' + error.message) }
  }

  const typeText = type => Log.isExcluded(type) ? '已剔除' : '正式'
  const formatDate = iso => {
    if (!iso) return '—'
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return '—'
    const pad = n => String(n).padStart(2, '0')
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
  }
  const formatDateTime = iso => {
    if (!iso) return '—'
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return '—'
    const pad = n => String(n).padStart(2, '0')
    return formatDate(iso) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
  }
  const runFileDate = run => {
    if (run.raw_sha256) {
      try {
        const direct = rawDates.get(Log.rawPath(run))
        if (direct) return { iso: direct, source: '原件修改时间' }
      } catch { /* ignore */ }
    }
    return { iso: run.saved_at || null, source: '记录时间' }
  }
  const parseRunOrder = label => {
    const match = /Run(\d+)$/i.exec(label)
    return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER
  }
  const sortRuns = (a, b) => {
    const oa = parseRunOrder(a.label), ob = parseRunOrder(b.label)
    return oa !== ob ? oa - ob : a.label.localeCompare(b.label, 'en', { numeric: true })
  }

  function edit(run) {
    const dialog = element('dialog', null, 'run-edit')
    const form = element('form', null, 'approve-form')
    form.append(element('h2', '实验记录', 'full'))
    const facts = element('details', null, 'full checks')
    facts.append(element('summary', '来源与核对数据'))
    const data = element('dl')
    for (const [name, value] of [['原始文件', run.source], ['爬升行号', run.first_line + '–' + run.last_line],
      ['初始质量', unit(run.initial_mass_kg, 'kg')], ['速度转换', Log.machLabels[run.mach_state]],
      ['爬升流量积分', unit(run.climb_integrated_kg, 'kg')], ['爬升差值', unit(run.climb_delta_kg, 'kg')],
      ['全程流量积分', unit(run.total_integrated_kg, 'kg')], ['全程差值', unit(run.total_delta_kg, 'kg')]]) {
      data.append(element('dt', name), element('dd', value))
    }
    facts.append(data)
    form.append(facts)
    const speed = field(form, 'speed', '目标 IAS (kt)', run.target_ias_kt, 'number', { required: '', min: 1 })
    const label = field(form, 'label', '实验标签', run.label, 'text', { required: '' })
    field(form, 'batch', '同条件批次', run.batch, 'text', { readonly: '' })
    const type = field(form, 'type', '记录类型', typeText(run.type), ['正式', '已剔除'])
    const note = field(form, 'note', '备注', run.note, 'textarea')
    const message = element('p', run.review_notes, 'full review-hint')
    const save = element('button', '保存修改', 'primary')
    form.append(message, button('取消', () => dialog.close()), save)
    form.onsubmit = async event => {
      event.preventDefault()
      if (busy || !runs.includes(run)) return
      const revised = { ...run, target_ias_kt: speed.valueAsNumber, label: label.value.trim(),
        type: type.value, note: note.value.trim() }
      if (run.type !== '正式' && revised.type === '正式' && !confirm('已核对条件，纳入正式比较？')) return
      save.disabled = true
      try {
        if (run.raw_sha256 && revised.target_ias_kt !== run.target_ias_kt) {
          if (!revision) throw Error('修改速度请使用「启动 dataReader.cmd」复核原件。')
          const { source } = await getRaw(run, revision)
          const record = Log.replay(run, source).selected
          const checks = Log.checklist(record, revised.target_ias_kt)
          const issue = checks.find(item => item.critical && !item.ok)
          if (issue) throw Error(issue.label + '。' + issue.detail)
          const current = Log.snapshot(record, { label: revised.label, speed: revised.target_ias_kt,
            note: revised.note, type: revised.type })
          revised.target_ias_state = current.target_ias_state
          revised.target_ias_worst_kt = current.target_ias_worst_kt
          const warnings = checks.filter(item => !item.ok).map(item => item.label + '待核对。' + item.detail)
          if (Log.suggest(record.inspection) !== revised.target_ias_kt) warnings.push('登记速度与识别结果不同')
          revised.review_notes = warnings.join(' ')
          if (warnings.length && revised.type === '正式' && !confirm(revised.review_notes + '\n仍作为正式实验保存？')) return
        }
        await commit(Log.merge([], runs.map(r => r === run ? revised : r)))
        dialog.close()
        render()
        renderLibrary(Log.condition(revised))
        notify('已更新 ' + revised.label + '。')
      } catch (error) {
        message.textContent = '未保存。' + error.message
      } finally {
        save.disabled = false
      }
    }
    dialog.append(form)
    document.body.append(dialog)
    dialog.onclose = () => dialog.remove()
    dialog.showModal()
  }

  function renderLibrary(preferred = $('conditions').value) {
    showStorage()
    $('backup').disabled = !runs.length
    $('full-backup').hidden = !projectMode
    $('full-backup').disabled = !runs.length
    $('book-csv').disabled = !runs.some(run => run.quality_ok === true)
    $('book-data').hidden = !runs.length
    if (!runs.length) {
      if (!$('book-message').textContent) notify('还没有实验。导入 data.txt 后，在单趟分析中确认入库。')
      return
    }
    const groups = new Map(runs.map(r => [Log.condition(r),
      r.batch + ' / ' + altLabel(r.altitude) + ' ' + fmt(r.lower_ft) + '–' + ft(r.upper_ft) +
      ' / M' + r.target_mach + ' / ' + (r.target_nm ? r.target_nm + ' NM' : '无截断')]))
    options($('conditions'), [...groups], groups.has(preferred) ? preferred : Log.condition(runs.at(-1)))
    analyzeBook()
  }

  function analyzeBook() {
    const subset = runs.filter(r => Log.condition(r) === $('conditions').value)
    if (!subset.length) return
    const distance = subset[0].target_nm
    $('metric').options[0].disabled = !distance
    $('metric').options[0].textContent = distance ? distance + ' NM 全程' : '未设统一航程'
    if (!distance) $('metric').value = 'climb'
    const metric = $('metric').value
    const { means, frontier } = Log.compare(subset, metric)
    const name = metric === 'total' ? distance + ' NM 全程' : '纯爬升'
    const allOnFrontier = means.length > 1 && frontier.length === means.length
    const isTradeoff = means.length > 1 && frontier.length > 1
    const baseline = means.find(m => m.speed === 300) ?? means[0]
    const marginalCost = new Map()
    const costFromBase = new Map()
    for (let i = 1; i < means.length; i++) {
      const a = means[i - 1], b = means[i]
      const dt = b.duration - a.duration
      const df = b.fuelUsed - a.fuelUsed
      if (dt < 0) marginalCost.set(b.speed, df / (-dt / 60))
    }
    if (baseline) {
      for (const m of means) {
        if (m === baseline) continue
        const dt = m.duration - baseline.duration
        const df = m.fuelUsed - baseline.fuelUsed
        costFromBase.set(m.speed, { dt, df, rate: dt !== 0 ? Math.abs(df / (dt / 60)) : null })
      }
    }
    $('book-title').textContent = name + '的时间与耗油'
    const point = m => {
      const rel = costFromBase.get(m.speed)
      const mc = marginalCost.get(m.speed)
      const parts = [m.speed + ' KIAS · ' + m.count + ' 趟均值', unit(m.duration, 's') + ' / ' + unit(m.fuelUsed, 'kg')]
      if (rel) {
        const s = rel.dt >= 0 ? '+' : ''
        const sf = rel.df >= 0 ? '+' : ''
        parts.push('相对 ' + baseline.speed + ' kt：' + s + rel.dt.toFixed(1) + ' s / ' + sf + rel.df.toFixed(1) + ' kg')
      }
      if (finite(mc)) parts.push('边际代价：' + mc.toFixed(1) + ' kg/min（相对前一档）')
      return { x: m.duration, y: m.fuelUsed, caption: m.speed + ' kt', label: parts.join('\n') }
    }
    const series = means.length ? [
      { name: '速度趋势连线', color: isTradeoff ? '#0d89a0' : '#1b56a8', width: 2.2, points: means.map(point) },
      { name: '速度档均值', markers: true, color: '#1b56a8', points: means.map(point) },
    ] : []
    if (!allOnFrontier && frontier.length > 0 && frontier.length < means.length) {
      series.splice(1, 0, { name: '帕累托最优点', markers: true, color: '#0d89a0', width: 2.6, points: frontier.map(point) })
    }
    chart.update({ series, xLabel: name + '用时 (s)', yLabel: '耗油 (kg)', empty: '没有符合当前区间的正式记录。' })
    $('book-png').disabled = $('means-csv').disabled = !means.length
    $('means-csv').onclick = () => csv(means.map(m => ({
      batch: subset[0].batch, altitude: subset[0].altitude, lower_ft: subset[0].lower_ft, upper_ft: subset[0].upper_ft,
      target_mach: subset[0].target_mach, metric, target_nm: distance, target_ias_kt: m.speed, n: m.count,
      mean_s: m.duration, sd_s: m.timeSD, mean_kg: m.fuelUsed, sd_kg: m.fuelSD,
      delta_s_vs_base: costFromBase.get(m.speed)?.dt ?? 0,
      delta_kg_vs_base: costFromBase.get(m.speed)?.df ?? 0,
      marginal_kg_per_min: marginalCost.get(m.speed) ?? null,
      pareto: frontier.includes(m),
    })), metric + '-means.csv')
    $('book-png').onclick = () => chart.canvas.toBlob(blob => {
      if (blob) download(blob, 'image/png', metric + '-tradeoff.png')
    })
    const excludedCount = subset.filter(r => Log.isExcluded(r.type)).length
    const formalTotal = subset.length - excludedCount
    const includedRuns = means.reduce((sum, m) => sum + m.count, 0)
    $('book-insight').textContent = means.length
      ? (means.length === 1 ? means[0].speed + ' KIAS' : means[0].speed + '–' + means.at(-1).speed + ' KIAS') +
        ' · ' + means.length + ' 档均值'
      : '暂无正式数据'
    const speedCount = new Set(subset.map(r => r.target_ias_kt)).size
    const fmtSigned = (n, d = 1) => finite(n) ? (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(d) : '—'
    const fixed2 = n => finite(n) ? n.toFixed(2) : '—'
    const baseLabel = baseline ? baseline.speed : 300
    table($('means'), [
      thLabel('KIAS', 'gauge', '爬升阶段目标指示空速，单位 kt（节）'),
      thLabel('n', 'hash', '该速度档纳入统计的正式实验趟数'),
      thLabel('用时 (s)', 'clock', '该速度档正式实验的平均用时（秒）'),
      thLabel('耗油 (kg)', 'fuel', '该速度档正式实验的平均耗油量（千克）'),
      thLabel('相对 ' + baseLabel + ' kt', 'trend', '相对 ' + baseLabel + ' kt 基准档的差值：用时差 / 油耗差。负数表示比基准更省时或更省油'),
      thLabel('相邻 kg/min', 'activity', '相比上一个较慢速度档，每少飞 1 分钟需要多烧多少 kg 油（Δ耗油 ÷ Δ省下时间）。只在该档比前一档更省时时计算；数字越大，提速越费油'),
    ], means.map(m => {
      const rel = costFromBase.get(m.speed)
      const mc = marginalCost.get(m.speed)
      const relText = !rel ? '基准' : fmtSigned(rel.dt) + ' s / ' + fmtSigned(rel.df) + ' kg'
      const mcText = finite(mc) ? mc.toFixed(1) : '—'
      return [m.speed, m.count, fixed2(m.duration), fixed2(m.fuelUsed), relText, mcText]
    }), '可切换区间或查看下方逐趟结果。')
    $('book-note').textContent = includedRuns + ' 趟正式'
    $('book-subtitle').textContent = '全部记录（' + subset.length + '）'
    const summaryEl = $('records-summary')
    if (summaryEl) {
      summaryEl.textContent = '正式 ' + formalTotal + (excludedCount ? ' · 已剔除 ' + excludedCount : '')
    }
    const reading = n => finite(n) ? n.toFixed(2) : '—'
    const entry = run => {
      if (!run.raw_sha256 || !revision) return element('span', run.label + (run.raw_sha256 ? '（需启动服务）' : '（仅摘要）'))
      const link = button(run.label, () => viewRun(run))
      link.title = '查看单趟分析 · ' + run.source
      return link
    }
    renderRepeatAnalysis(subset, entry)
    renderGroupedRecords(subset, entry, reading)
  }

  // 图标路径取自 GitHub 开源项目 lucide-icons/lucide (v1.96.0, ISC)
  const lucideIcons = {
    tag: [['path', { d: 'M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z' }], ['circle', { cx: '7.5', cy: '7.5', r: '.5', fill: 'currentColor' }]],
    status: [['path', { d: 'M21.801 10A10 10 0 1 1 17 3.335' }], ['path', { d: 'm9 11 3 3L22 4' }]],
    calendar: [['path', { d: 'M8 2v3' }], ['path', { d: 'M16 2v3' }], ['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }], ['path', { d: 'M3 9h18' }]],
    route: [['path', { d: 'M9 5h8.5a1 1 0 0 1 0 7h-11a1 1 0 0 0 0 7H15' }], ['circle', { cx: '18', cy: '19', r: '3' }], ['circle', { cx: '6', cy: '5', r: '3' }]],
    timer: [['line', { x1: '10', x2: '14', y1: '2', y2: '2' }], ['line', { x1: '12', x2: '15', y1: '14', y2: '11' }], ['circle', { cx: '12', cy: '14', r: '8' }]],
    clock: [['circle', { cx: '12', cy: '12', r: '10' }], ['path', { d: 'M12 6v6l4 2' }]],
    fuel: [['path', { d: 'M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 4 0v-6.998a2 2 0 0 0-.59-1.42L18 5' }], ['path', { d: 'M14 21V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v16' }], ['path', { d: 'M2 21h13' }], ['path', { d: 'M3 9h11' }]],
    sliders: [['path', { d: 'M10 5H3' }], ['path', { d: 'M12 19H3' }], ['path', { d: 'M14 3v4' }], ['path', { d: 'M16 17v4' }], ['path', { d: 'M21 12h-9' }], ['path', { d: 'M21 19h-5' }], ['path', { d: 'M21 5h-7' }], ['path', { d: 'M8 10v4' }], ['path', { d: 'M8 12H3' }]],
    gauge: [['path', { d: 'm12 14 4-4' }], ['path', { d: 'M3.34 19a10 10 0 1 1 17.32 0' }]],
    hash: [['line', { x1: '4', x2: '20', y1: '9', y2: '9' }], ['line', { x1: '4', x2: '20', y1: '15', y2: '15' }], ['line', { x1: '10', x2: '8', y1: '3', y2: '21' }], ['line', { x1: '16', x2: '14', y1: '3', y2: '21' }]],
    activity: [['path', { d: 'M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2' }]],
    trend: [['path', { d: 'M16 7h6v6' }], ['path', { d: 'm22 7-8.5 8.5-5-5L2 17' }]],
    scatter: [['circle', { cx: '7.5', cy: '7.5', r: '.5', fill: 'currentColor' }], ['circle', { cx: '18.5', cy: '5.5', r: '.5', fill: 'currentColor' }], ['circle', { cx: '11.5', cy: '11.5', r: '.5', fill: 'currentColor' }], ['circle', { cx: '7.5', cy: '16.5', r: '.5', fill: 'currentColor' }], ['circle', { cx: '17.5', cy: '14.5', r: '.5', fill: 'currentColor' }], ['path', { d: 'M3 3v16a2 2 0 0 0 2 2h16' }]],
  }
  const createIcon = name => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '1.9')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('class', 'th-icon')
    for (const [tag, attrs] of lucideIcons[name] ?? []) {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
      svg.append(node)
    }
    return svg
  }
  const thLabel = (text, iconName, tip) => {
    const wrap = element('span', null, 'th-label' + (tip ? ' has-tip' : ''))
    if (iconName) wrap.append(createIcon(iconName))
    wrap.append(element('span', text))
    if (tip) {
      wrap.tabIndex = 0
      wrap.dataset.tip = tip
      wrap.setAttribute('aria-label', text + '：' + tip)
    }
    return wrap
  }

  function renderGroupedRecords(subset, entry, reading) {
    const container = $('book-rows')
    const grouped = new Map()
    for (const run of subset) {
      const speed = run.target_ias_kt
      if (!grouped.has(speed)) grouped.set(speed, [])
      grouped.get(speed).push(run)
    }
    const wrap = element('div', null, 'scroll records-table-wrap')
    const grid = element('table', null, 'records-grouped-table')
    const headerDefs = [
      ['标签', 'tag'],
      ['状态', 'status', '「正式」参与均值和重复性统计；「已剔除」只保留记录，不计入统计'],
      ['入库日期', 'calendar', '按原始 TXT 文件的修改时间显示，悬停日期可看具体时刻'],
      ['爬升距离 (NM)', 'route', '从调速起点到 FL350 的地面积分距离（海里）'],
      ['爬升用时 (s)', 'timer', '10,000 ft 到 FL350 的用时（秒）'],
      ['爬升油耗 (kg)', 'fuel', '10,000 ft 到 FL350 的油箱耗油量（千克）'],
      ['全程用时 (s)', 'clock', '统一航程（默认 100 NM）的总用时（秒）'],
      ['全程油耗 (kg)', 'fuel', '统一航程（默认 100 NM）的总耗油量（千克）'],
      ['操作', 'sliders'],
    ]
    const headRow = grid.createTHead().insertRow()
    for (const [label, iconName, tip] of headerDefs) {
      const th = element('th')
      th.append(thLabel(label, iconName, tip))
      headRow.append(th)
    }
    const body = grid.createTBody()
    for (const [speed, records] of [...grouped].sort(([a], [b]) => a - b)) {
      const sorted = records.toSorted(sortRuns)
      const excludedCount = sorted.filter(r => Log.isExcluded(r.type)).length
      const formalCount = sorted.length - excludedCount
      const groupRow = body.insertRow()
      groupRow.className = 'speed-group-row'
      const groupCell = groupRow.insertCell()
      groupCell.colSpan = headerDefs.length
      const groupBar = element('div', null, 'speed-group-bar')
      groupBar.append(element('strong', speed + ' KIAS'))
      const metaText = excludedCount
        ? sorted.length + ' 趟 · 正式 ' + formalCount + ' / 已剔除 ' + excludedCount
        : sorted.length + ' 趟'
      groupBar.append(element('span', metaText, 'group-meta'))
      groupCell.append(groupBar)

      for (const r of sorted) {
        const excluded = Log.isExcluded(r.type)
        const tr = body.insertRow()
        if (excluded) tr.className = 'record-excluded'
        const fileDate = runFileDate(r)
        const dateCell = element('span', formatDate(fileDate.iso), 'date-cell')
        dateCell.title = fileDate.source + '：' + formatDateTime(fileDate.iso)
        const typeBadge = element('span', typeText(r.type), 'type-pill ' + (excluded ? 'excluded' : 'formal'))
        const actCell = element('div', null, 'row-actions')
        actCell.append(button('编辑', () => edit(r)), button('移除', () => remove(r), false))
        const totalHint = r.range_status !== '已截断' ? r.range_status : ''
        const values = [entry(r), typeBadge, dateCell,
          reading(r.climb_nm), reading(r.climb_duration_s), reading(r.climb_fuel_kg),
          reading(r.total_duration_s), reading(r.total_fuel_kg), actCell]
        values.forEach((val, idx) => {
          const td = tr.insertCell()
          if (val instanceof Node) td.append(val)
          else td.textContent = val ?? '—'
          if (totalHint && (idx === 6 || idx === 7)) td.title = totalHint
        })
      }
    }
    wrap.append(grid)
    container.replaceChildren(wrap)
  }

  function renderRepeatAnalysis(subset, entry) {
    const analysis = Log.repeatAnalysis(subset)
    const trend = Log.trendAnalysis(subset)
    const value = n => finite(n) ? n.toFixed(2) : '—'
    const num = (n, digits = 2) => finite(n) ? n.toFixed(digits) : '—'
    const pct = n => finite(n) ? n.toFixed(1) + '%' : '—'
    const summary = $('repeat-summary-view'), details = $('repeat-details-view'), trendBox = $('repeat-trend')
    const dialog = $('repeat-dialog'), dialogBody = $('repeat-dialog-body')
    $('repeat-scope').textContent = '正式 ' + analysis.formalCount + ' 趟 · ' + analysis.groups.length + ' 档'
    trendBox.replaceChildren()
    trendBox.className = 'repeat-trend'
    if (trend.metrics.length) {
      const hasWarn = trend.warnings.length > 0
      trendBox.classList.add(hasWarn ? 'is-warn' : 'is-ok')
      const line = element('div', null, 'repeat-trend-line')
      line.append(
        element('span', hasWarn ? '需复核' : '趋势正常', 'status-pill ' + (hasWarn ? 'warn' : 'ok')),
        element('span', hasWarn ? trend.warnings.length + ' 处偏离跨档趋势' : '跨档线性趋势一致', 'muted')
      )
      trendBox.append(line)
      if (hasWarn) {
        const list = element('div', null, 'repeat-trend-warnings')
        for (const warning of trend.warnings) {
          const sign = warning.residual > 0 ? '+' : ''
          const aux = warning.text.includes('辅助证据') ? '（仅作辅助）' : ''
          list.append(element('p', warning.metric + ' · ' + warning.label + '：偏离趋势线 ' + sign + warning.residual.toFixed(2) + aux, 'review-hint'))
        }
        trendBox.append(list)
      }
    } else {
      trendBox.classList.add('is-muted')
      const line = element('div', null, 'repeat-trend-line')
      line.append(
        element('span', '待补充', 'status-pill muted'),
        element('span', '正式记录不足，暂不拟合趋势。', 'muted')
      )
      trendBox.append(line)
    }
    summary.replaceChildren()
    details.replaceChildren()
    if (!analysis.groups.length) {
      summary.append(element('p', '当前条件下没有可统计的正式记录。', 'muted'))
      details.append(element('p', '当前条件下没有可统计的正式记录。', 'muted'))
      return
    }
    const metricStats = (group, key) => group.metrics[key].stats
    const confidence = group => {
      if (group.n === 1) return ['样本不足', 'sample-short', 'muted']
      const outlierCount = Object.values(group.metrics).reduce((sum, metric) => sum + metric.outliers.length, 0)
      if (outlierCount || group.hasLargeDifference || Object.values(group.metrics).some(metric => !metric.magnitudeReasonable))
        return ['需复核', 'needs-review', 'warn']
      return ['稳定', 'confidence-good', 'ok']
    }
    const svgNode = (name, attrs = {}) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', name)
      for (const [key, val] of Object.entries(attrs)) node.setAttribute(key, val)
      return node
    }
    const parseRunOrder = label => {
      const match = /Run(\d+)$/i.exec(label)
      return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER
    }
    const sortByRun = (a, b) => {
      const oa = parseRunOrder(a.label), ob = parseRunOrder(b.label)
      return oa !== ob ? oa - ob : a.label.localeCompare(b.label, 'en', { numeric: true })
    }
    const metricUnit = key => key.endsWith('_kg') ? 'kg' : 's'
    const shortLabel = label => {
      const match = /(Run\d+)$/i.exec(label)
      return match ? match[1] : label
    }
    const niceStep = (span, target = 4) => {
      if (!finite(span) || span <= 0) return 1
      const rough = span / target
      const pow = 10 ** Math.floor(Math.log10(rough))
      const factor = [1, 2, 2.5, 5, 10].find(f => f * pow >= rough) ?? 10
      return factor * pow
    }
    const formatTick = (val, step) => {
      const digits = step < 0.1 ? 2 : !Number.isInteger(step) || step < 1 ? 1 : 0
      return val.toFixed(digits)
    }

    const metricGraph = (group, metricKey) => {
      const metric = group.metrics[metricKey]
      const u = metricUnit(metricKey)
      const values = metric.differences.filter(item => finite(item.value)).toSorted(sortByRun)
      const stats = metric.stats
      const card = element('section', null, 'dist-card')
      const head = element('div', null, 'dist-card-head')
      const titleWrap = element('div', null, 'dist-card-title')
      titleWrap.append(element('h4', metric.label))
      if (metric.scope === 'total') titleWrap.append(element('span', '已截断', 'dist-tag'))
      head.append(titleWrap)
      const meta = element('div', null, 'dist-card-stats')
      const addStat = (k, v, cls) => {
        const s = element('span', null, cls)
        s.append(element('small', k), element('b', v))
        meta.append(s)
      }
      addStat('均值', num(stats.mean) + ' ' + u, 'mean')
      if (stats.n >= 2) {
        addStat('SD', num(stats.sd) + ' ' + u)
        addStat('波动', pct(metric.spreadPercent), metric.large ? 'warn' : '')
      }
      head.append(meta)
      card.append(head)

      if (!values.length) {
        card.append(element('p', '暂无可用数值。', 'muted dist-empty'))
        return card
      }

      const wrap = element('div', null, 'dist-plot-wrap')
      const width = 460, height = 166
      const padL = 54, padR = 64, padT = 18, padB = 30
      const plotW = width - padL - padR
      const plotH = height - padT - padB
      const raw = values.map(item => item.value)
      const mean = stats.mean
      const minVal = Math.min(...raw, mean)
      const maxVal = Math.max(...raw, mean)
      const pad = Math.max((maxVal - minVal) * 0.34, Math.abs(mean || maxVal || 1) * 0.004, 0.25)
      const rawLow = minVal - pad, rawHigh = maxVal + pad
      const step = niceStep(rawHigh - rawLow, 4)
      const low = Math.floor(rawLow / step) * step
      const high = Math.ceil(rawHigh / step) * step
      const span = Math.max(high - low, 0.01)
      const y = v => padT + (high - v) / span * plotH
      const x = i => values.length === 1 ? padL + plotW / 2 :
        values.length <= 3 ? padL + plotW * (0.2 + i * (0.6 / Math.max(values.length - 1, 1))) :
          padL + plotW * (0.1 + i * (0.8 / (values.length - 1)))

      const svg = svgNode('svg', { viewBox: `0 0 ${width} ${height}`, class: 'dist-svg', role: 'img', 'aria-label': metric.label + '散点分布与均值线' })
      // Subtle horizontal grid + Y axis ticks
      for (let tick = low; tick <= high + step * 0.001; tick += step) {
        const ty = y(tick)
        if (ty < padT - 2 || ty > padT + plotH + 2) continue
        svg.append(svgNode('line', { x1: padL, y1: ty, x2: width - padR, y2: ty, class: 'dist-grid' }))
        const label = svgNode('text', { x: padL - 8, y: ty + 3.5, class: 'dist-axis-tick', 'text-anchor': 'end' })
        label.textContent = formatTick(tick, step)
        svg.append(label)
      }
      // ±1 SD band if n >= 2 and sd > 0
      if (stats.n >= 2 && finite(stats.sd) && stats.sd > 0) {
        const yTop = Math.max(padT, y(mean + stats.sd))
        const yBot = Math.min(padT + plotH, y(mean - stats.sd))
        svg.append(svgNode('rect', { x: padL, y: yTop, width: plotW, height: Math.max(1, yBot - yTop), class: 'dist-band' }))
      }
      // Bottom baseline
      svg.append(svgNode('line', { x1: padL, y1: padT + plotH, x2: width - padR, y2: padT + plotH, class: 'dist-axis' }))
      // Mean line
      const meanY = y(mean)
      svg.append(svgNode('line', { x1: padL, y1: meanY, x2: width - padR, y2: meanY, class: 'dist-mean-line' }))
      const badgeW = 54, badgeH = 18
      const badgeY = Math.max(padT + 2, Math.min(padT + plotH - badgeH - 2, meanY - badgeH / 2))
      svg.append(svgNode('rect', { x: width - padR + 5, y: badgeY, width: badgeW, height: badgeH, rx: 4, class: 'dist-mean-pill' }))
      const meanText = svgNode('text', { x: width - padR + 5 + badgeW / 2, y: badgeY + 12.5, class: 'dist-mean-text', 'text-anchor': 'middle' })
      meanText.textContent = num(mean, 1)
      svg.append(meanText)

      const tip = element('div', null, 'dist-tooltip')
      tip.hidden = true

      // Residual stems + scatter dots
      values.forEach((item, index) => {
        const cx = x(index), cy = y(item.value)
        const outlier = metric.outliers.includes(item.label)
        const delta = item.value - mean
        const sign = delta > 0 ? '+' : ''
        // Vertical residual connector from mean line to point
        if (Math.abs(cy - meanY) > 1.5) {
          svg.append(svgNode('line', { x1: cx, y1: meanY, x2: cx, y2: cy, class: outlier ? 'dist-stem outlier' : 'dist-stem' }))
        }
        // X-axis label
        const xLabel = svgNode('text', { x: cx, y: height - 10, class: 'dist-x-label', 'text-anchor': 'middle' })
        xLabel.textContent = shortLabel(item.label)
        svg.append(xLabel)
        // Outer halo + crisp filled dot
        const halo = svgNode('circle', { cx, cy, r: 9, class: outlier ? 'dist-dot-halo outlier' : 'dist-dot-halo' })
        const dot = svgNode('circle', { cx, cy, r: 5, class: outlier ? 'dist-dot outlier' : 'dist-dot' })
        // Value label placed clear of mean line and clamped cleanly inside plot area
        const above = cy <= meanY
        let ly = above ? cy - 11 : cy + 18
        if (ly < padT + 10) ly = cy + 18
        if (ly > padT + plotH - 5) ly = cy - 11
        const valText = svgNode('text', { x: cx, y: ly, class: outlier ? 'dist-val outlier' : 'dist-val', 'text-anchor': 'middle' })
        valText.textContent = num(item.value, 2)
        svg.append(valText, halo, dot)

        // Interactive hover hit area
        const hit = svgNode('rect', { x: cx - 28, y: padT, width: 56, height: plotH + 22, class: 'dist-hit', tabindex: 0 })
        const showTip = () => {
          tip.replaceChildren(
            element('strong', item.label + (outlier ? ' · 需复核' : '')),
            element('div', num(item.value) + ' ' + u),
            element('span', '较均值 ' + sign + num(delta) + ' ' + u + ' (' + pct(item.percent) + ')')
          )
          const leftPct = (cx / width) * 100
          tip.style.left = Math.min(Math.max(leftPct, 18), 78) + '%'
          tip.style.top = Math.max(8, (cy / height) * 100 - 14) + '%'
          tip.hidden = false
          dot.setAttribute('r', '6.2')
          halo.setAttribute('r', '12')
          dot.classList.add('active')
          halo.classList.add('active')
        }
        const hideTip = () => {
          tip.hidden = true
          dot.setAttribute('r', '5')
          halo.setAttribute('r', '9')
          dot.classList.remove('active')
          halo.classList.remove('active')
        }
        hit.addEventListener('pointerenter', showTip)
        hit.addEventListener('pointerleave', hideTip)
        hit.addEventListener('focus', showTip)
        hit.addEventListener('blur', hideTip)
        svg.append(hit)
      })

      wrap.append(svg, tip)
      card.append(wrap)
      return card
    }

    const openRepeatDialog = group => {
      const [confidenceText, , pillClass] = confidence(group)
      $('repeat-dialog-title').textContent = group.speed + ' KIAS 重复性分布'
      const badge = $('repeat-dialog-badge')
      badge.textContent = confidenceText
      badge.className = 'status-pill ' + pillClass
      $('repeat-dialog-sub').textContent = 'n = ' + group.n + ' 趟正式记录'
      dialogBody.replaceChildren()
      const noteText = group.n === 1 ? '仅 1 趟样本，暂无法判断重复性。' :
        group.warnings.length ? group.warnings.join(' ') :
          '各指标分布集中，未见离群点。'
      const banner = element('div', noteText, 'dist-banner ' + pillClass)
      dialogBody.append(banner)
      const grid = element('div', null, 'dist-grid-layout')
      for (const key of ['climb_duration_s', 'climb_fuel_kg', 'total_duration_s', 'total_fuel_kg']) {
        grid.append(metricGraph(group, key))
      }
      dialogBody.append(grid)
      // Legend strip
      const legend = element('div', null, 'dist-legend')
      const item = (cls, text) => {
        const el = element('span', null, 'dist-legend-item')
        el.append(element('i', null, cls), element('span', text))
        return el
      }
      legend.append(
        item('line', '速度档均值'),
        item('band', '±1 SD 波动带'),
        item('dot', '单趟实测'),
        item('dot warn', '偏离/需复核')
      )
      dialogBody.append(legend)
      // Compact per-run comparison table inside dialog
      const rowRows = group.records.toSorted(sortByRun).map(run => {
        const ct = group.metrics.climb_duration_s.differences.find(d => d.label === run.label)
        const cf = group.metrics.climb_fuel_kg.differences.find(d => d.label === run.label)
        const tt = group.metrics.total_duration_s.differences.find(d => d.label === run.label)
        const tf = group.metrics.total_fuel_kg.differences.find(d => d.label === run.label)
        const fmtVal = (val, diff, metricKey) => {
          if (!finite(val)) return '—'
          const cell = element('span', null, 'dialog-metric-cell')
          cell.append(element('b', num(val)))
          const floor = Log.repeatThresholds?.[metricKey]?.outlierFloorPct ?? 1
          if (group.n >= 2 && finite(diff?.percent)) {
            cell.append(element('small', 'Δ ' + pct(diff.percent), diff.percent >= floor ? 'warn' : 'muted'))
          }
          return cell
        }
        const labelNode = entry(run)
        if (labelNode.tagName === 'BUTTON') {
          labelNode.addEventListener('click', () => dialog.close())
        }
        return [
          labelNode,
          fmtVal(run.climb_duration_s, ct, 'climb_duration_s'),
          fmtVal(run.climb_fuel_kg, cf, 'climb_fuel_kg'),
          run.range_status === '已截断' ? fmtVal(run.total_duration_s, tt, 'total_duration_s') : '—',
          run.range_status === '已截断' ? fmtVal(run.total_fuel_kg, tf, 'total_fuel_kg') : '—'
        ]
      })
      const tblWrap = element('div', null, 'dist-table-wrap')
      tblWrap.append(element('h4', '本档各趟对比'))
      const tblBox = element('div')
      table(tblBox, [
        thLabel('实验标签', 'tag'), thLabel('爬升用时 (s)', 'timer'), thLabel('爬升耗油 (kg)', 'fuel'),
        thLabel('全程用时 (s)', 'clock'), thLabel('全程耗油 (kg)', 'fuel'),
      ], rowRows, '暂无数据。')
      tblWrap.append(tblBox)
      dialogBody.append(tblWrap)
      dialog.showModal()
    }

    $('repeat-dialog-close').onclick = () => dialog.close()
    dialog.onclick = e => { if (e.target === dialog) dialog.close() }

    const summaryScroll = element('div', null, 'scroll repeat-table-wrap')
    const grid = element('table', null, 'repeat-table')
    const thead = grid.createTHead().insertRow()
    for (const [h, iconName, tip] of [
      ['目标 IAS', 'gauge', '爬升阶段目标指示空速，单位 kt（节）'],
      ['n', 'hash', '该速度档的正式实验趟数'],
      ['爬升用时 (s)', 'timer', '10,000 ft 到 FL350 的平均用时，下方灰字为样本标准差 ±SD'],
      ['爬升油耗 (kg)', 'fuel', '10,000 ft 到 FL350 的平均耗油，下方灰字为样本标准差 ±SD'],
      ['全程用时 (s)', 'clock', '统一航程（默认 100 NM）的平均用时，下方灰字为样本标准差 ±SD'],
      ['全程油耗 (kg)', 'fuel', '统一航程（默认 100 NM）的平均耗油，下方灰字为样本标准差 ±SD'],
      ['波动', 'activity', '同档四项指标中最大的极差占比：(最大值 − 最小值) ÷ 均值。纯爬升阈值 3.0% / 2.5%，全程阈值 1.0%'],
      ['状态', 'status', '样本 ≥ 2 趟且极差未超阈值、无离群点时为「稳定」，否则提示「需复核」'],
      ['分布', 'scatter', '点开查看该速度档每趟的散点分布、均值线和 ±1 SD 波动带'],
    ]) {
      const th = element('th')
      th.append(thLabel(h, iconName, tip))
      thead.append(th)
    }
    const tbody = grid.createTBody()
    const formatMean = (stats, digits = 2) => {
      const wrap = element('span', null, 'mean-cell')
      wrap.append(element('b', num(stats.mean, digits)))
      if (stats.n >= 2 && finite(stats.sd)) wrap.append(element('small', '±' + num(stats.sd, 2)))
      return wrap
    }
    for (const group of analysis.groups) {
      const [confidenceText, confidenceClass, pillClass] = confidence(group)
      const tr = tbody.insertRow()
      tr.className = confidenceClass
      tr.tabIndex = 0
      tr.setAttribute('role', 'button')
      tr.setAttribute('aria-label', '查看 ' + group.speed + ' KIAS 数据分布弹窗')
      const open = () => openRepeatDialog(group)
      tr.onclick = open
      tr.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          open()
        }
      }
      const time = metricStats(group, 'climb_duration_s'), fuel = metricStats(group, 'climb_fuel_kg')
      const totalTime = metricStats(group, 'total_duration_s'), totalFuel = metricStats(group, 'total_fuel_kg')
      const maxSpreadRatio = Math.max(
        ...Object.values(group.metrics).map(m => finite(m.spreadPercent) && m.thresholdPct ? m.spreadPercent / m.thresholdPct : -1)
      )
      const maxSpread = Math.max(
        ...Object.values(group.metrics).map(m => finite(m.spreadPercent) ? m.spreadPercent : -1)
      )
      const tdSpeed = tr.insertCell()
      tdSpeed.className = 'speed-cell'
      tdSpeed.append(element('b', group.speed + ' kt'))
      const tdN = tr.insertCell()
      tdN.textContent = String(group.n)
      const tdCT = tr.insertCell()
      tdCT.append(formatMean(time))
      const tdCF = tr.insertCell()
      tdCF.append(formatMean(fuel))
      const tdTT = tr.insertCell()
      tdTT.append(formatMean(totalTime))
      const tdTF = tr.insertCell()
      tdTF.append(formatMean(totalFuel))
      const tdSpread = tr.insertCell()
      tdSpread.className = maxSpreadRatio >= 1 ? 'spread-cell warn' : 'spread-cell'
      tdSpread.textContent = group.n >= 2 && maxSpread >= 0 ? pct(maxSpread) : '—'
      const tdStatus = tr.insertCell()
      tdStatus.append(element('span', confidenceText, 'status-pill ' + pillClass))
      const tdAct = tr.insertCell()
      const btn = element('button', '查看分布', 'link-btn')
      btn.type = 'button'
      btn.onclick = e => {
        e.stopPropagation()
        open()
      }
      tdAct.append(btn)
    }
    summaryScroll.append(grid)
    summary.append(summaryScroll)

    const rows = []
    const detailWarnings = []
    for (const group of analysis.groups) {
      for (const run of group.records.toSorted(sortByRun)) {
        const climbTime = group.metrics.climb_duration_s.differences.find(item => item.label === run.label)
        const climbFuel = group.metrics.climb_fuel_kg.differences.find(item => item.label === run.label)
        const totalTime = group.metrics.total_duration_s.differences.find(item => item.label === run.label)
        const totalFuel = group.metrics.total_fuel_kg.differences.find(item => item.label === run.label)
        const detail = metric => metric && group.n >= 2 ? value(metric.absolute) + ' (' + pct(metric.percent) + ')' : '—'
        const label = entry(run)
        rows.push([label, run.target_ias_kt, run.quality_ok === true ? '合格' : run.quality_ok === false ? '不合格' : '待核对',
          value(run.climb_duration_s), value(run.climb_fuel_kg),
          run.range_status === '已截断' ? value(run.total_duration_s) : '—', run.range_status === '已截断' ? value(run.total_fuel_kg) : '—',
          detail(climbTime), detail(climbFuel), detail(totalTime), detail(totalFuel), run.review_notes || run.note || '—'])
      }
      for (const warning of group.warnings) detailWarnings.push(warning)
    }
    table(details, [
      thLabel('实验标签', 'tag'),
      thLabel('IAS', 'gauge', '目标指示空速，单位 kt'),
      thLabel('状态', 'status'),
      thLabel('爬升用时 (s)', 'timer'), thLabel('爬升油耗 (kg)', 'fuel'),
      thLabel('全程用时 (s)', 'clock'), thLabel('全程油耗 (kg)', 'fuel'),
      thLabel('爬升时差', '', '该趟爬升用时与同速度档均值的绝对差，括号内为相对均值的百分比'),
      thLabel('爬升油差', '', '该趟爬升耗油与同速度档均值的绝对差，括号内为相对均值的百分比'),
      thLabel('全程时差', '', '该趟全程用时与同速度档均值的绝对差，括号内为相对均值的百分比'),
      thLabel('全程油差', '', '该趟全程耗油与同速度档均值的绝对差，括号内为相对均值的百分比'),
      '备注',
    ], rows, '暂无逐趟明细。')
    for (const warning of detailWarnings) details.append(element('p', warning, 'review-hint'))
    const summaryTab = $('repeat-summary-tab'), detailsTab = $('repeat-details-tab')
    const showView = detailsView => {
      summary.hidden = detailsView
      details.hidden = !detailsView
      summaryTab.classList.toggle('primary', !detailsView)
      detailsTab.classList.toggle('primary', detailsView)
      summaryTab.setAttribute('aria-selected', String(!detailsView))
      detailsTab.setAttribute('aria-selected', String(detailsView))
    }
    summaryTab.onclick = () => showView(false)
    detailsTab.onclick = () => showView(true)
    showView(false)
  }
  function tipBubble() {
    let el = document.getElementById('ui-help-tip')
    if (!el) {
      el = element('div', null, 'ui-help-tip')
      el.id = 'ui-help-tip'
      el.setAttribute('role', 'tooltip')
      el.hidden = true
      document.body.append(el)
    }
    return el
  }
  const showHelpTip = target => {
    const text = target.dataset.tip
    if (!text) return
    const tip = tipBubble()
    tip.textContent = text
    tip.hidden = false
    const rect = target.getBoundingClientRect()
    const tipRect = tip.getBoundingClientRect()
    const pad = 10
    const left = Math.min(Math.max(pad, rect.left + rect.width / 2 - tipRect.width / 2), window.innerWidth - tipRect.width - pad)
    const above = rect.top - tipRect.height - 8 >= pad
    const top = above ? rect.top - tipRect.height - 8 : Math.min(window.innerHeight - tipRect.height - pad, rect.bottom + 8)
    tip.style.left = Math.round(left) + 'px'
    tip.style.top = Math.round(top) + 'px'
  }
  const hideHelpTip = () => {
    const tip = document.getElementById('ui-help-tip')
    if (tip) tip.hidden = true
  }
  document.addEventListener('pointerover', e => {
    const target = e.target.closest?.('.has-tip[data-tip]')
    if (target) showHelpTip(target)
  })
  document.addEventListener('pointerout', e => {
    if (e.target.closest?.('.has-tip[data-tip]')) hideHelpTip()
  })
  document.addEventListener('focusin', e => {
    const target = e.target.closest?.('.has-tip[data-tip]')
    if (target) showHelpTip(target)
  })
  document.addEventListener('focusout', e => {
    if (e.target.closest?.('.has-tip[data-tip]')) hideHelpTip()
  })
  document.addEventListener('scroll', hideHelpTip, true)
  $('conditions').onchange = $('metric').onchange = analyzeBook
  if (projectMode) loadProject().catch(error => { readError = error.message }).finally(() => {
    render()
    if (!$('library').hidden) renderLibrary()
  })


  function summary(record) {
    const { result, settings, inspection } = record
    const { range, start, end } = result
    const box = $('journey')
    const speed = Log.suggest(inspection)
    const header = element('div', null, 'result-header')
    header.append(element('h3', speed ? speed + ' KIAS' : '目标速度待确认'),
      element('span', start && end ? ft(start.altitude) + ' 至 ' + ft(end.altitude) : '爬升区间不完整'))
    box.replaceChildren(header)
    if (!finite(result.duration)) {
      box.append(element('p', result.notes.at(-1) || Core.statuses[result.status], 'review-hint'))
      return
    }
    const grid = element('table')
    const labels = grid.createTHead().insertRow()
    for (const name of ['阶段','航程 (NM)','用时 (s)','耗油 (kg)']) labels.append(element('th', name))
    const body = grid.createTBody()
    function row(name, nm, data) {
      const tr = body.insertRow()
      tr.append(element('th', name))
      for (const value of [nm, data.duration, data.fuelUsed])
        tr.append(element('td', finite(value) ? value.toFixed(2) : '—'))
    }
    row('爬升', result.climbNm, result)
    if (range?.end) row('全程', range.targetNm, range)
    box.append(grid)
    if (!range?.end) {
      const reason = finite(range?.missingNm) ? '还差 ' + unit(range.missingNm, 'NM') : range?.status || '无完整数据'
      box.append(element('p', settings.targetNm + ' NM 未截断，' + reason + '。', 'review-hint'))
    }
  }

  const checklist = Log.checklist

  function renderChecklist(panel, items) {
    const count = items.filter(item => item.ok).length
    const title = element('div', null, 'approve-title')
    title.append(element('h2', '实验检查'), element('strong', count + ' / ' + items.length + ' 通过',
      count === items.length ? 'pass' : 'question'))
    const grid = element('div', null, 'check-grid')
    items.forEach(({ label, ok, detail }, i) => {
      const cell = element('div', null, ok ? 'pass' : 'question')
      const tip = element('span', detail, 'check-tip')
      tip.id = 'check-tip-' + i
      tip.setAttribute('role', 'tooltip')
      tip.hidden = true
      const showTip = () => {
        grid.querySelectorAll('.check-tip').forEach(other => { other.hidden = other !== tip })
        const top = Math.max(0, $('climb-checks').getBoundingClientRect().top)
        cell.classList.toggle('below', cell.getBoundingClientRect().top - top < tip.offsetHeight + 12)
      }
      const hideTip = () => { tip.hidden = true }
      const control = button(null, showTip)
      control.append(element('b', ok ? '✓' : '?'), element('span', label))
      control.setAttribute('aria-label', label + (ok ? '，通过' : '，待核对'))
      control.setAttribute('aria-describedby', tip.id)
      control.onfocus = showTip
      control.onblur = hideTip
      control.onkeydown = e => { if (e.key === 'Escape') hideTip() }
      cell.onpointerenter = e => { if (e.pointerType === 'mouse') showTip() }
      cell.onpointerleave = e => { if (e.pointerType === 'mouse') hideTip() }
      cell.append(control, tip)
      grid.append(cell)
    })
    panel.replaceChildren(title, grid)
    return items.filter(item => !item.ok).map(item => item.label + '待核对。' + item.detail)
  }

  let displayedRecord
  function experimentData(record) {
    const section = $('experiment-data')
    section.hidden = !record
    if (displayedRecord !== record) section.open = false
    displayedRecord = record
    const body = $('data-tables')
    body.replaceChildren()
    if (!record) return
    const { result, inspection, settings, file, rows } = record
    const { start, end, range } = result
    const { mach } = inspection
    const value = (x, digits = 2) => finite(x) ? x.toFixed(digits) : '—'
    function group(name, columns, data) {
      const container = element('div')
      table(container, columns, data)
      container.querySelector('table').setAttribute('aria-label', name)
      body.append(element('h3', name), container)
    }
    const phase = (name, d, nm) => [name, value(nm), value(d.duration), value(d.fuelUsed),
      value(d.integrated), value(d.fuelDelta), d.flowOk == null ? '—' :
        element('span', d.flowOk ? '通过' : '超限', d.flowOk ? 'pass' : 'question')]
    const phases = [phase('爬升', result, result.climbNm)]
    if (range?.end) {
      const fuel = finite(range.fuelUsed) && finite(result.fuelUsed) ? range.fuelUsed - result.fuelUsed : null
      const flow = finite(range.integrated) && finite(result.integrated) ? range.integrated - result.integrated : null
      phases.push(['平飞', value(range.levelNm), value(range.levelSeconds), value(fuel), value(flow),
        finite(fuel) && finite(flow) ? value(fuel - flow) : '—', '分段差算'], phase('全程', range, range.targetNm))
    }
    group('阶段用量与燃油核对', ['阶段', '航程 (NM)', '用时 (s)', '油箱耗油 (kg)', '流量积分 (kg)', '差值 (kg)', '核对'], phases)
    body.append(element('p', '差值为油箱耗油减流量积分。' +
      (Object.values(file.mapping).some(m => m.column && m.unit === 'gal/h') ?
        '体积流量按 ' + settings.kgPerGallon.toFixed(5) + ' kg/US gal 换算。' : '') +
      (range?.end ? '平飞数据由全程减去爬升得到。' : '未完成统一航程，暂无全程数据。'), 'muted'))
    const point = (name, p) => [name, value(p?.sim, 3), value(p?.altitude), value(p?.ias, 1),
      value(p?.mach, 5), value(p?.fuel), p?.left === p?.right ? p?.left : p.left + '–' + p.right]
    const transition = mach?.line && rows.find(row => row.line === mach.line)
    group('关键点读数', ['位置', '模拟时刻 (s)', altLabel(record.key) + ' (ft)', 'IAS (kt)', 'Mach', '余油 (kg)', '原始行号'], [
      point('测量起点', start),
      point(mach?.state === 'inferred' ? '疑似转 Mach' : '转 Mach', transition ? { ...transition,
        altitude: mach.altitude, left: mach.line, right: mach.line } : null),
      point('到顶', end), point(settings.targetNm + ' NM 截断', range?.end),
    ])
    const parameters = element('dl', null, 'parameters')
    for (const [label, reading] of [
      ['起点质量 (kg)', value(start?.mass)], ['起点余油 (kg)', value(start?.fuel)],
      ['发动机 1 N1 (%)', value(inspection.n1?.engine1, 1)], ['发动机 2 N1 (%)', value(inspection.n1?.engine2, 1)],
      ['选定 IAS (kt)', value(inspection.selectedSpeed, 1)], ['稳定 IAS (kt)', value(inspection.observedSpeed, 1)],
      ['平均 IAS (kt)', value(result.meanIas, 1)], ['平均 TAS (kt)', value(result.meanTas, 1)],
      ['平均 Mach', value(result.meanMach, 4)], ['平均垂直速度 (ft/min)', value(result.meanVvi, 1)],
    ]) {
      const item = element('div')
      item.append(element('dt', label), element('dd', reading))
      parameters.append(item)
    }
    body.append(element('h3', '爬升参数'), parameters)
    body.append(element('p', '平均值按爬升时间加权。行号区间表示插值所用的两行，空缺或未计算的读数以「—」表示。', 'muted'))
  }

  function show(record, demo) {
    $('library-count').textContent = runs.length
    const recent = $('recent')
    recent.replaceChildren()
    const latest = runs.at(-1)
    const copy = element('div')
    copy.append(element('h2', latest ? '最近入库 · ' + latest.label : '实验库'),
      element('p', readError || (latest ? latest.target_ias_kt + ' KIAS　' + typeText(latest.type) + '　' + latest.range_status :
        handle || revision ? '已连接 ' + (handle?.name ?? locationHint) :
        '双击「启动 dataReader.cmd」可自动连接项目库，也可手动连接总表。')))
    recent.append(copy, button('打开实验库', () => switchPage(true)))
    experimentData(record)
    if (!record) return
    summary(record)
    const box = $('approval')
    const { segment, result, inspection, file, settings } = record
    const { start, end, range } = result
    const measured = start?.method === 'speed'
    const source = measured ? '自动定位调速' : start?.method === 'line' ? '手动选行' : '按高度定位'
    const title = element('div', null, 'approve-title')
    title.append(element('h2', '复核与入库'), element('span', handle?.name ?? (revision ? '项目实验库' : '未连接')))
    const panel = element('section', null, 'checklist')
    box.replaceChildren(panel)
    if (file.archived) {
      const run = file.archived
      renderChecklist(panel, checklist(record, run.target_ias_kt))
      const header = element('div', null, 'approve-title')
      header.append(element('h2', '入库记录'), element('span', '只读'))
      box.append(header, element('p', typeText(run.type) + ' · ' + run.target_ias_kt + ' KIAS · ' + run.batch),
        element('p', source + ' · 第 ' + run.first_line + ' 至 ' + run.last_line + ' 行', 'muted'))
      if (run.note) box.append(element('p', run.note, 'archive-note'))
      if (run.climb_duration_s !== result.duration || run.climb_fuel_kg !== result.fuelUsed ||
          run.total_duration_s !== (range?.duration ?? null) || run.total_fuel_kg !== (range?.fuelUsed ?? null))
        box.append(element('p', '当前复算结果与入库摘要有差异，原记录未更改。', 'review-hint'))
      box.append(element('p', 'raw/' + Log.rawPath(run), 'muted archive-note'),
        button('下载原始 TXT', () => download(file.bytes, 'text/plain', Log.rawPath(run).split('/').at(-1))))
      return
    }
    const adjust = element('details', null, 'adjust')
    adjust.append(element('summary', '测量设置'), element('p', source + (start ? ' · 第 ' + start.left + ' 行' : ''), 'muted'))
    const point = element('form', null, 'actions')
    const mode = field(point, 'method', '起点方式', segment.startMode ?? 'auto',
      [['auto', '自动识别'], ['height', '按高度'], ['line', '指定行']])
    const line = field(point, 'line', '原始行号', segment.measureLine ?? start?.left, 'number',
      { min: segment.startLine, max: segment.endLine, required: '', step: 1 })
    mode.onchange = () => { line.disabled = mode.value !== 'line' }
    mode.onchange()
    const distance = field(point, 'distance', '统一航程 (NM)', settings.targetNm, 'number', { min: 0.01, required: '' })
    const density = field(point, 'density', 'kg/US gal', settings.kgPerGallon, 'number', { min: 0.000001, required: '' })
    const accept = file.key === 'msl' ? field(point, 'msl', '确认使用 MSL', settings.acceptMsl, 'checkbox') : null
    point.append(element('button', '重算'))
    point.onsubmit = e => {
      e.preventDefault()
      segment.startMode = mode.value
      segment.measureLine = line.disabled ? null : line.valueAsNumber
      const msl = !!accept?.checked
      if (distance.valueAsNumber !== settings.targetNm || density.valueAsNumber !== settings.kgPerGallon ||
          msl !== settings.acceptMsl) updateSettings(record, density.valueAsNumber, distance.valueAsNumber, msl)
      else {
        analyze(record)
        file.best = Core.recommend(file.records)?.record
        file.manual = record !== file.best
        render()
      }
    }
    adjust.append(point)
    const speed = Log.suggest(inspection)
    const saved = start && end && runs.find(r => Log.sameFlight(r, {
      source_hash: file.digest, first_line: start.left, last_line: end.right,
    }))
    const draft = drafts.get(segment) ?? {}
    let checkItems = checklist(record, saved?.target_ias_kt ?? (draft.speed == null ? speed : Number(draft.speed)))
    let issues = renderChecklist(panel, checkItems)
    box.append(adjust, title)
    if (saved) {
      box.append(element('p', '已入库 · ' + saved.label + '（' + typeText(saved.type) + '）', 'stored'),
        button('查看实验库', () => {
          $('conditions').value = Log.condition(saved)
          switchPage(true)
        }))
      if (saved.start_sim_s !== start.sim || saved.end_sim_s !== end.sim ||
          saved.target_nm !== (range?.targetNm ?? null) || saved.total_duration_s !== (range?.duration ?? null)) {
        box.append(element('p', '当前测量区间与库中记录不同。要替换结果，请先移除旧记录，再重新入库。', 'review-hint'))
      }
      return
    }
    const criticalIssue = () => checkItems.find(item => item.critical && !item.ok)
    const blockedBase = demo || file.demo ? '合成示例仅供查看。' :
      record.excluded || result.status !== 'valid' ?
        file.key === 'msl' && !settings.acceptMsl ? '请在测量设置中确认 MSL。' :
          '暂不能入库。' + Core.statuses[result.status] + '。' :
        !file.digest ? '无法生成文件标识，请用本地网页打开。' :
        file.size > Log.maxRaw ? '原始 TXT 超过 64 MiB，无法入库。' :
        !projectMode ? '请使用「启动 dataReader.cmd」同时保存实验记录和原始 TXT。' : readError
    const needsFile = !handle && !revision
    const gateMessage = () => blockedBase || (criticalIssue() ? '关键检查未通过，不能入库。' + criticalIssue().label + '。' : '')
    if (needsFile && !gateMessage()) box.append(element('p', '请连接 ' + locationHint + '，或使用「启动 dataReader.cmd」。', 'muted'))
    const form = element('form', null, 'approve-form')
    const auto = v => Log.nextLabel(runs, v)
    const selected = field(form, 'speed', '目标 IAS (kt)', draft.speed ?? speed, 'number', { required: '', min: 1 })
    let autoLabel = auto(selected.valueAsNumber)
    const label = field(form, 'label', '实验标签', draft.label ?? autoLabel, 'text', { required: '' })
    const batch = Log.massBatch(start?.mass)
    const targetBatch = Log.massBatch(settings.expectedMassKg ?? Core.defaults.expectedMassKg)
    field(form, 'batch', '同条件批次', batch, 'text',
      { readonly: '', placeholder: '未识别', title: '测量起点总质量 ' + unit(start?.mass, 'kg', 2) })
    const type = field(form, 'type', '记录类型', draft.type ? typeText(draft.type) : (issues.length ? '已剔除' : '正式'), ['正式', '已剔除'])
    const note = field(form, 'note', '备注', draft.note ?? segment.meta.note, 'text', { placeholder: '选填，记录偏差或复核依据' })
    note.parentElement.classList.add('full')
    if (batch && batch !== targetBatch) {
      form.append(element('p', '当前批次为 ' + batch + '，不会计入 ' + targetBatch + ' 组。', 'full review-hint'))
    }
    selected.oninput = () => {
      checkItems = checklist(record, selected.valueAsNumber)
      issues = renderChecklist(panel, checkItems)
      hint.textContent = gateMessage()
      save.disabled = Boolean(gateMessage()) || (needsFile && !window.showOpenFilePicker)
      const automatic = !label.value.trim() || label.value === autoLabel
      autoLabel = auto(selected.valueAsNumber)
      if (automatic) label.value = autoLabel
    }
    // 自动编号随实验库刷新，草稿只保留手动标签。
    form.oninput = () => {
      const values = Object.fromEntries(new FormData(form))
      if (!values.label.trim() || values.label === autoLabel) delete values.label
      drafts.set(segment, values)
    }
    label.onblur = () => { if (!label.value.trim()) label.value = autoLabel }
    const hint = element('p', gateMessage(), 'full review-hint')
    hint.setAttribute('role', 'status')
    const save = element('button', needsFile && !gateMessage() ? '连接实验库' : '保存并入库', 'primary full')
    save.disabled = Boolean(gateMessage()) || (needsFile && !window.showOpenFilePicker)
    if (needsFile) { save.type = 'button'; save.onclick = connect }
    form.append(hint, save)
    form.onsubmit = async e => {
      e.preventDefault()
      if (gateMessage() || busy || needsFile || !form.isConnected) return
      try {
        const run = Log.snapshot(record, { label: label.value, speed: selected.valueAsNumber,
          type: type.value, note: note.value })
        run.quality_ok = true
        const warnings = [...issues]
        if (speed && run.target_ias_kt !== speed) warnings.push('登记速度与识别结果不同')
        run.review_notes = warnings.join(' ')
        if (run.type === '正式' && warnings.length && !confirm(warnings.join('\n') + '\n仍作为正式实验入库？')) return
        save.disabled = true
        await commit(Log.merge(runs, [run]), [[run.raw_sha256, file.bytes]], { newFlight: true })
        Object.assign(segment.meta, { label: runs.at(-1).label, targetIas: run.target_ias_kt, note: run.note })
        drafts.delete(segment)
        renderLibrary(Log.condition(run))
        notify('')
        render()
      } catch (error) {
        hint.textContent = '未保存。' + error.message
        save.disabled = false
      }
    }
    box.append(form)
  }
  return { show }
}
