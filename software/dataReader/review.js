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

  const projectMode = location.hostname === '127.0.0.1' && location.protocol === 'http:'
  const locationHint = 'experiments/实验数据库/flight-log.json'
  let revision = null
  async function loadProject() {
    readError = '正在读取实验库…'
    const response = await fetch('/api/log')
    if (!response.ok || !response.headers.has('X-Revision')) throw Error('请通过「启动 dataReader.cmd」打开。')
    if (response.headers.get('X-Raw-Layout') !== 'runs') throw Error('旧版服务仍在运行，请重新启动 dataReader。')
    runs = Log.decode(await response.text())
    revision = response.headers.get('X-Revision')
    readError = ''
  }

  function showStorage() {
    $('storage-info').textContent = readError || (projectMode ? locationHint + ' · 自动保存已开启 · 变更前的总表保存在 backups/' :
      handle ? '已连接 ' + handle.name + '。重新打开页面后需再次连接。' :
      '请用「启动 dataReader.cmd」直接连接项目库。也可手动选择 ' + locationHint + '。')
    $('connect').hidden = projectMode || !window.showOpenFilePicker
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
    const type = field(form, 'type', '记录类型', run.type, ['正式', '预试'])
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
    $('book-title').textContent = name + '的时间与耗油'
    const point = m => ({ x: m.duration, y: m.fuelUsed, caption: m.speed + ' kt',
      label: m.speed + ' KIAS · ' + m.count + ' 趟均值\n' + unit(m.duration, 's') + ' / ' + unit(m.fuelUsed, 'kg') })
    const series = means.length ? [
      { name: '帕累托前沿', color: '#007c72', points: frontier.map(point) },
      { name: '速度档均值', markers: true, color: '#165fd1', points: means.map(point) },
    ] : []
    chart.update({ series, xLabel: name + '用时 (s)', yLabel: '耗油 (kg)', empty: '没有符合当前区间的正式记录。' })
    $('book-png').disabled = $('means-csv').disabled = !means.length
    $('means-csv').onclick = () => csv(means.map(m => ({
      batch: subset[0].batch, altitude: subset[0].altitude, lower_ft: subset[0].lower_ft, upper_ft: subset[0].upper_ft,
      target_mach: subset[0].target_mach, metric, target_nm: distance, target_ias_kt: m.speed, n: m.count,
      mean_s: m.duration, sd_s: m.timeSD, mean_kg: m.fuelUsed, sd_kg: m.fuelSD, pareto: frontier.includes(m),
    })), metric + '-means.csv')
    $('book-png').onclick = () => chart.canvas.toBlob(blob => {
      if (blob) download(blob, 'image/png', metric + '-pareto.png')
    })
    const best = field => means.filter(m => m[field] === Math.min(...means.map(x => x[field]))).map(m => m.speed).join('、')
    $('book-insight').textContent = means.length > 1 ?
      '按均值，' + best('duration') + ' KIAS 最快，' + best('fuelUsed') + ' KIAS 最省油。' :
      '至少需要两个正式速度档才能比较。'
    table($('means'), ['KIAS', '趟数', '用时 (s)', '耗油 (kg)', '前沿'], means.map(m =>
      [m.speed, m.count, fmt(m.duration), fmt(m.fuelUsed), frontier.includes(m) ? '是' : '—']), '可切换区间或查看下方逐趟结果。')
    $('book-note').textContent = '纳入 ' + means.reduce((sum, m) => sum + m.count, 0) + ' / ' + subset.length +
      ' 趟。预试不参与比较。' + (metric === 'total' ? '只统计成功截断的记录。' : '不要求平飞录满航程。')
    $('book-subtitle').textContent = '当前条件下的记录（' + subset.length + ' 趟）'
    const reading = n => finite(n) ? n.toFixed(2) : '—'
    const entry = run => {
      if (!run.raw_sha256 || !revision) return element('span', run.label + (run.raw_sha256 ? '（需启动服务）' : '（仅摘要）'))
      const link = button(run.label, () => viewRun(run))
      link.title = '查看单趟分析 · ' + run.source
      return link
    }
    table($('book-rows'), ['实验标签 · 回看', '类型', 'KIAS', '爬升 (NM)', '爬升 (s)', '爬升 (kg)', '截断', '全程 (s)', '全程 (kg)', '',''],
      subset.toReversed().map(r => [entry(r), r.type, r.target_ias_kt,
        reading(r.climb_nm), reading(r.climb_duration_s), reading(r.climb_fuel_kg), r.range_status,
        reading(r.total_duration_s), reading(r.total_fuel_kg), button('编辑', () => edit(r)), button('移除', () => remove(r))]))
  }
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
      element('p', readError || (latest ? latest.target_ias_kt + ' KIAS　' + latest.type + '　' + latest.range_status :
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
      box.append(header, element('p', run.type + ' · ' + run.target_ias_kt + ' KIAS · ' + run.batch),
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
      box.append(element('p', '已入库 · ' + saved.label + '（' + saved.type + '）', 'stored'),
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
    const type = field(form, 'type', '记录类型', draft.type ?? (issues.length ? '预试' : '正式'), ['正式', '预试'])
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
