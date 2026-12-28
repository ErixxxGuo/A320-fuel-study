(function () {
  'use strict'

  const Core = globalThis.DataReader
  const Log = globalThis.DataReaderLog
  const { Fields, finite } = Core
  const Charts = globalThis.DataReaderCharts
  const $ = id => document.getElementById(id)
  const files = []
  let activeFile = null, demo = null, importing = false
  let targetNm = Core.defaults.targetNm

  const formatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
  const fmt = value => finite(value) ? formatter.format(value) : '—'
  const altLabel = key => Fields.fields[key]?.[0] ?? '高度'
  const message = text => { $('message').textContent = text }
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
    for (const header of headers) {
      const th = element('th')
      if (header instanceof Node) th.append(header)
      else th.textContent = header
      title.append(th)
    }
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

  function axisReading(name, value) {
    const [title, unit] = name.split(' (')
    const suffix = unit?.split(/[，)]/)[0]
    const digits = title === 'Mach' ? 3 : suffix === 'ft' || suffix === 'ft/min' ? 0 : 1
    return [title.replace('起始高度对齐时间', '相对时间'), fmt(Number(value.toFixed(digits))) +
      (suffix && suffix !== '无量纲' ? ' ' + suffix : '')]
  }


  const profile = new Charts.Plot($('flight-chart'), $('flight-hover'))
  options($('chart-mode'), Object.entries(Charts.modes).map(([key, [title]]) => [key, title]), 'profile')

  function renderProfile(record) {
    if (!record) return
    const { rows, key, result, file } = record
    const mode = $('chart-mode').value
    const [, xLabel, yLabel, xKey, yKey] = Charts.modes[mode]
    const axis = label => label.replace('高度 (ft)', altLabel(key) + ' (ft)')
    const actualX = axis(xLabel)
    const actualY = axis(yLabel)
    const read = (row, field) => field === 'altitude' ? row[key] : row[field]
    const point = (x, y, title) => ({ x, y, label: () => ({
      title, axes: [axisReading(actualY, y), axisReading(actualX, x)]
    }) })
    const points = []
    for (const [index, row] of rows.entries()) {
      if (index && Core.discontinuity(rows[index - 1], row, key, file.gap)) points.push(null)
      const x = read(row, xKey), y = read(row, yKey)
      points.push(finite(x) && finite(y) ? point(x, y, '原始行 ' + row.line) : null)
    }
    const series = [{ color: '#175fc4', points, markers: rows.length === 1, width: 2.5 }]
    const boundaries = []
    if (mode === 'profile') {
      boundaries.push(record.settings.lower, record.settings.upper)
      const markers = [[result.start, '测量起点'], [result.end, '爬升终点'],
        [result.range?.end, record.settings.targetNm + ' NM 截断点']]
      for (const [p, title] of markers) {
        if (!p) continue
        series.push({ color: '#007c71', markers: true, points: [{ ...point(p.sim, p.altitude, title),
          caption: p === result.range?.end ? record.settings.targetNm + ' NM' : null }] })
      }
    }
    profile.update({ xLabel: actualX, yLabel: actualY, series, boundaries, empty: '这一段缺少可用读数，请切换图表或片段。' })
  }

  function analyze(record) {
    const { rows, file, segment, key } = record
    const settings = { ...file.settings, targetNm, startMode: segment.startMode, startLine: segment.measureLine }
    const result = Core.analyze(rows, key, settings, file.gap, file.warnings)
    Object.assign(record, { settings, result, status: result.status,
      inspection: Core.inspectClimb(rows, key, file.gap, result, segment.meta.targetMach ?? 0.78) })
  }

  function choose(file, selected) {
    file.selected = selected
    for (const record of file.records) record.excluded = record !== selected
  }

  function prepare(file) {
    const rows = Core.markHeightSpikes(Fields.project(file, file.mapping, file.settings), file.key)
    file.gap = Core.gapThreshold(rows, file.settings)
    const previous = file.records
    const indexes = new Map(rows.map((row, i) => [row.line, i]))
    file.records = Core.detectSegments(rows, file.key, file.gap).map((range, index) => {
      const samples = rows.slice(indexes.get(range.startLine), indexes.get(range.endLine) + 1)
      const segment = previous?.[index]?.segment ?? { ...range, id: index + 1, meta: {} }
      const record = { file, segment, key: file.key, rows: samples, info: Core.describe(samples, file.key, file.gap) }
      analyze(record)
      return record
    })
    file.best = Core.recommend(file.records)?.record
    choose(file, file.manual && file.selected ? file.records[file.selected.segment.id - 1] : file.best)
  }

  function add(text, name, size, demoFile = false) {
    const file = Core.parse(text, name, size)
    file.mapping = Fields.defaultMapping(file.columns)
    file.settings = { ...Core.trialSettings }
    file.demo = demoFile
    if (demoFile) file.settings.kgPerGallon = DataReaderSample.kgPerGallon
    file.key = Core.altitudeKey(file.mapping, file.settings)
    prepare(file)
    return file
  }

  function showSegments(file) {
    const list = $('segment-list')
    list.replaceChildren()
    $('segment-count').textContent = '共 ' + file.records.length + ' 段。只分析当前段，切换不会改动原始文件。'
    for (const record of file.records) {
      const { segment, info, result, excluded } = record
      const item = button('', () => {
        file.manual = record !== file.best
        choose(file, record)
        $('segments').close()
        render()
      })
      item.setAttribute('aria-pressed', String(!excluded))
      const state = excluded ? '已排除' : '当前分析'
      const tag = record === file.best ? ' · 自动推荐' : ''
      item.append(element('strong', '片段 ' + segment.id + '　' + state + tag),
        element('span', '第 ' + segment.startLine + '–' + segment.endLine + ' 行，' + info.count + ' 条读数'),
        element('span', fmt(info.profile.min) + '–' + fmt(info.profile.max) + ' ft　' + fmt(info.profile.duration) + ' s'),
        element('span', result.range?.end ? '完整覆盖统一航程' : result.status === 'valid' ?
          '爬升有效，' + result.range.status : Core.statuses[result.status]))
      list.append(item)
    }
    $('segments').showModal()
  }

  function updateSettings(record, density, distance, msl) {
    const file = record.file
    if (distance !== targetNm) {
      targetNm = distance
      for (const f of [...files, demo].filter(Boolean)) {
        if (f === file) continue
        for (const r of f.records) analyze(r)
        f.best = Core.recommend(f.records)?.record
        if (!f.manual) choose(f, f.best)
      }
    }
    Object.assign(file.settings, { kgPerGallon: density, acceptMsl: msl })
    prepare(file)
    render()
  }

  function render() {
    const file = activeFile
    const selected = file?.selected
    const archived = file?.archived
    $('show-segments').hidden = !!archived
    $('sample').hidden = !!archived
    $('exit-archive').hidden = !archived
    $('return-book').hidden = !archived
    $('drop').classList.toggle('has-data', !!file)
    $('recent').hidden = !!file
    $('climb-checks').hidden = !selected
    $('mast-meta').textContent = file?.demo ? '示例数据' : 'X-Plane 12 Data Output'
    $('batch').textContent = archived ? archived.label + ' · ' + file.name : file ? file.name : '拖入 X-Plane 的 data.txt'
    $('pick').textContent = file ? '继续导入' : '导入 data.txt'
    $('sample').textContent = file === demo && demo ? '返回我的数据' : '加载示例'
    $('file-choice').hidden = !!archived || files.length < 2 || file === demo
    options($('active-file'), files.map((item, i) => [i, '[' + (i + 1) + '] ' + item.name]), files.indexOf(file))
    $('show-segments').textContent = '飞行片段' + (file?.selected !== file?.best ? ' · 手动' : '')
    renderProfile(selected)
    review.show(selected, file?.demo)
  }

  let previousFile, previousChart
  function openArchive(run, source, bytes) {
    if (importing) throw Error('请等本次导入完成。')
    const file = Log.replay(run, source)
    if (!activeFile?.archived) {
      previousFile = activeFile
      previousChart = $('chart-mode').value
    }
    file.bytes = bytes
    activeFile = file
    $('chart-mode').value = 'profile'
    message('')
    render()
  }
  function exitArchive() {
    if (!activeFile?.archived) return
    activeFile = previousFile
    $('chart-mode').value = previousChart
    render()
  }
  $('exit-archive').onclick = exitArchive

  async function importFiles(selection) {
    if (importing || !selection.length) return
    importing = true
    $('pick').disabled = $('sample').disabled = true
    const errors = []
    try {
      for (const entry of selection) {
        message('正在读取 ' + entry.name + '…')
        try {
          const bytes = new Uint8Array(await entry.arrayBuffer())
          const { text, raw_sha256, source_hash } = await Log.identify(bytes)
          const file = add(text, entry.name, bytes.length, Log.normalize(text) === Log.normalize(DataReaderSample.data))
          if (!file.selected) { errors.push(entry.name + ' 没有可分析的飞行记录。'); continue }
          Object.assign(file, { bytes, digest: source_hash, rawHash: raw_sha256 })
          files.push(file)
          activeFile = file
        } catch (error) { errors.push(entry.name + ' 读取失败。' + error.message) }
      }
      message(errors.join('　'))
      $('chart-mode').value = 'profile'
      render()
    } finally {
      importing = false
      $('pick').disabled = $('sample').disabled = false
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
  $('sample').onclick = () => {
    demo ??= add(DataReaderSample.data, '示例飞行', undefined, true)
    activeFile = activeFile === demo ? files.at(-1) : demo
    message('')
    render()
  }
  $('active-file').onchange = e => { activeFile = files[Number(e.target.value)]; render() }
  $('chart-mode').onchange = () => renderProfile(activeFile?.selected)
  $('show-segments').onclick = () => showSegments(activeFile)
  $('close-segments').onclick = () => $('segments').close()
  $('reset-segments').onclick = () => {
    activeFile.manual = false
    choose(activeFile, activeFile.best)
    $('segments').close()
    render()
  }
  const review = DataReaderReview({ $, element, table, button, field, options, download, render,
    analyze, updateSettings, fmt, altLabel, openArchive, exitArchive })
  render()
})()
