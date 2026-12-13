(function (root) {
  'use strict'
  const header = ['_real,_time', '_totl,_time', 'missn,_time', 'timer,_time', '_Vind,_kias', 'Vtrue,_ktas',
    '_Mach,ratio', '__VVI,__fpm', '__lat,__deg', '__lon,__deg', '___CG,ftMSL', 'p-alt,ftMSL',
    '_fuel,___lb', 'total,___lb', 'gross,___lb', 'FF__1,gal/h', 'FF__2,gal/h', 'N1__1,_pcnt']
  const row = cells => cells.join(' | ') + ' |'
  const scenarios = [[300, 760, 4550], [310, 728, 5000], [289, 800, 4120]]
  const kgPerGallon = 3
  const lb = kg => kg / 0.45359237
  const blocks = scenarios.map(([ias, duration, fuelFlow], index) => {
    const dataset = index + 1
    const lines = [`Data set ${dataset}`, row(header)]
    for (let time = 0; time <= duration + 124; time += 4) {
      const fraction = (time - 60) / duration
      const altitude = 10000 + fraction * 25000
      const progress = Math.min(1, Math.max(0, fraction))
      const fuel = 6900 - fuelFlow * time / 3600
      const values = [time + dataset * 1100, time, time, time, ias - 5 + Math.min(5, time / 12) - 36 * Math.max(0, progress - 0.7),
        341 + progress * 110, 0.52 + progress * 0.26, 25000 / duration * 60, 51.48 + progress * 0.6, -0.43 - progress * 1.1,
        altitude + 24, altitude, lb(fuel), lb(51100 + fuel), 175000, fuelFlow / (2 * kgPerGallon), fuelFlow / (2 * kgPerGallon), 87]
      lines.push(row(values.map(value => value.toFixed(6))))
    }
    return lines.join('\n')
  })
  const data = '# 合成示例：三趟爬升，质量换算系数 3 kg/US gal\n\n' + blocks.join('\n\n') + '\n'
  const sample = { data, kgPerGallon }
  if (typeof module === 'object') module.exports = sample
  else root.DataReaderSample = sample
})(globalThis)
