(function () {
  'use strict'

  const Core = globalThis.DataReader
  const { Fields, finite } = Core
  const Charts = globalThis.DataReaderCharts
  const $ = id => document.getElementById(id)
  const mainBatch = { files: [], history: [] }
  const demoBatch = { files: [], history: [] }
  let batch = mainBatch
  let files = batch.files
  let history = batch.history
  let activeFile = null
  let selected = null
  let segmentId = 0
  let importing = false
  let helpId = 0

  const statuses = Object.entries(Core.statuses)
  const modes = ['fixed IAS', 'managed ECON', 'other']
  const metadata = [
    ['label', '实验标签'], ['date', '日期', 'date'], ['run', '试飞编号'], ['repeat', '重复编号', 'number'],
    ['mode', '速度模式', modes], ['targetIas', '目标 IAS (kt)', 'number'], ['targetMach', '目标 Mach', 'number'],
    ['ci', '成本指数 CI', 'number'], ['initialMass', '起始总质量 (kg)', 'number'], ['engine', '发动机型号'],
    ['lower', '起始高度覆盖 (ft)', 'number'], ['upper', '终点高度覆盖 (ft)', 'number'], ['baro', '气压设置'],
    ['weather', '天气条件'], ['route', '飞行计划或航路'], ['situation', 'Saved Situation 名称'],
    ['rating', '数据质量评级'], ['excludeReason', '排除原因'], ['note', '备注', 'textarea'],
  ]
  const metrics = [
    ['duration', '爬升时间 (s)'], ['fuelUsed', '油箱剩油差 (kg)'], ['cumulativeFuel', '累计油量下降 (kg)'],
    ['integrated', '流量积分 (kg)'], ['fuelDelta', '油箱差 − 流量积分 (kg)'], ['meanFlow', '平均流量 (kg/h)'],
    ['meanIas', '平均 IAS (kt)'], ['meanTas', '平均 TAS (kt)'], ['meanMach', '平均 Mach'],
    ['meanVvi', '平均垂直速度 (ft/min)'], ['validCount', '有效样本'], ['missingCount', '缺失样本'],
    ['maxGap', '最大模拟采样间隔 (s)'],
  ]
  const endpoints = [
    ['left', '插值前行'], ['right', '插值后行'], ['fraction', '插值比例'], ['sim', '模拟时间 (s)'],
    ['clock', '实际时间 (s)'], ['altitude', '高度 (ft)'], ['ias', 'IAS (kt)'], ['tas', 'TAS (kt)'],
    ['mach', 'Mach'], ['fuel', '剩余燃油 (kg)'], ['mass', '总质量 (kg)'],
  ]
  const formatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
  const fmt = value => finite(value) ? formatter.format(value) : '—'
  const signedRange = (a, b) => `${fmt(a)} ～ ${fmt(b)}`
  const altLabel = key => Fields.fields[key]?.[0] ?? '高度'
  const label = segment => segment.meta.label || segment.name
  const message = text => { $('message').textContent = text }
  const statusLabel = key => Core.statuses[key] ?? key

  function element(tag, content, className) {
    const node = document.createElement(tag)
    if (content != null) node.textContent = content
    if (className) node.className = className
    return node
  }

  function button(text, action, primary = false) {
    const node = element('button', text, primary ? 'primary' : '')
    node.type = 'button'
    node.addEventListener('click', action)
    return node
  }

  function help(topic, explanation) {
    const wrapper = element('span', null, 'help')
    const bubble = element('span', explanation, 'help-bubble')
    bubble.id = `help-${++helpId}`
    bubble.setAttribute('role', 'tooltip')
    const trigger = button('?', () => {
      wrapper.classList.remove('help-dismissed')
      const open = wrapper.classList.toggle('help-open')
      trigger.setAttribute('aria-expanded', String(open))
    })
    trigger.className = 'help-trigger'
    trigger.setAttribute('aria-label', topic + '的说明')
    trigger.setAttribute('aria-describedby', bubble.id)
    trigger.setAttribute('aria-expanded', 'false')
    const close = () => {
      wrapper.classList.remove('help-open')
      trigger.setAttribute('aria-expanded', 'false')
    }
    trigger.addEventListener('blur', close)
    wrapper.addEventListener('pointerleave', () => wrapper.classList.remove('help-dismissed'))
    trigger.addEventListener('focus', () => wrapper.classList.remove('help-dismissed'))
    trigger.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        close()
        wrapper.classList.add('help-dismissed')
      }
    })
    wrapper.append(trigger, bubble)
    return wrapper
  }

  function options(select, items, selectedValue) {
    select.replaceChildren(...items.map(item => {
      const [value, text] = Array.isArray(item) ? item : [item, item]
      const option = element('option', text)
      option.value = value
      return option
    }))
    select.value = selectedValue ?? ''
  }

  function field(form, name, text, value, kind = 'text', attributes = {}) {
    const caption = element('label')
    // 标题单独包一层，问号图标可以跟在标题后面，而不是掉到输入框下面。
    const title = element('span', text, 'field-title')
    caption.append(title)
    const control = element(Array.isArray(kind) ? 'select' : kind === 'textarea' ? 'textarea' : 'input')
    control.name = name
    if (Array.isArray(kind)) options(control, kind, value)
    else if (kind === 'checkbox') {
      control.type = kind
      control.checked = value
      // 复选框用单行标签，标题文字要大一号并直接跟着框。
      caption.className = 'check'
      title.className = ''
      caption.prepend(control)
    } else {
      if (kind !== 'textarea') control.type = kind
      if (kind === 'number') control.step = 'any'
      control.value = value ?? ''
    }
    for (const [key, setting] of Object.entries(attributes)) control.setAttribute(key, setting)
    if (kind !== 'checkbox') caption.append(control)
    if (kind === 'textarea') caption.classList.add('full')
    form.append(caption)
    return control
  }

  function table(container, headers, rows, empty) {
    if (!rows.length) {
      container.replaceChildren(element('p', empty ?? '暂无数据。'))
      return
    }
    const scroll = element('div', null, 'scroll')
    const grid = element('table')
    const title = grid.createTHead().insertRow()
    for (const header of headers) title.append(element('th', header))
    const body = grid.createTBody()
    for (const row of rows) {
      const tr = body.insertRow()
      if (row.selected) tr.classList.add('selected')
      for (const value of row) {
        const cell = tr.insertCell()
        if (value instanceof Node) cell.append(value)
        else cell.textContent = value ?? '—'
      }
    }
    scroll.append(grid)
    container.replaceChildren(scroll)
  }

  function audit(action, file, segment, detail) {
    history.push({ time: new Date().toISOString(), action, fileId: file?.id, segmentId: segment?.id, detail })
  }

  function newSegment(range, meta = {}) {
    const id = ++segmentId
    return { ...range, id, name: `片段 ${id}`, meta: { mode: 'fixed IAS', ...meta },
      experiment: false, visible: false, deleted: false, include: true, override: '', overrideReason: '' }
  }

  function recalibrate(file) {
    file.key = Core.altitudeKey(file.mapping, file.settings)
    file.projected = Core.markHeightSpikes(Fields.project(file, file.mapping, file.settings), file.key)
    file.gap = Core.gapThreshold(file.projected, file.settings)
    file.rowIndex = new Map(file.projected.map((row, index) => [row.line, index]))
    // 投影和阈值都变了，旧的逐段结果全部作废。
    file.revision = (file.revision ?? 0) + 1
  }

  function add(text, name, size) {
    const file = Core.parse(text, name, size)
    file.id = files.length + 1
    // 同名同大小的文件重复导入会得到两套片段，容易重复计入汇总，这里给出提示。
    file.duplicateOf = files.find(item => item.name === name && item.size === size && item.lineCount === file.lineCount) ?? null
    file.mapping = Fields.defaultMapping(file.columns)
    file.settings = { ...Core.defaults }
    recalibrate(file)
    file.segments = Core.detectSegments(file.projected, file.key, file.gap).map(range => newSegment(range))
    files.push(file)
    audit(file.duplicateOf ? '重复导入同名文件' : '导入及自动分段', file, null,
      file.segments.map(segment => ({ id: segment.id, start: segment.startLine, end: segment.endLine, reasons: segment.reasons })))
    activeFile = file
    selected = recommendedSegment(file)
    $('plot-scope').value = 'all'
    $('segment-feedback').textContent = ''
    $('align').checked = false
    $('overlay').open = false
    return file
  }

  function recommendedSegment(file) {
    return Core.recommend(file.segments.filter(segment => !segment.deleted && !segment.excludedReason)
      .map(segment => recordFor(file, segment)))?.record.segment ?? null
  }

  function switchBatch(next) {
    Object.assign(batch, { activeFile, selected })
    batch = next
    files = batch.files
    history = batch.history
    activeFile = batch.activeFile ?? null
    selected = batch.selected ?? null
    $('sample').textContent = batch === demoBatch ? '返回我的数据' : '加载示例数据'
    $('align').checked = false
    $('plot-scope').value = 'all'
    $('segment-feedback').textContent = ''
  }

  function rowsFor(file, segment) {
    return file.projected.slice(file.rowIndex.get(segment.startLine), file.rowIndex.get(segment.endLine) + 1)
  }

  // describe 和 analyze 都要扫整段，片段一多每次 render 明显卡。按区间和分析设置缓存。
  const analysisCache = new WeakMap()

  function analyzeSegment(file, segment, settings) {
    let cache = analysisCache.get(file)
    if (!cache) {
      cache = new Map()
      analysisCache.set(file, cache)
    }
    const cacheKey = [file.revision, segment.startLine, segment.endLine, settings.lower, settings.upper].join('|')
    const hit = cache.get(cacheKey)
    if (hit) return hit
    const rows = rowsFor(file, segment)
    const entry = { rows, info: Core.describe(rows, file.key, file.gap),
      result: Core.analyze(rows, file.key, settings, file.gap, file.warnings) }
    if (cache.size > 400) cache.clear()
    cache.set(cacheKey, entry)
    return entry
  }

  function recordFor(file, segment) {
    const settings = { ...file.settings, lower: segment.meta.lower ?? file.settings.lower, upper: segment.meta.upper ?? file.settings.upper }
    const { rows, info, result } = analyzeSegment(file, segment, settings)
    const status = segment.excludedReason || segment.meta.excludeReason ? 'manually_excluded' : segment.override || result.status
    const inspection = segment.excludedReason ? null : inspectRecord(rows, file, result)
    const measurable = finite(result.duration) && finite(result.fuelUsed) && result.fuelUsed >= 0
    const confirmedAltitude = file.key !== 'msl' || file.settings.acceptMsl
    const included = segment.experiment && segment.include && status === 'valid' && measurable && confirmedAltitude
    return { file, segment, rows, settings, key: file.key, info, result, status, measurable, included, inspection,
      excluded: Boolean(segment.excludedReason) }
  }

  function records() {
    return files.flatMap(file => file.segments.filter(segment => !segment.deleted).map(segment => recordFor(file, segment)))
  }

  const profile = new Charts.Plot($('flight-chart'), $('flight-hover'))
  const comparison = new Charts.Plot($('pareto-chart'), $('pareto-hover'))
  options($('chart-mode'), Object.entries(Charts.modes).map(([key, [text]]) => [key, text]), 'profile')
  const pageTabs = [...$('work-pages').querySelectorAll('[role=tab]')]

  function showPage(tab) {
    for (const item of pageTabs) {
      const active = item === tab
      item.setAttribute('aria-selected', String(active))
      item.tabIndex = active ? 0 : -1
      $(item.getAttribute('aria-controls')).hidden = !active
    }
  }

  // 卡片上的「编辑」直接跳到片段编辑页，并滚到表单。
  function focusEditor(segment) {
    selected = segment
    showPage($('tab-segment-options'))
    render()
    $('tab-segment-options').focus({ preventScroll: true })
    $('segment-editor').scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  for (const [index, tab] of pageTabs.entries()) {
    tab.addEventListener('click', () => showPage(tab))
    tab.addEventListener('keydown', event => {
      const offsets = { ArrowRight: 1, ArrowLeft: -1, Home: -index, End: pageTabs.length - 1 - index }
      if (!Object.hasOwn(offsets, event.key)) return
      event.preventDefault()
      const next = pageTabs[(index + offsets[event.key] + pageTabs.length) % pageTabs.length]
      showPage(next)
      next.focus()
    })
  }

  function axisReading(name, value) {
    const [title, unit] = name.split(' (')
    const suffix = unit?.split(/[，)]/)[0]
    const digits = title === 'Mach' ? 3 : suffix === 'ft' || suffix === 'ft/min' ? 0 : 1
    return [title.replace('起始高度对齐时间', '相对时间'), fmt(Number(value.toFixed(digits))) +
      (suffix && suffix !== '无量纲' ? ' ' + suffix : '')]
  }

  function renderProfile(current) {
    const mode = $('chart-mode').value
    const [title, xLabel, yLabel, xKey, yKey] = Charts.modes[mode]
    const scope = $('plot-scope').value
    const aligned = scope !== 'all' && $('align').checked
    const visible = current.filter(record => scope === 'all' ? record.file === activeFile && !record.excluded :
      record.segment === selected || (scope === 'compare' && record.segment.visible && !record.excluded))
    const compatibleAltitudes = new Set(visible.map(record => record.key))
    const selectedRecord = current.find(record => record.segment === selected)
    const axisAltitude = compatibleAltitudes.size === 1 ? altLabel(visible[0].key) : '高度'
    const volumeBranches = visible.filter(record => record.rows.some(row =>
      ['ffTotal','ff1','ff2'].some(key => row.source[key].unit === 'gal/h' && finite(row.source[key].value))))
    const volumeOnly = mode === 'flow' && volumeBranches.length > 0 && visible.every(record => !record.rows.some(row => finite(row.flow)))
    const actualY = volumeOnly ? '总燃油流量 (gal/h，原始体积)' : yLabel.replace('高度 (ft)', `${axisAltitude} (ft)`)
    const actualX = aligned && xKey === 'sim' ? '起始高度对齐时间 (s)' : xLabel.replace('高度 (ft)', `${axisAltitude} (ft)`)
    const series = visible.flatMap(record => {
      const { segment, rows, key, result, file } = record
      if (aligned && xKey === 'sim' && !result.start) return []
      const offset = aligned && xKey === 'sim' ? result.start.sim : 0
      const reading = (x, y) => () => ({
        title: (files.length > 1 ? '#' + file.id + ' · ' : '') + label(segment),
        axes: [axisReading(actualY, y), axisReading(actualX, x)]
      })
      const read = (row, field) => {
        if (field === 'altitude') return row[key]
        if (field === 'flow' && volumeOnly) {
          const get = item => row.source[item].unit === 'gal/h' ? row.source[item].value : null
          return get('ffTotal') ?? (finite(get('ff1')) && finite(get('ff2')) ? get('ff1') + get('ff2') : null)
        }
        return row[field]
      }
      const points = []
      for (const [index, row] of rows.entries()) {
        const previous = rows[index - 1]
        if (previous && (Core.discontinuity(previous, row, key, file.gap) ||
          Boolean(previous.altitudeSpike) !== Boolean(row.altitudeSpike))) points.push(null)
        const horizontal = read(row, xKey)
        const vertical = read(row, yKey)
        points.push(finite(horizontal) && finite(vertical) ? { x: horizontal - offset, y: vertical,
          label: reading(horizontal - offset, vertical) } : null)
      }
      const name = `${label(segment)} [${file.id}] · ${altLabel(key)}`
      const color = Charts.color(segment.id - 1)
      const dashed = segment.meta.mode === 'managed ECON'
      const line = { name, color, dashed, points, markers: rows.length === 1,
        width: segment === selected ? 2.25 : 1.5 }
      if (mode !== 'profile' || !result.start) return [line]
      const endpoints = [result.start, result.end].filter(Boolean).map(point => ({ x: point.sim - offset, y: point.altitude,
        label: reading(point.sim - offset, point.altitude) }))
      return [line, { color, markers: true, dashed, points: endpoints }]
    })
    const boundaries = mode === 'profile' && selectedRecord ? [selectedRecord.settings.lower, selectedRecord.settings.upper] : []
    profile.update({ title, xLabel: actualX, yLabel: actualY, series, boundaries,
      empty: aligned && xKey === 'sim' ? '当前显示片段没有可用的起始高度交点。' : '导入文件，或显示包含所选字段的片段。' })
    $('plot-png').disabled = !profile.locations.length
    $('profile-title').textContent = title
    $('profile-description').textContent = selectedRecord
      ? `${scope === 'selected' ? label(selectedRecord.segment) : scope === 'compare' ? '自选对比' : '当前文件总览'} · ${altLabel(selectedRecord.key)}`
      : ''
    $('profile-detail').replaceChildren()
    if (selectedRecord) {
      const { info } = selectedRecord
      if (info.spikes) {
        const note = element('p', `${info.spikes} 条高度跳值`, 'detail-pill detail-warn')
        note.append(help('高度跳值', '高度突然升高或降低，下一条又回到原高度附近。独立分段后可以单独查看或排除。'))
        $('profile-detail').append(note)
      }
    }
    if (compatibleAltitudes.size > 1) $('profile-detail').append(element('p', '图中含不同高度口径，图例标明各段来源。', 'detail-note'))
    if (mode === 'flow' && !volumeOnly && volumeBranches.some(record => !record.rows.some(row => finite(row.flow))))
      $('profile-detail').append(element('p', '部分片段需要体积换算系数才可叠加到质量流量图。', 'detail-note'))
  }

  function renderVisibility(current) {
    const list = $('visibility')
    list.replaceChildren()
    if (!current.length) list.append(element('p', '等待导入数据。'))
    for (const { file, segment } of current.filter(record => record.segment !== selected && !record.excluded)) {
      const item = field(list, `plot-${segment.id}`, `${label(segment)} [${file.id}]`, segment.visible, 'checkbox')
      const swatch = element('span', null, 'swatch')
      const mark = element('canvas')
      mark.width = 20
      mark.height = 8
      const ctx = mark.getContext('2d')
      ctx.strokeStyle = Charts.color(segment.id - 1)
      ctx.lineWidth = 3
      if (segment.meta.mode === 'managed ECON') ctx.setLineDash([5, 3])
      ctx.beginPath()
      ctx.moveTo(0, 4)
      ctx.lineTo(20, 4)
      ctx.stroke()
      swatch.append(mark)
      item.after(swatch)
      item.addEventListener('change', () => {
        segment.visible = item.checked
        $('plot-scope').value = 'compare'
        audit('修改图表可见性', file, segment, { visible: item.checked })
        renderProfile(current)
      })
    }
  }

  function renderFiles() {
    const select = $('active-file')
    options(select, files.length ? files.map(file => [file.id, `[${file.id}] ${file.name}`]) : [['', '等待导入']], activeFile?.id)
    select.disabled = !files.length
    $('file-choice').hidden = files.length < 2
    $('drop').classList.toggle('has-data', Boolean(activeFile))
    $('mast-meta').textContent = batch === demoBatch ? '合成示例模式' :
      files.length ? `当前批次 ${files.length} 份记录` : 'X‑Plane 12 Data Output'
    $('batch').textContent = batch === demoBatch ? '合成示例 · 3 趟爬升' :
      activeFile ? `${activeFile.name} · ${fmt(activeFile.projected.length)} 条记录` : '拖入 X‑Plane data.txt'
    const facts = $('file-facts')
    facts.replaceChildren()
    if (!activeFile) return
    const file = activeFile
    const rows = file.projected
    const range = key => {
      let min = Infinity, max = -Infinity
      for (const row of rows) {
        if (!finite(row[key])) continue
        min = Math.min(min, row[key])
        max = Math.max(max, row[key])
      }
      return signedRange(min, max) + ' s'
    }
    for (const [key, value] of [['文件', file.name], ['大小', fmt(file.size) + ' B'], ['行数', fmt(file.lineCount)],
      ['字段', file.columns.length], ['样本', fmt(rows.length)], ['时间', range('clock')], ['模拟时间', range('sim')],
      ['间隔阈值', fmt(file.gap) + ' s'], ['解析警告', file.warnings.length]]) {
      const item = element('div', null, 'fact-item')
      item.append(element('span', key, 'fact-label'), element('strong', String(value), 'fact-value'))
      facts.append(item)
    }
  }

  const climbCache = new WeakMap()
  function inspectRecord(rows, file, result) {
    if (!climbCache.has(rows)) climbCache.set(rows, Core.inspectClimb(rows, file.key, file.gap, result))
    return climbCache.get(rows)
  }

  function recheck(file) {
    analysisCache.delete(file)
    const remaining = file.segments.filter(s => !s.deleted && !s.excludedReason && !s.meta.excludeReason)
      .map(s => recordFor(file, s)).filter(r => r.status !== 'manually_excluded')
    const keep = remaining.find(r => r.segment === selected && r.status === 'valid')
    selected = keep?.segment ?? Core.recommend(remaining)?.record.segment ?? null
    $('plot-scope').value = 'all'
  }
  function renderChecks(record) {
    $('climb-checks').hidden = !record
    const panel = $('climb-readings')
    panel.replaceChildren()
    if (!record) return
    const { rows, key, file, segment } = record
    const { result, settings, info } = record
    const { reference, selectedSpeed, observedSpeed, initial } = record.inspection
    const { start, end, duration, fuelUsed, status } = result
    const speed = v => finite(v) ? v.toFixed(1) + ' kt' : '未知'
    const ft = v => finite(v) ? fmt(v) + ' ft' : '未知'
    const tol = settings.altitudeToleranceFt ?? Core.defaults.altitudeToleranceFt
    const list = element('ul')
    function check(ok, name, value, hint) {
      const item = element('li', null, ok ? 'pass' : 'review')
      item.append(element('span', (ok ? '✓  ' : ok == null ? '?  ' : '!  ') + name),
        element('strong', value), element('small', hint))
      list.append(item)
    }
    function boundary(name, point, target, fallback) {
      const delta = point ? point.altitude - target : null
      const detail = !point ? '目标 ' + ft(target) : delta ?
        '实测偏差 ' + (delta > 0 ? '+' : '') + ft(delta) : point.left === point.right ? '实测达标' : '上穿插值'
      check(point ? true : finite(fallback) ? false : null, name,
        point ? ft(point.altitude) : finite(fallback) ? '未覆盖' : '未知', detail)
    }
    boundary('起始高度', start, settings.lower, info.profile.min)
    const recovered = initial.state === 'recovered'
    check(initial.ok, recovered ? '恢复后 IAS' : '初始 IAS',
      initial.state === 'pending' ? '恢复中' : speed(initial.value),
      recovered ? '+' + initial.seconds.toFixed(1) + ' s · ' + ft(Math.round(initial.altitude)) :
        initial.state === 'pending' ? '最新 ' + speed(initial.value) : '参考 250 ± 5 kt')
    boundary('终点高度', end, settings.upper, info.profile.max)
    const broken = ['time_reset','large_gap'].includes(status)
    check(broken ? false : finite(duration) ? true : null, '采样连续性',
      broken ? statusLabel(status) : finite(duration) ? '连续' : '待确认',
      finite(result.maxGap) ? '最大间隔 ' + fmt(result.maxGap) + ' s' : '需完整区间')
    const badFuel = status === 'inconsistent_fuel'
    check(finite(fuelUsed) ? !badFuel : null, '油箱耗油', finite(fuelUsed) ? fmt(fuelUsed) + ' kg' : '未知',
      badFuel ? '燃油数据待复核' : finite(result.integrated) ? '已核对流量积分' : '未核对流量积分')
    const summary = $('climb-checks').querySelector('summary')
    summary.textContent = '实验检查　' + label(segment) + '　·　' + altLabel(key) + ' ±' + fmt(tol) + ' ft'
    if (key !== 'pressure') summary.textContent += settings.acceptMsl && key === 'msl' ? '（已确认代理）' : '（请核对高度基准）'
    if (record.status === 'manually_excluded') summary.textContent += '　已排除'
    const readings = element('div', null, 'climb-data')
    function add(name, value) {
      const entry = element('span', name + ' ')
      entry.append(element('b', value))
      readings.append(entry)
    }
    add('记录范围', fmt(info.profile.min) + ' – ' + ft(info.profile.max))
    if (finite(start?.mass)) add('起点质量', fmt(Math.round(start.mass)) + ' kg')
    if (segment.meta.mode === 'managed ECON') add('登记目标', 'ECON')
    else {
      const target = Core.number(String(segment.meta.targetIas ?? ''))
      if (finite(target)) add('登记目标', speed(target))
      if (finite(selectedSpeed) && selectedSpeed !== target) add('选速列推测', speed(selectedSpeed))
    }
    if (finite(observedSpeed)) add('前段稳定 IAS', speed(observedSpeed))
    if (end) add('终点 IAS / Mach', speed(end.ias) + ' / ' + (end.mach?.toFixed(3) ?? '—'))
    if (reference) add('1,000 ft 参考', speed(reference.ias))
    panel.append(list, readings)
  }

  function renderSegments(current) {
    const list = $('segment-list')
    const items = current.filter(record => record.file === activeFile).sort((a, b) => a.segment.startLine - b.segment.startLine)
    renderChecks(items.find(item => item.segment === selected && !item.excluded))
    const recommendation = Core.recommend(items.filter(record => !record.excluded))
    const suggested = items.map(record => Core.exclusionReason(record, recommendation?.record, items))
    $('segment-count').textContent = items.length ? `${items.length} 段 · ${items.filter(item => item.excluded).length} 段已排除` : ''
    const scrollTop = list.scrollTop
    list.replaceChildren(...items.map(({ file, segment, info, key, excluded, status }, index) => {
      const card = button('', () => {
        selected = segment
        $('plot-scope').value = 'selected'
        render()
        list.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true })
      })
      card.className = 'segment-card'
      card.dataset.plotSegment = segment.id
      card.setAttribute('aria-pressed', String(segment === selected))
      const title = element('span', label(segment), 'segment-name')
      const swatch = element('canvas', null, 'segment-swatch')
      swatch.width = 24
      swatch.height = 24
      swatch.setAttribute('aria-hidden', 'true')
      const context = swatch.getContext('2d')
      context.fillStyle = excluded ? '#7b8794' : Charts.color(segment.id - 1)
      context.beginPath()
      context.arc(12, 12, 9, 0, 2 * Math.PI)
      context.fill()
      title.prepend(swatch)
      card.append(title)
      const height = info.profile.min === null ? info.first?.[key] : null
      const telemetry = element('span', null, 'segment-range segment-telemetry')
      telemetry.append(
        element('span', info.count === 1 ? '1 条记录' : `${fmt(info.profile.duration)} 秒`, 'seg-dur'),
        element('span', ' · ', 'seg-sep'),
        element('span', `${finite(height) ? fmt(height) : signedRange(info.profile.min, info.profile.max)} ft`, 'seg-alt')
      )
      card.append(telemetry)
      const item = element('div', null, 'segment-item')
      item.classList.toggle('selected', segment === selected)
      item.classList.toggle('excluded', excluded)
      item.append(card)
      const reason = suggested[index]
      const recommended = !excluded && !reason && status !== 'valid' && items.length > 1 && recommendation?.record.segment === segment
      const pillClass = excluded ? 'segment-state state-excluded'
        : reason ? 'review-label state-warn'
        : recommended ? 'segment-state state-recommended'
        : status === 'valid' ? 'segment-state state-valid'
        : 'segment-state'
      const tag = element('span', excluded ? '已排除' : reason ? '建议排除' : recommended ? '建议查看' : status === 'valid' ? '有效爬升' : '参与分析', pillClass)
      if (excluded || reason) tag.append(help('排除依据', segment.excludedReason || reason))
      else if (recommended) tag.append(help('推荐依据', recommendation.reason))
      const tags = element('div', null, 'segment-tags')
      tags.append(tag)
      if (segment.experiment && !excluded) {
        const target = Core.number(String(segment.meta.targetIas ?? ''))
        const text = segment.meta.mode === 'managed ECON' ? 'ECON' : finite(target) ? `${target} KIAS` : '其他模式'
        tags.append(element('span', text, 'segment-meta-pill'))
      }
      const footer = element('div', null, 'segment-footer')
      const edit = button('编辑', () => focusEditor(segment))
      edit.className = 'segment-action segment-edit'
      edit.setAttribute('aria-label', `编辑 ${label(segment)}`)
      const toggle = button(excluded ? '恢复' : '排除', () => {
        const previousReason = segment.excludedReason
        segment.excludedReason = excluded ? '' : reason || '用户手动排除。'
        audit(excluded ? '恢复片段' : '排除片段', file, segment, { reason: excluded ? previousReason : segment.excludedReason })
        recheck(file)
        render()
        $('segment-feedback').textContent = `${label(segment)}${excluded ? '已恢复' : '已排除'}。`
        list.querySelector(`[data-segment="${segment.id}"]`)?.focus({ preventScroll: true })
      })
      toggle.dataset.segment = segment.id
      toggle.className = 'segment-action segment-toggle'
      toggle.setAttribute('aria-label', `${excluded ? '恢复' : '排除'} ${label(segment)}`)
      footer.append(tags, edit, toggle)
      item.append(footer)
      return item
    }))
    if (!items.length) list.append(element('p', activeFile ? '此文件没有可查看的片段。' : '导入文件后，这里会列出飞行片段。', 'segment-empty'))
    list.scrollTop = scrollTop
  }

  function editSegment(record) {
    const container = $('segment-editor')
    container.replaceChildren()
    if (!record) {
      container.append(element('p', '先在左侧选中一个飞行片段。'))
      return
    }
    const { file, segment } = record
    const { info, key } = record
    const diagnostics = element('p', `第 ${segment.startLine}–${segment.endLine} 行 · ${info.count} 条记录`, 'muted')
    diagnostics.append(help('片段详情',
      `首末模拟时间 ${signedRange(info.first?.sim, info.last?.sim)} 秒，首末高度 ${signedRange(info.first?.[key], info.last?.[key])} ft。开始原因：${segment.reasons.join('、')}。时间跳回：${info.reset ? '有' : '无'}。连续记录的大断档：${info.largeGap ? '有' : '无'}。有附加字段空白的记录：${info.missing} 条（可查看已有数据）。`))
    const head = element('div', null, 'page-intro editor-head')
    head.append(element('h2', label(segment)), diagnostics)
    container.append(head)
    const peers = file.segments.filter(item => !item.deleted).toSorted((a, b) => a.startLine - b.startLine)
    const next = peers[peers.indexOf(segment) + 1]
    const form = element('form', null, 'form-grid')
    field(form, 'name', '片段名称', segment.name, 'text', { required: '' })
    field(form, 'start', '起始原始行', segment.startLine, 'number', { min: 1, step: 1, required: '' })
    field(form, 'end', '终点原始行', segment.endLine, 'number', { min: 1, step: 1, required: '' })
    field(form, 'experiment', '标记为实验', segment.experiment, 'checkbox')
    field(form, 'include', '纳入统计（质量合格时）', segment.include, 'checkbox')
    const actions = element('div', null, 'full actions')
    const save = element('button', '保存分段与实验', 'primary')
    save.type = 'submit'
    const merge = button('合并下一段', () => {
      if (!next) return
      audit('合并相邻分段', file, segment, { previous: structuredClone(segment), absorbed: structuredClone(next),
        result: [segment.startLine, next.endLine] })
      segment.endLine = next.endLine
      next.deleted = true
      render()
    })
    merge.disabled = !next
    const split = button('在拆分行处分段', () => {
      const line = form.elements.split.valueAsNumber
      const index = file.rowIndex.get(line)
      if (index === undefined || line <= segment.startLine || line > segment.endLine) {
        error.textContent = '拆分行须为段内有效样本，且位于起始行之后。'
        return
      }
      const after = newSegment({ startLine: line, endLine: segment.endLine, reasons: ['手动拆分'] })
      const previous = segment.endLine
      segment.endLine = file.projected[index - 1].line
      file.segments.push(after)
      audit('手动拆分', file, segment, { previousEnd: previous, newEnd: segment.endLine, created: structuredClone(after) })
      render()
    })
    const remove = button('移除片段', () => {
      audit('移除片段', file, segment, structuredClone(segment))
      segment.deleted = true
      selected = peers.find(item => item !== segment) ?? null
      render()
    })
    actions.append(save)
    const segmentTools = element('details', null, 'full edit-tools')
    segmentTools.append(element('summary', '拆分、合并与移除'))
    const tools = element('div', null, 'actions')
    field(tools, 'split', '拆分行（新段起点）', '', 'number', { min: 1, step: 1 })
    tools.append(split, merge, remove)
    segmentTools.append(tools)
    const error = element('p', '', 'full')
    error.setAttribute('role', 'alert')
    const metaSection = element('details', null, 'full')
    metaSection.open = segment.experiment
    metaSection.append(element('summary', '实验元数据与质量'))
    const metaForm = element('div', null, 'form-grid')
    for (const [name, title, type] of metadata) {
      field(metaForm, name, title, segment.meta[name], type, type === 'number' && !['lower','upper'].includes(name) ? { min: 0 } : {})
    }
    const mode = metaForm.querySelector('[name=mode]')
    const target = metaForm.querySelector('[name=targetIas]')
    const syncMode = () => { target.disabled = mode.value === 'managed ECON' }
    mode.addEventListener('change', syncMode)
    syncMode()
    form.elements.experiment.addEventListener('change', () => { if (form.elements.experiment.checked) metaSection.open = true })
    field(metaForm, 'override', '人工质量状态', segment.override, [['', '自动判定'], ...statuses])
    field(metaForm, 'overrideReason', '人工修改原因', segment.overrideReason)
    metaSection.append(metaForm)
    form.append(metaSection, actions, segmentTools, error)
    form.addEventListener('submit', event => {
      event.preventDefault()
      const values = new FormData(form)
      const startLine = Number(values.get('start'))
      const endLine = Number(values.get('end'))
      const invalid = !file.rowIndex.has(startLine) || !file.rowIndex.has(endLine) || startLine > endLine ||
        peers.some(item => item !== segment && startLine <= item.endLine && endLine >= item.startLine)
      if (invalid) {
        error.textContent = '起止行须对应有效样本，且区间不能与其他片段重叠。'
        return
      }
      const meta = Object.fromEntries(metadata.map(([key, , kind]) => {
        const value = values.get(key)?.trim() ?? ''
        return [key, kind === 'number' ? Core.number(value) : value]
      }))
      const override = values.get('override')
      const overrideReason = values.get('overrideReason').trim()
      if ((override || segment.override !== override) && !overrideReason) {
        error.textContent = '修改人工质量状态时请填写原因。'
        return
      }
      if (!((meta.upper ?? file.settings.upper) > (meta.lower ?? file.settings.lower))) {
        error.textContent = '终点高度须高于起始高度。'
        return
      }
      const previous = structuredClone(segment)
      Object.assign(segment, { startLine, endLine, meta, name: values.get('name').trim() || segment.name,
        experiment: values.has('experiment'), include: values.has('include'), override, overrideReason })
      audit('编辑分段、实验与质量', file, segment, { previous, current: structuredClone(segment) })
      if (previous.meta.excludeReason !== meta.excludeReason || previous.override !== override) recheck(file)
      render()
      if ($('segment-editor-status')) $('segment-editor-status').textContent = '已保存。'
    })
    const status = element('p', '', 'muted')
    status.id = 'segment-editor-status'
    status.setAttribute('role', 'status')
    container.append(form, status)
  }

  function settingsForm(file) {
    const form = $('settings')
    form.replaceChildren()
    form.onsubmit = null
    if (!file) return
    const settings = file.settings
    field(form, 'lower', '起点 (ft)', settings.lower, 'number', { required: '' })
    field(form, 'upper', '终点 (ft)', settings.upper, 'number', { required: '' })
    field(form, 'altitudeToleranceFt', '高度容差 (ft)', settings.altitudeToleranceFt, 'number', { min: 0, max: 500, required: '' })
    field(form, 'altitude', '高度来源', settings.altitude, [['auto', '自动 · 优先压力高度'], ...['pressure','msl','custom'].map(key => [key, altLabel(key)])])
    field(form, 'acceptMsl', '确认 MSL 可作代理', settings.acceptMsl, 'checkbox')
    const fuelInput = field(form, 'kgPerGallon', '每加仑燃油的质量 (kg/US gal)', settings.kgPerGallon, 'number', { min: '0.000001' })
    fuelInput.parentElement.querySelector('.field-title').append(help('燃油换算', '你的日志以每小时加仑数记录发动机流量。填入已核对的换算值后才能用流量复核耗油。留空仍能查看原始曲线、用时和油箱耗油。'))
    const gapInput = field(form, 'gapSeconds', '记录中断判定 (s，留空自动)', settings.gapSeconds, 'number', { min: '0.000001' })
    gapInput.parentElement.querySelector('.field-title').append(help('记录中断判定', '两条记录之间相差超过这个时间才考虑分段。模拟时间可用时优先使用模拟时间，避免载入或暂停的等待时间把飞行切开。'))
    field(form, 'fuelToleranceKg', '燃油绝对容差 (kg)', settings.fuelToleranceKg, 'number', { min: 0, required: '' })
    field(form, 'fuelTolerancePercent', '燃油相对容差 (%)', settings.fuelTolerancePercent, 'number', { min: 0, required: '' })
    const action = element('button', '应用分析设置', 'primary')
    const resetSegments = button('重跑自动分段', () => {
      if (!window.confirm('重新分段将归档当前片段及标签。确定继续？')) return
      const ranges = Core.detectSegments(file.projected, file.key, file.gap)
      const previous = file.segments.filter(item => !item.deleted)
      previous.forEach(item => { item.deleted = true })
      const next = ranges.map(range => newSegment(range))
      file.segments.push(...next)
      selected = recommendedSegment(file)
      audit('重跑自动分段', file, null, { previous: structuredClone(previous), current: structuredClone(next) })
      render()
    })
    const info = element('p', `当前使用 ${altLabel(file.key)}。`, 'full')
    if (file.key === 'msl' && !settings.acceptMsl) info.textContent += ' 请确认 MSL 可作本次爬升边界的高度代理。'
    if (Object.values(file.mapping).some(item => item.column && ['gal/h','L/h'].includes(item.unit)) && !settings.kgPerGallon)
      info.textContent += ' 体积流量需要实测或已知的质量换算系数，才能与油箱差比较。'
    const formActions = element('div', null, 'full actions setting-actions')
    formActions.append(action, resetSegments)
    form.append(formActions, info)
    form.onsubmit = event => {
      event.preventDefault()
      const values = new FormData(form)
      const next = Object.fromEntries(['lower','upper','altitudeToleranceFt','gapSeconds','kgPerGallon','fuelToleranceKg','fuelTolerancePercent'].map(key =>
        [key, Core.number(values.get(key))]))
      Object.assign(next, { altitude: values.get('altitude'), acceptMsl: values.has('acceptMsl') })
      if (!(next.upper > next.lower)) {
        info.textContent = '终点高度须高于起始高度。'
        return
      }
      // 容差留空会退化成 0，任何微小差异都会被判不一致，这里补回默认值。
      if (!finite(next.fuelToleranceKg)) next.fuelToleranceKg = Core.defaults.fuelToleranceKg
      if (!finite(next.fuelTolerancePercent)) next.fuelTolerancePercent = Core.defaults.fuelTolerancePercent
      audit('修改分析设置', file, null, { previous: file.settings, current: next })
      file.settings = next
      recalibrate(file)
      render()
    }
  }

  function mappingForm(file) {
    const mapping = $('mapping')
    mapping.replaceChildren()
    $('preview').replaceChildren()
    if (!file) return
    const form = element('form')
    const grid = element('div', null, 'form-grid')
    const available = [['', '未映射'], ...file.columns.map(column =>
      [column.id, column.name + (column.occurrence > 1 ? ` [${column.occurrence}]` : '')])]
    for (const [key, [name]] of Object.entries(Fields.fields)) {
      const group = element('div', null, 'mapping-pair')
      field(group, key, name, file.mapping[key].column, available)
      field(group, key + 'Unit', '原始单位', file.mapping[key].unit, Fields.units[key])
      grid.append(group)
    }
    form.append(grid, element('button', '应用字段映射', 'primary'))
    form.addEventListener('submit', event => {
      event.preventDefault()
      const inputs = new FormData(form)
      const next = Object.fromEntries(Object.keys(Fields.fields).map(key =>
        [key, { column: inputs.get(key), unit: inputs.get(key + 'Unit') }]))
      audit('修改字段映射', file, null, { previous: file.mapping, current: next })
      file.mapping = next
      recalibrate(file)
      render()
    })
    mapping.append(form)
    const preview = file.rows[0]
    const columns = file.blocks[preview?.block ?? 0]?.columns ?? []
    const indexes = new Map(columns.map((column, index) => [column.id, index]))
    table($('preview'), ['原始列', '映射字段', preview ? `第 ${preview.line} 行值` : '原始值'], file.columns.map(column => [
      column.name + (column.occurrence > 1 ? ` [${column.occurrence}]` : ''),
      Object.keys(file.mapping).filter(key => file.mapping[key].column === column.id).map(key => Fields.fields[key][0]).join('、') || '保留原列',
      preview?.rawCells[indexes.get(column.id)] || '—',
    ]))
  }

  // 记录内部统一存 UTC ISO 字符串，显示时换成本地时间，否则会比实际早若干小时。
  const localTime = iso => {
    if (!iso) return '—'
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return String(iso)
    const pad = value => String(value).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
      `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }

  // 操作记录里存的是完整对象，表格里只显示能看懂的一行摘要；完整内容仍在元数据 JSON 里。
  function summary(action, detail, segmentId, fileId) {
    const text = value => {
      if (value == null) return '—'
      if (Array.isArray(value)) return value.map(text).join('、')
      if (typeof value === 'object') return value.label ?? value.name ?? value.id ?? '—'
      return String(value)
    }
    if (detail == null) return '—'
    if (Array.isArray(detail)) {
      const segments = detail.filter(item => item?.start != null && item?.end != null)
      if (segments.length) return `分段：${segments.map(item => `第 ${item.start}–${item.end} 行`).join('、')}`
      return detail.length ? text(detail) : '—'
    }
    if (typeof detail !== 'object') return String(detail)
    if (detail.reason !== undefined) return String(detail.reason || '已恢复')
    if (detail.visible !== undefined) return detail.visible ? '在对比图中显示' : '不在对比图中显示'
    if (detail.previous !== undefined || detail.current !== undefined)
      return `修改前 ${text(detail.previous)} → 修改后 ${text(detail.current)}`
    if (detail.result) return `合并到 ${text(detail.result)}`
    if (detail.newEnd !== undefined) return `新段第 ${detail.created?.startLine ?? '?'}–${detail.created?.endLine ?? '?'} 行，原段止于 ${detail.newEnd} 行`
    return Object.entries(detail).slice(0, 3).map(([key, value]) => `${key}：${text(value)}`).join('；')
  }

  function warningPanel(file) {
    const warnings = file?.warnings ?? []
    $('warning-title').textContent = `解析警告 (${warnings.length})`
    $('warning-download').disabled = !warnings.length
    if (warnings.some(item => item.line === null)) {
      $('warning-panel').open = true
    }
    const rows = warnings.slice(0, 40).map(item => [item.line, item.message, item.raw])
    table($('warnings'), ['行号', '警告', '原文'], rows, '当前没有解析警告。')
    if (warnings.length > rows.length) $('warnings').append(element('p', '显示前 40 条，可下载全部异常行。'))
    table($('history'), ['时间', '操作', '文件', '片段', '修改'], history.slice(-30).toReversed().map(item =>
      [localTime(item.time), item.action, item.fileId, item.segmentId,
        summary(item.action, item.detail, item.segmentId, item.fileId)]), '暂无修改记录。')
    if (history.length > 30) $('history').append(element('p', '显示最近 30 条。元数据 JSON 包含完整记录。'))
  }

  const summaryColumns = [
    ['mode', '速度模式'], ['target', '目标 IAS (kt)'], ['altitude', '高度来源'], ['lower', '起点 (ft)'], ['upper', '终点 (ft)'],
    ['count', '实验数'], ['valid', '有效重复'], ['time.mean', '平均用时 (s)'], ['time.sd', '用时 SD (s)'],
    ['time.min', '最短用时 (s)'], ['time.max', '最长用时 (s)'], ['fuel.mean', '平均耗油 (kg)'], ['fuel.sd', '耗油 SD (kg)'],
    ['fuel.min', '最少耗油 (kg)'], ['fuel.max', '最多耗油 (kg)'], ['integral.mean', '平均积分 (kg)'],
    ['vvi.mean', '平均垂直速度 (ft/min)'], ['timeVs300', '较 300 KIAS 用时差 (s)'], ['fuelVs300', '较 300 KIAS 耗油差 (kg)'],
  ]
  const property = (row, path) => path.split('.').reduce((value, key) => value?.[key], row)

  function renderResults(current) {
    const record = current.find(item => item.segment === selected)
    const results = $('run-results')
    results.replaceChildren()
    if (record) {
      const { result, segment, file, status } = record
      const complete = finite(result.duration)
      // 用 MSL 且未确认时，analyze 出来的状态是 incomplete，但数值其实是完整的，要单独说明。
      const provisional = status === 'incomplete' && complete && file.key === 'msl' && !file.settings.acceptMsl
      const headlines = {
        altitude_boundary_missing: '飞行未覆盖设定的测量区间',
        incomplete: '这段还没有完整测量结果',
        missing_data: complete ? '可查看用时，部分读数缺失' : '缺少计算用时的数据',
        time_reset: '测量区间内的时间跳回',
        large_gap: '测量区间内的记录不连续',
        inconsistent_fuel: '耗油读数需要核对',
        manually_excluded: '已从汇总排除',
        valid: '已算出爬升结果',
      }
      const headingClass = provisional ? 'run-heading status-warn'
        : status === 'valid' ? 'run-heading status-valid'
        : ['altitude_boundary_missing', 'incomplete'].includes(status) ? 'run-heading status-warn'
        : status === 'manually_excluded' ? 'run-heading status-muted'
        : 'run-heading status-bad'
      const heading = element('p', provisional ? '海拔高度试算，待确认后纳入汇总' : headlines[status] ?? statusLabel(status), headingClass)
      const notes = [...result.notes, segment.override && `自动判断为${statusLabel(result.status)}。人工修改原因为${segment.overrideReason}。`,
        (segment.excludedReason || segment.meta.excludeReason) && `排除原因：${segment.excludedReason || segment.meta.excludeReason}`].filter(Boolean)
      if (notes.length) heading.append(help('结果说明', notes.join('\n')))
      const header = element('div', null, 'result-header')
      header.append(element('h2', label(segment)), heading)
      results.append(header)
      const indicators = element('div', null, 'result-metrics')
      for (const [name, value, tone] of [
        ['测量范围', `${fmt(record.settings.lower)}–${fmt(record.settings.upper)} ft`, ''],
        ['爬升用时', complete ? `${fmt(result.duration)} s` : '—', 'metric-primary'],
        ['油箱耗油', finite(result.fuelUsed) ? `${fmt(result.fuelUsed)} kg` : '—', 'metric-primary'],
        ['流量积分', finite(result.integrated) ? `${fmt(result.integrated)} kg` : '—', 'metric-secondary'],
      ]) {
        const cell = element('div', null, tone ? `metric-card ${tone}` : 'metric-card')
        cell.append(element('span', name), element('strong', value))
        indicators.append(cell)
      }
      results.append(indicators)
      if (notes.length) {
        const callout = element('div', null, status === 'valid' && !provisional ? 'result-callout callout-info' : 'result-callout')
        for (const note of notes) callout.append(element('p', note))
        results.append(callout)
      }
      const values = element('div')
      table(values, ['指标', '结果', '指标', '结果', '指标', '结果'], Array.from({ length: Math.ceil(metrics.length / 3) }, (_, index) =>
        metrics.slice(index * 3, index * 3 + 3).flatMap(([key, title]) => [title, fmt(result[key])])))
      const edges = element('div')
      table(edges, ['测量边界', ...endpoints.map(([, title]) => title)], ['start', 'end'].map((edge, index) =>
        [index ? '终点' : '起点', ...endpoints.map(([name]) => fmt(result[edge]?.[name]))]))
      const source = element('details')
      source.append(element('summary', '查看端点原始样本'))
      const sourceTable = element('div')
      table(sourceTable, ['边界', '行号', '原始记录'], ['start','end'].flatMap(edge => {
        const point = result[edge]
        return point ? [...new Set([point.left, point.right])].map(line => [edge === 'start' ? '起点' : '终点', line,
          file.projected[file.rowIndex.get(line)].raw]) : []
      }))
      source.append(sourceTable)
      if (result.start || result.end || complete) {
        const details = element('details')
        const caption = element('summary', '查看计算细节')
        details.append(caption, values, edges, source)
        results.append(details)
      }
    } else results.append(element('p', '先在左侧选中一个飞行片段。'))
    const experiments = current.filter(item => item.segment.experiment)
    const comparable = experiments.filter(item => item.measurable && item.status === 'valid')
    table($('included-results'), ['实验', '速度模式', '目标 IAS', 'CI', '起始质量 (kg)', '起点 (ft)', '终点 (ft)',
      '用时 (s)', '耗油 (kg)', '积分 (kg)', '差值 (kg)', '平均垂直速度 (ft/min)', '数据质量', '纳入'], comparable.map(item => {
      const { segment, result, settings } = item
      return [label(segment), segment.meta.mode, segment.meta.mode === 'managed ECON' ? null : fmt(segment.meta.targetIas),
        fmt(segment.meta.ci), fmt(result.start?.mass), fmt(settings.lower), fmt(settings.upper),
        fmt(result.duration), fmt(result.fuelUsed), fmt(result.integrated), fmt(result.fuelDelta), fmt(result.meanVvi),
        segment.meta.rating || statusLabel(item.status), item.included ? '是' : '否']
    }), '暂无有效实验。请在分段中勾选“标记为实验”，并核对质量状态。')
    const summary = Core.summarize(experiments)
    table($('summary-results'), summaryColumns.map(([, title]) => title), summary.map(row => summaryColumns.map(([key]) => {
      const value = property(row, key)
      return key === 'altitude' ? altLabel(value) : finite(value) ? fmt(value) : value
    })), '等待标记实验。')
    const eligible = experiments.filter(item => item.included)
    const groups = new Map()
    for (const item of eligible) {
      const key = JSON.stringify([item.key, item.settings.lower, item.settings.upper])
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(item)
    }
    const series = []
    for (const group of groups.values()) {
      const points = group.map(({ result, segment, file, key }) => ({
        x: result.duration, y: result.fuelUsed, duration: result.duration, fuelUsed: result.fuelUsed, segment,
        label: `${label(segment)} [${file.id}]\n${segment.meta.mode} · ${altLabel(key)}\n${fmt(result.duration)} s · ${fmt(result.fuelUsed)} kg`,
      }))
      const first = group[0]
      const frontier = Core.pareto(points)
      series.push({ name: `Pareto · ${altLabel(first.key)} ${first.settings.lower}–${first.settings.upper} ft`,
        color: '#385c5c', width: 1, points: frontier })
      for (const point of points) series.push({
        color: Charts.color(point.segment.id - 1), markers: true, dashed: point.segment.meta.mode === 'managed ECON', points: [point],
      })
    }
    $('pareto-note').textContent = '空心点为 ECON。各高度来源与区间分别计算前沿。'
    $('pareto-png').disabled = !series.length
    comparison.update({ title: '时间–燃油 Pareto 图', xLabel: '爬升时间 (s)', yLabel: '油箱耗油 (kg)', series,
      empty: '纳入至少一趟有效实验后显示。' })
  }

  let current = []
  function render() {
    current = records()
    $('work-pages').hidden = !activeFile
    $('batch-results').hidden = !current.some(record => record.segment.experiment)
    $('overlay').hidden = current.length < 2
    $('align').disabled = !current.find(record => record.segment === selected)?.result.start
    if ($('align').disabled) $('align').checked = false
    renderFiles()
    renderVisibility(current)
    renderProfile(current)
    renderSegments(current)
    editSegment(current.find(record => record.segment === selected))
    settingsForm(activeFile)
    mappingForm(activeFile)
    warningPanel(activeFile)
    renderResults(current)
    for (const node of $('exports').querySelectorAll('button')) node.disabled = !files.length
    const count = curveRecords().length
    $('exports').querySelector('[data-export="curves"]').disabled = !count
    $('curve-count').textContent = count ? count + ' 段 · 相对时间、高度、速度与累计耗油' : '暂无有效爬升'
  }

  function download(data, type, name) {
    const blob = data instanceof Blob ? data : new Blob([data], { type })
    const url = URL.createObjectURL(blob)
    const link = element('a')
    link.href = url
    link.download = name
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 3000)
  }

  function exportRaw() {
    const headers = ['file_id','file_name','original_line','output_block','dataset_id','segment_id','experiment_label','clock_s','sim_s',
      'altitude_type','altitude_ft','pressure_altitude_ft','msl_altitude_ft','ias_kt','tas_kt','mach','vvi_fpm','fuel_kg',
      'ff1_kg_h','ff2_kg_h','total_ff_kg_h','total_mass_kg','latitude_deg','longitude_deg','source_values','unknown_fields','warnings']
    const rows = files.flatMap(file => {
      const byLine = new Map()
      for (const record of current.filter(item => item.file === file)) {
        for (const row of record.rows) byLine.set(row.line, record.segment)
      }
      return file.projected.map(row => {
        const segment = byLine.get(row.line)
        return [file.id,file.name,row.line,row.block + 1,file.blocks[row.block].dataset,segment?.id,
          segment?.experiment ? label(segment) : null,row.clock,row.sim,file.key,row[file.key],row.pressure,row.msl,
          row.ias,row.tas,row.mach,row.vvi,row.fuel,row.ff1,row.ff2,row.flow,row.mass,row.lat,row.lon,row.source,row.unknown,
          [...row.warnings, ...(row.altitudeSpike ? ['孤立高度跳值'] : []),
            ...(segment?.excludedReason ? ['片段已排除：' + segment.excludedReason] : [])].join('；')]
      })
    })
    return Core.csv(headers, rows)
  }

  function curveRecords() {
    return current.filter(r => !r.excluded && r.status === 'valid' && r.measurable &&
      (r.segment.experiment ? r.included : r.result.status === 'valid'))
  }

  function exportCurves() {
    const rows = []
    for (const { file, segment, key, result, inspection, included, rows: samples } of curveRecords()) {
      const target = segment.meta.mode === 'managed ECON' ? null : segment.meta.targetIas
      const { initial } = inspection
      for (const p of Core.climbPoints(samples, key, result)) {
        const elapsed = p.sim - result.start.sim
        const recovering = initial.state === 'recovered' && elapsed < initial.seconds
        rows.push(['F' + file.id + '-S' + segment.id, file.name, label(segment), included, segment.meta.mode,
          target, inspection.selectedSpeed, key, elapsed, p.altitude, p.ias, p.tas, p.mach, p.vvi,
          p.fuel, finite(p.fuel) ? result.start.fuel - p.fuel : null, p.flow, recovering ? 1 : 0])
      }
    }
    return Core.csv(['run_id','file_name','label','included','mode','target_ias_kt','estimated_target_kt',
      'altitude_source','elapsed_s','altitude_ft','ias_kt','tas_kt','mach','vvi_ft_min',
      'fuel_remaining_kg','fuel_used_kg','fuel_flow_kg_h','ias_recovering'], rows)
  }

  function exportRuns() {
    const headers = ['file_id','file_name','segment_id','segment_name','segment_start_line','segment_end_line','experiment_label',
      'altitude_type','analysis_lower_ft','analysis_upper_ft','kg_per_us_gal','gap_threshold_s','fuel_tolerance_kg','fuel_tolerance_percent',
      'quality_state','automatic_state','override_reason','included','quality_notes','segment_exclusion_reason',
      'run_id','altitude_tolerance_ft','initial_ias_state','checked_ias_kt','recovery_s','recovery_altitude_ft',
      ...metadata.map(([key]) => 'meta_' + key),
      ...['start','end'].flatMap(edge => endpoints.map(([key]) => `${edge}_${key}`)), ...metrics.map(([key]) => key)]
    const rows = current.filter(item => item.segment.experiment).map(({ file, segment, result, settings, key, status, included, inspection }) => [
      file.id,file.name,segment.id,segment.name,segment.startLine,segment.endLine,label(segment),key,settings.lower,settings.upper,
      settings.kgPerGallon,file.gap,settings.fuelToleranceKg,settings.fuelTolerancePercent,status,result.status,segment.overrideReason,
      included,result.notes.join('；'),segment.excludedReason,'F' + file.id + '-S' + segment.id,settings.altitudeToleranceFt,
      inspection?.initial.state,inspection?.initial.state === 'pending' ? null : inspection?.initial.value,
      inspection?.initial.seconds,inspection?.initial.altitude,...metadata.map(([name]) => segment.meta[name]),
      ...['start','end'].flatMap(edge => endpoints.map(([name]) => result[edge]?.[name])), ...metrics.map(([metric]) => result[metric]),
    ])
    return Core.csv(headers, rows)
  }

  function exportSummary() {
    const summary = Core.summarize(current.filter(item => item.segment.experiment))
    return Core.csv(summaryColumns.map(([, title]) => title), summary.map(row => summaryColumns.map(([key]) => {
      const value = property(row, key)
      // 与页面表格保持一致：高度来源导出中文名，不导内部键。
      if (key === 'altitude') return altLabel(value)
      return value
    })))
  }

  function exportMeta() {
    return JSON.stringify({ exportedAt: new Date().toISOString(), fieldMappingVersion: Fields.VERSION,
      files: files.map(file => ({ id: file.id, name: file.name, size: file.size, lineCount: file.lineCount, parsedAt: file.parsedAt,
        mapping: file.mapping, settings: file.settings, activeAltitude: file.key, gapSecondsUsed: file.gap,
        blocks: file.blocks, segments: file.segments, warnings: file.warnings })),
      results: current.filter(record => record.segment.experiment).map(record => ({
        fileId: record.file.id, segmentId: record.segment.id, settings: record.settings,
        result: record.result, inspection: record.inspection, status: record.status, included: record.included,
      })), history }, null, 2)
  }

  async function importFiles(selection) {
    if (importing || !selection.length) return
    if (batch === demoBatch) switchBatch(mainBatch)
    importing = true
    $('pick').disabled = true
    $('sample').disabled = true
    const errors = []
    try {
      for (const file of selection) {
        message(`正在读取 ${file.name}…`)
        try {
          const parsed = add(await file.text(), file.name, file.size)
          if (parsed.duplicateOf) errors.push(`${file.name} 与 [${parsed.duplicateOf.id}] 同名同长度，已作为 [${parsed.id}] 另行导入。确认是否重复计入。`)
          if (parsed.warnings.some(item => item.line === null)) errors.push(`${file.name} 里没找到可读的飞行记录。请确认选的是 X‑Plane 的 data.txt。详见「原始数据」。`)
        }
        catch (error) { errors.push(`${file.name} 读取失败（${error.message}）`) }
      }
      message(errors.join('；'))
      render()
    } finally {
      importing = false
      $('pick').disabled = false
      $('sample').disabled = false
      $('files').value = ''
    }
  }

  $('pick').addEventListener('click', () => $('files').click())
  $('files').addEventListener('change', () => importFiles([...$('files').files]))
  const drop = $('drop')
  drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('drag') })
  drop.addEventListener('dragleave', event => { if (!drop.contains(event.relatedTarget)) drop.classList.remove('drag') })
  drop.addEventListener('drop', event => {
    event.preventDefault()
    drop.classList.remove('drag')
    importFiles([...event.dataTransfer.files])
  })
  document.addEventListener('dragover', event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() })
  document.addEventListener('drop', event => { if (event.dataTransfer.files.length) event.preventDefault() })
  $('sample').addEventListener('click', () => {
    if (batch === demoBatch) {
      switchBatch(mainBatch)
      message('')
      render()
      return
    }
    switchBatch(demoBatch)
    if (files.length) {
      message('已切换到合成爬升示例。')
      render()
      return
    }
    const sample = globalThis.DataReaderSample
    const file = add(sample.data, 'sample-data.txt')
    file.settings.kgPerGallon = sample.kgPerGallon
    recalibrate(file)
    file.segments.forEach((segment, index) => {
      const specs = [['300 KIAS · 示例 1', 300, 'fixed IAS'], ['310 KIAS · 示例 2', 310, 'fixed IAS'], ['ECON · 示例 3', null, 'managed ECON']]
      const [label, targetIas, mode] = specs[index] ?? [segment.name, null, 'other']
      Object.assign(segment, { experiment: true, meta: { label, targetIas, mode, repeat: 1 } })
    })
    audit('载入合成示例标签', file, null, file.segments.map(segment => ({ id: segment.id, meta: segment.meta })))
    message('已加载合成爬升数据。')
    render()
  })
  $('active-file').addEventListener('change', event => {
    activeFile = files.find(file => file.id === Number(event.target.value))
    selected = activeFile ? recommendedSegment(activeFile) : null
    $('plot-scope').value = 'all'
    $('segment-feedback').textContent = ''
    render()
  })
  $('chart-mode').addEventListener('change', () => renderProfile(current))
  $('plot-scope').addEventListener('change', () => renderProfile(current))
  $('align').addEventListener('change', () => {
    if ($('align').checked && $('plot-scope').value === 'all') $('plot-scope').value = 'compare'
    renderProfile(current)
  })
  $('pareto-panel').addEventListener('toggle', () => { if ($('pareto-panel').open) comparison.draw() })
  for (const [id, plot, name] of [['plot-png', profile, 'flight-profile.png'], ['pareto-png', comparison, 'time-fuel-pareto.png']]) {
    $(id).addEventListener('click', () => plot.canvas.toBlob(blob => { if (blob) download(blob, 'image/png', name) }))
  }
  $('warning-download').addEventListener('click', () => {
    if (activeFile) download(activeFile.warnings.map(item => `第 ${item.line ?? '—'} 行｜${item.message}\n${item.raw}`).join('\n\n'),
      'text/plain;charset=utf-8', `warnings-${activeFile.id}.txt`)
  })
  $('exports').addEventListener('click', event => {
    const type = event.target.dataset.export
    if (type === 'raw') download(exportRaw(), 'text/csv;charset=utf-8', 'raw-samples.csv')
    else if (type === 'curves') download(exportCurves(), 'text/csv;charset=utf-8', 'climb-curves.csv')
    else if (type === 'runs') download(exportRuns(), 'text/csv;charset=utf-8', 'climb-runs.csv')
    else if (type === 'summary') download(exportSummary(), 'text/csv;charset=utf-8', 'run-summary.csv')
    else if (type === 'meta') download(exportMeta(), 'application/json', 'experiment-metadata.json')
  })

  render()
})()
