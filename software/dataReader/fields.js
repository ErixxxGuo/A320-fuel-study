(function (root) {
  'use strict'

  const fields = {
    clock: ['实际时钟', 's', ['real,time', 'real,s']],
    sim: ['模拟时钟', 's', ['totl,time', 'sim,s', 'sim_time,s']],
    flight: ['飞行计时器', 's', ['missn,time', 'flight_time,s']],
    timer: ['计时器', 's', ['timer,time']],
    pressure: ['压力高度', 'ft', ['p-alt,ftmsl', 'pressure_altitude,ft', 'pressure_altitude,m']],
    msl: ['MSL 高度', 'ft', ['cg,ftmsl', 'altitude,ftmsl', 'altitude,mmsl']],
    custom: ['自定义高度', 'ft', []],
    ias: ['IAS', 'kt', ['vind,kias', 'ias,kt']],
    setSpeed: ['选速读数', 'speed', ['set,speed']],
    tas: ['TAS', 'kt', ['vtrue,ktas', 'tas,kt']],
    gs: ['地速 GS', 'kt', ['vtrue,ktgs', 'gs,kt']],
    mach: ['Mach', '1', ['mach,ratio', 'mach,1']],
    vvi: ['垂直速度', 'ft/min', ['vvi,fpm', 'vvi,ft/min']],
    fuel: ['剩余燃油', 'kg', ['fuel,lb', 'fuel,kg']],
    mass: ['当前总质量', 'kg', ['total,lb', 'total,kg', 'gross,lb', 'gross,kg']],
    n1_1: ['发动机 1 N1', '%', ['n1__1,pcnt', 'n1_1,pcnt']],
    n1_2: ['发动机 2 N1', '%', ['n1__2,pcnt', 'n1_2,pcnt']],
    ff1: ['发动机 1 流量', 'kg/h', ['ff__1,gal/h', 'ff__1,lb/h', 'ff__1,kg/h', 'ff__1,kg/s']],
    ff2: ['发动机 2 流量', 'kg/h', ['ff__2,gal/h', 'ff__2,lb/h', 'ff__2,kg/h', 'ff__2,kg/s']],
    ffTotal: ['总流量', 'kg/h', ['ff_total,kg/h', 'ff_total,lb/h', 'ff_total,gal/h', 'ff_total,kg/s']],
    lat: ['纬度', '°', ['lat,deg']],
    lon: ['经度', '°', ['lon,deg']],
  }

  const units = {
    clock: ['s', 'h', 'ms'], sim: ['s', 'h', 'ms'], flight: ['s', 'h', 'ms'], timer: ['s', 'h', 'ms'],
    pressure: ['ft', 'm'], msl: ['ft', 'm'], custom: ['ft', 'm'],
    ias: ['kt', 'm/s'], tas: ['kt', 'm/s'], gs: ['kt', 'm/s'], mach: ['1'], vvi: ['ft/min', 'm/s'],
    setSpeed: ['speed'],
    fuel: ['kg', 'lb'], mass: ['kg', 'lb'], lat: ['°'], lon: ['°'],
    ff1: ['kg/h', 'kg/s', 'lb/h', 'gal/h', 'L/h'],
    ff2: ['kg/h', 'kg/s', 'lb/h', 'gal/h', 'L/h'],
    ffTotal: ['kg/h', 'kg/s', 'lb/h', 'gal/h', 'L/h'],
  }

  const canonical = value => value.trim().toLowerCase().split(',').map(part => part.trim().replace(/^_+/, '')).join(',')
  const sourceUnit = alias => ({
    time: 's', ftmsl: 'ft', mmsl: 'm', kias: 'kt', ktas: 'kt', ktgs: 'kt', fpm: 'ft/min', ratio: '1', deg: '°', pcnt: '%',
  })[alias.split(',')[1]] ?? alias.split(',')[1]

  function defaultMapping(columns) {
    return Object.fromEntries(Object.entries(fields).map(([key, [, unit, aliases]]) => {
      for (const alias of aliases) {
        const matches = columns.filter(column => canonical(column.name) === alias)
        if (matches.length === 1) return [key, { column: matches[0].id, unit: sourceUnit(alias) }]
      }
      return [key, { column: '', unit }]
    }))
  }

  function convert(value, unit, metric, kgPerGallon) {
    if (!Number.isFinite(value)) return null
    const factor = {
      lb: 0.45359237, 'lb/h': 0.45359237, 'kg/s': 3600, m: 1 / 0.3048,
      h: 3600, ms: 0.001, 'm/s': metric === 'ft/min' ? 60 / 0.3048 : 3600 / 1852,
      'gal/h': kgPerGallon, 'L/h': kgPerGallon / 3.785411784,
    }[unit] ?? 1
    if (['gal/h', 'L/h'].includes(unit) && !(kgPerGallon > 0)) return null
    return Number.isFinite(value * factor) ? value * factor : null
  }

  function project(file, mapping, settings) {
    const mapped = new Set(Object.values(mapping).map(item => item.column).filter(Boolean))
    const indexes = file.blocks.map(block => new Map(block.columns.map((column, index) => [column.id, index])))
    return file.rows.map(row => {
      const values = {}
      const source = {}
      for (const [key, [, metric]] of Object.entries(fields)) {
        const entry = mapping[key]
        const index = indexes[row.block].get(entry?.column)
        const value = index === undefined ? null : row.cells[index]
        source[key] = { name: index === undefined ? null : file.blocks[row.block].columns[index].name,
          raw: index === undefined ? null : row.rawCells[index], value, unit: entry?.unit ?? null }
        values[key] = convert(value, entry?.unit, metric, settings.kgPerGallon)
      }
      values.flow = values.ffTotal ?? (
        Number.isFinite(values.ff1) && Number.isFinite(values.ff2) ? values.ff1 + values.ff2 : null)
      return { ...row, ...values, source, unknown: file.blocks[row.block].columns.flatMap((column, index) =>
        mapped.has(column.id) ? [] : [{ field: column.name, occurrence: column.occurrence, value: row.rawCells[index] }]),
      }
    })
  }

  const api = { VERSION: '1.0.0', fields, units, defaultMapping, convert, project }
  if (typeof module === 'object') module.exports = api
  else root.DataReaderFields = api
})(globalThis)
