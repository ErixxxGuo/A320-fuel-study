(function (root) {
  'use strict'
  const { finite } = root.DataReader
  const colors = ['#0e6e68', '#c04f1d', '#3358b8', '#8f3474', '#6b6e14', '#006e9c', '#a32c38', '#2f7848']
  function color(index) {
    return colors[index] ?? `hsl(${Math.round(index * 137.508) % 360} 62% 36%)`
  }
  const modes = {
    profile: ['上升剖面', '模拟时间 (s)', '高度 (ft)', 'sim', 'altitude'],
    ias: ['高度–IAS', '高度 (ft)', 'IAS (kt)', 'altitude', 'ias'],
    tas: ['高度–TAS', '高度 (ft)', 'TAS (kt)', 'altitude', 'tas'],
    mach: ['高度–Mach', '高度 (ft)', 'Mach (无量纲)', 'altitude', 'mach'],
    vvi: ['高度–垂直速度', '高度 (ft)', '垂直速度 (ft/min)', 'altitude', 'vvi'],
    fuel: ['高度–剩余燃油', '高度 (ft)', '剩余燃油 (kg)', 'altitude', 'fuel'],
    flow: ['高度–燃油流量', '高度 (ft)', '总燃油流量 (kg/h)', 'altitude', 'flow'],
    timeFuel: ['时间–剩余燃油', '模拟时间 (s)', '剩余燃油 (kg)', 'sim', 'fuel'],
  }
  const tickFormat = new Intl.NumberFormat('en', { maximumSignificantDigits: 5 })
  const boundaryFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 0 })
  const uiSans = '"Segoe UI Variable", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif'
  const monoFont = '"Cascadia Mono", "Consolas", "SFMono-Regular", monospace'

  function scale(low, high, intervals) {
    if (low === high) {
      const padding = Math.abs(low) * 0.05 || 1
      low -= padding
      high += padding
    }
    const rough = (high - low) / intervals
    const power = 10 ** Math.floor(Math.log10(rough))
    const step = ([1, 2, 2.5, 5, 10].find(factor => factor * power >= rough) ?? 10) * power
    const first = Math.floor(low / step)
    const last = Math.ceil(high / step)
    return { low: first * step, high: last * step,
      ticks: Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step) }
  }

  function layoutLegend(context, items, maxWidth) {
    const rows = []
    let current = []
    let width = 0
    const swatchWidth = 24
    const itemGap = 16
    context.font = `500 11.5px ${uiSans}`
    for (const item of items) {
      const labelWidth = context.measureText(item.name).width
      const total = swatchWidth + labelWidth
      if (current.length && width + itemGap + total > maxWidth) {
        rows.push(current)
        current = [item]
        width = total
      } else {
        width += (current.length ? itemGap : 0) + total
        current.push(item)
      }
    }
    if (current.length) rows.push(current)
    return rows
  }

  class Plot {
    constructor(canvas, tooltip) {
      this.canvas = canvas
      this.tooltip = tooltip
      this.model = { title: '', series: [] }
      this.locations = []
      this.resize = new ResizeObserver(() => this.draw())
      this.resize.observe(canvas)
      canvas.addEventListener('pointermove', event => this.hover(event))
      canvas.addEventListener('pointerleave', () => { this.tooltip.hidden = true })
    }

    update(model) {
      this.model = model
      this.tooltip.hidden = true
      this.draw()
    }

    draw() {
      const { canvas, model } = this
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (!width || !height) return
      const ratio = Math.min(3, window.devicePixelRatio || 1)
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      const context = canvas.getContext('2d')
      context.scale(ratio, ratio)
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, width, height)
      this.locations = []
      this.cells = null
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
      for (const series of model.series) {
        for (const point of series.points) {
          if (!point || !finite(point.x) || !finite(point.y)) continue
          minX = Math.min(minX, point.x)
          maxX = Math.max(maxX, point.x)
          minY = Math.min(minY, point.y)
          maxY = Math.max(maxY, point.y)
        }
      }
      if (!finite(minX)) {
        context.font = `500 13px ${uiSans}`
        context.fillStyle = '#5d7084'
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillText(model.empty ?? '选择至少一个含有效数据的片段。', width / 2, height / 2, width - 32)
        return
      }
      // 图例太多时会把绘图区挤扁，超出后按行数截断，避免坐标区高度为负。
      const legendItems = model.series.filter(series => series.name)
      const left = width > 450 ? 78 : 62
      const right = width - 20
      const maxLegendRows = Math.max(2, Math.floor((height - 200) / 18))
      const allLegendRows = layoutLegend(context, legendItems, right - left)
      const legendRows = allLegendRows.slice(0, maxLegendRows)
      const hiddenLegend = allLegendRows.length - legendRows.length
      const legendHeight = legendRows.length ? legendRows.length * 18 + 8 : 0
      const top = 16
      const bottom = Math.max(top + 60, height - 56 - legendHeight)
      const xScale = scale(minX, maxX, width > 550 ? 7 : 4)
      const yScale = scale(minY, maxY, 6)
      const x = value => left + (value - xScale.low) / (xScale.high - xScale.low) * (right - left)
      const y = value => bottom - (value - yScale.low) / (yScale.high - yScale.low) * (bottom - top)

      // 标题和副标题由页面上方的 h2 负责，画布内不再重复。
      context.lineWidth = 1
      context.strokeStyle = '#e7edf4'
      context.font = `11px ${monoFont}`
      context.fillStyle = '#5c7084'
      context.textAlign = 'center'
      for (const value of xScale.ticks) {
        const px = Math.round(x(value)) + 0.5
        context.beginPath()
        context.moveTo(px, top)
        context.lineTo(px, bottom + 4)
        context.stroke()
        context.fillText(tickFormat.format(value), px, bottom + 15)
      }
      context.textAlign = 'right'
      for (const value of yScale.ticks) {
        const py = Math.round(y(value)) + 0.5
        context.beginPath()
        context.moveTo(left - 4, py)
        context.lineTo(right, py)
        context.stroke()
        context.fillText(tickFormat.format(value), left - 8, py, left - 24)
      }

      context.strokeStyle = '#c5d2df'
      context.beginPath()
      context.moveTo(left + 0.5, top)
      context.lineTo(left + 0.5, bottom + 0.5)
      context.lineTo(right, bottom + 0.5)
      context.stroke()

      context.font = `600 11.5px ${uiSans}`
      context.fillStyle = '#33465c'
      context.textAlign = 'center'
      context.fillText(model.xLabel, (left + right) / 2, bottom + 31, right - left)
      context.save()
      context.translate(14, (top + bottom) / 2)
      context.rotate(-Math.PI / 2)
      context.fillText(model.yLabel, 0, 0, bottom - top)
      context.restore()

      context.save()
      context.beginPath()
      const margin = model.series.some(s => s.markers) ? 6 : 1
      context.rect(left - margin, top - margin, right - left + margin * 2, bottom - top + margin * 2)
      context.clip()
      for (const boundary of model.boundaries ?? []) {
        if (boundary < yScale.low || boundary > yScale.high) continue
        const by = Math.round(y(boundary)) + 0.5
        context.save()
        context.strokeStyle = 'rgba(176, 101, 28, 0.58)'
        context.lineWidth = 1.15
        context.setLineDash([4, 4])
        context.beginPath()
        context.moveTo(left, by)
        context.lineTo(right, by)
        context.stroke()
        context.setLineDash([])
        const tag = `${boundaryFormat.format(boundary)} ft`
        context.font = `600 10.5px ${monoFont}`
        const tagWidth = context.measureText(tag).width + 10
        const tagY = by - top > 18 ? by - 10 : by + 10
        const onLeft = by < (top + bottom) / 2
        const boxX = onLeft ? left + 5 : right - tagWidth - 4
        context.fillStyle = 'rgba(255, 250, 242, 0.92)'
        context.fillRect(boxX, tagY - 8, tagWidth, 16)
        context.fillStyle = '#9a5209'
        context.textAlign = onLeft ? 'left' : 'right'
        context.textBaseline = 'middle'
        context.fillText(tag, onLeft ? boxX + 5 : right - 9, tagY)
        context.restore()
      }

      for (const series of model.series) {
        context.strokeStyle = series.color
        context.fillStyle = series.color
        context.lineWidth = series.width ?? 1.85
        context.lineJoin = 'round'
        context.lineCap = 'round'
        context.setLineDash(series.dashed ? [6, 4] : [])
        const markerPoints = []
        let consecutive = false
        context.beginPath()
        for (const point of series.points) {
          if (!point || !finite(point.x) || !finite(point.y)) {
            consecutive = false
            continue
          }
          const px = x(point.x)
          const py = y(point.y)
          if (point.label) this.locations.push({ px, py, label: point.label })
          if (series.markers) markerPoints.push([px, py, point.caption])
          else if (consecutive) context.lineTo(px, py)
          else {
            context.moveTo(px, py)
            context.lineTo(px + 0.01, py)
          }
          consecutive = true
        }
        if (!series.markers) context.stroke()
        context.setLineDash([])
        const captions = []
        for (const [px, py, caption] of markerPoints) {
          context.beginPath()
          context.arc(px, py, 5.2, 0, Math.PI * 2)
          context.fillStyle = '#ffffff'
          context.fill()
          context.beginPath()
          context.arc(px, py, 3.6, 0, Math.PI * 2)
          if (series.dashed) {
            context.strokeStyle = series.color
            context.lineWidth = 2
            context.stroke()
          } else {
            context.fillStyle = series.color
            context.fill()
          }
          if (!caption) continue
          context.font = `600 12px ${uiSans}`
          context.textAlign = 'center'
          context.textBaseline = 'middle'
          const half = context.measureText(caption).width / 2 + 3
          const cx = Math.max(left + half, Math.min(right - half, px))
          for (const cy of [py - 15, py + 15, py - 32, py + 32]) {
            if (cy < top + 8 || cy > bottom - 8 ||
                captions.some(([x, y]) => Math.abs(cx - x) < 2 * half && Math.abs(cy - y) < 16) ||
                markerPoints.some(([x, y]) => Math.abs(cx - x) < half + 4 && Math.abs(cy - y) < 12)) continue
            captions.push([cx, cy])
            context.fillStyle = '#ffffffeb'
            context.fillRect(cx - half, cy - 7, 2 * half, 14)
            context.fillStyle = '#164377'
            context.fillText(caption, cx, cy)
            break
          }
        }
      }
      context.restore()

      if (legendRows.length) {
        context.font = `500 11.5px ${uiSans}`
        context.textAlign = 'left'
        context.textBaseline = 'middle'
        const startY = bottom + 50
        for (const [rowIndex, row] of legendRows.entries()) {
          let cursorX = left
          const rowY = startY + rowIndex * 18
          // 最后一行末尾提示还有多少条没画出来。
          const isLast = rowIndex === legendRows.length - 1 && hiddenLegend > 0
          for (const item of isLast ? row.slice(0, -1) : row) {
            context.save()
            context.strokeStyle = item.color
            context.fillStyle = item.color
            context.lineWidth = 2.4
            context.setLineDash(item.dashed ? [5, 3] : [])
            context.beginPath()
            context.moveTo(cursorX, rowY)
            context.lineTo(cursorX + 18, rowY)
            context.stroke()
            context.setLineDash([])
            if (item.markers) {
              context.beginPath()
              context.arc(cursorX + 9, rowY, 3, 0, Math.PI * 2)
              context.fill()
            }
            context.restore()
            context.fillStyle = '#33465c'
            context.fillText(item.name, cursorX + 24, rowY)
            cursorX += 24 + context.measureText(item.name).width + 16
          }
          if (isLast) {
            context.fillStyle = '#7d8fa2'
            context.fillText(`另有 ${hiddenLegend} 段未在图例列出`, cursorX, rowY)
          }
        }
      }
    }

    indexLocations() {
      // 一条长日志可能有上万点，逐个比距离会让鼠标移动发涩。按 32 px 网格分桶。
      this.cells = new Map()
      for (const location of this.locations) {
        const cell = `${Math.floor(location.px / 32)}:${Math.floor(location.py / 32)}`
        const bucket = this.cells.get(cell)
        if (bucket) bucket.push(location)
        else this.cells.set(cell, [location])
      }
    }

    hover(event) {
      if (!this.cells) this.indexLocations()
      const cellX = Math.floor(event.offsetX / 32)
      const cellY = Math.floor(event.offsetY / 32)
      const reach = 24 ** 2
      let nearest, limit = reach
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const location of this.cells.get(`${cellX + dx}:${cellY + dy}`) ?? []) {
            const distance = (event.offsetX - location.px) ** 2 + (event.offsetY - location.py) ** 2
            if (distance >= limit) continue
            nearest = location
            limit = distance
          }
        }
      }
      if (typeof nearest?.label === 'function') {
        const { title, axes } = nearest.label()
        const heading = document.createElement('small')
        heading.textContent = title
        this.tooltip.replaceChildren(heading)
        for (const [name, value] of axes) {
          const row = document.createElement('span')
          const number = document.createElement('b')
          number.textContent = value
          row.append(name, number)
          this.tooltip.append(row)
        }
        this.tooltip.classList.remove('left')
      } else this.tooltip.textContent = nearest?.label ?? ''
      this.tooltip.hidden = !nearest
      if (!nearest) return
      // 小信息卡跟随鼠标，靠近右边缘或底边缘时自动翻转，避免超出画布。
      const rect = this.canvas.getBoundingClientRect()
      const parentRect = this.tooltip.offsetParent?.getBoundingClientRect() ?? rect
      const pointerX = event.clientX - parentRect.left
      const pointerY = event.clientY - parentRect.top
      const tipW = this.tooltip.offsetWidth || 160
      const tipH = this.tooltip.offsetHeight || 68
      const pad = 12
      const gap = 14
      const maxLeft = Math.max(pad, parentRect.width - tipW - pad)
      const maxTop = Math.max(pad, parentRect.height - tipH - pad)
      const left = pointerX + gap + tipW <= parentRect.width - pad
        ? pointerX + gap
        : pointerX - gap - tipW
      const top = pointerY - tipH - gap >= pad
        ? pointerY - tipH - gap
        : pointerY + gap
      this.tooltip.style.left = Math.min(Math.max(pad, left), maxLeft) + 'px'
      this.tooltip.style.top = Math.min(Math.max(pad, top), maxTop) + 'px'
      this.tooltip.style.right = 'auto'
    }
  }
  root.DataReaderCharts = { Plot, modes, color }
})(globalThis)
