import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  atmosphere,
  crossoverAltitudeM,
  haversineNm,
  runPrediction,
  CONST,
} from '../src/engine.mjs';

test('ISA atmosphere is continuous across tropopause (11,000 m)', () => {
  const below = atmosphere(10999.99);
  const above = atmosphere(11000.01);
  assert.ok(Math.abs(below.temp - above.temp) < 1e-3);
  assert.ok(Math.abs(below.pressure - above.pressure) < 1);
  assert.ok(Math.abs(below.rho - above.rho) < 1e-5);
  // Stratosphere temperature stays constant at 216.65 K
  const fl390 = atmosphere(39000 * CONST.FT_TO_M);
  assert.ok(Math.abs(fl390.temp - 216.65) < 1e-6);
});

test('Crossover altitude matches standard A320neo values', () => {
  // 300 KIAS / M0.78 exact ISA crossover is ~29,314 ft
  const alt300Ft = crossoverAltitudeM(300, 0.78) / CONST.FT_TO_M;
  assert.ok(alt300Ft > 29200 && alt300Ft < 29400, `Unexpected crossover: ${alt300Ft} ft`);
});

test('Step-size convergence (50 ft vs 100 ft vs 200 ft)', () => {
  const r50 = runPrediction({ stepFt: 50 });
  const r100 = runPrediction({ stepFt: 100 });
  const r200 = runPrediction({ stepFt: 200 });
  assert.ok(Math.abs(r100.summary.totalTimeS - r50.summary.totalTimeS) < 0.2);
  assert.ok(Math.abs(r100.summary.totalFuelKg - r50.summary.totalFuelKg) < 0.2);
  assert.ok(Math.abs(r200.summary.totalTimeS - r100.summary.totalTimeS) < 0.5);
});

test('Baseline 300 KIAS 65t FL350 M0.78 produces realistic A320neo performance', () => {
  const res = runPrediction({
    initialMassKg: 65000,
    startAltFt: 10000,
    cruiseAltFt: 35000,
    startIasKt: 250,
    targetIasKt: 300,
    climbMach: 0.78,
    cruiseMach: 0.78,
    routeDistanceNm: 200,
  });
  // Climb time 10k->FL350 typically 12-18 min (720-1080 s)
  assert.ok(res.summary.tocTimeS > 650 && res.summary.tocTimeS < 1200, `TOC time: ${res.summary.tocTimeS}s`);
  // Climb distance typically 85-135 NM
  assert.ok(res.summary.tocDistNm > 80 && res.summary.tocDistNm < 145, `TOC dist: ${res.summary.tocDistNm} NM`);
  // Cruise fuel flow ~2000-2500 kg/h for 65t A320neo
  assert.ok(
    res.summary.avgCruiseFfKgH > 1800 && res.summary.avgCruiseFfKgH < 2600,
    `Cruise FF: ${res.summary.avgCruiseFfKgH} kg/h`
  );
  // Stratosphere cruise (FL380) also works cleanly
  const fl380 = runPrediction({ cruiseAltFt: 38000, routeDistanceNm: 220 });
  assert.ok(fl380.summary.totalFuelKg > 0 && fl380.summary.tocDistNm < 220);
});

test('Speed trend 280 vs 300 vs 320 KIAS matches physical expectations', () => {
  const r280 = runPrediction({ targetIasKt: 280, routeDistanceNm: 200 });
  const r300 = runPrediction({ targetIasKt: 300, routeDistanceNm: 200 });
  const r320 = runPrediction({ targetIasKt: 320, routeDistanceNm: 200 });
  // Faster IAS arrives earlier at common endpoint
  assert.ok(r320.summary.totalTimeS < r300.summary.totalTimeS);
  assert.ok(r300.summary.totalTimeS < r280.summary.totalTimeS);
  // Faster IAS climbs shallower (TOC further out)
  assert.ok(r320.summary.tocDistNm > r300.summary.tocDistNm);
  assert.ok(r300.summary.tocDistNm > r280.summary.tocDistNm);
});

test('Haversine distance helper works accurately', () => {
  // 1 degree latitude = ~60 NM
  const d = haversineNm(51.0, 0.0, 52.0, 0.0);
  assert.ok(Math.abs(d - 60) < 0.3, `Got ${d} NM`);
});

test('predictor.html embedded physics matches src/engine.mjs exactly', () => {
  const html = fs.readFileSync(new URL('../predictor.html', import.meta.url), 'utf8');
  const m = html.match(/<script>([\s\S]*?)\/\/ === UI Controller ===/);
  assert.ok(m, 'Embedded physics script block not found in predictor.html');
  const sandbox = {};
  vm.runInNewContext(`${m[1]}\nthis.runPrediction = runPrediction;`, sandbox);
  const cfg = {
    aircraft: 'ToLiss A320neo V1.3.2',
    engineId: 'LEAP-1A26',
    startWaypoint: 'GATE1',
    endWaypoint: 'GATE2',
    routeDistanceNm: 200,
    startAltFt: 10000,
    cruiseAltFt: 35000,
    startIasKt: 250,
    targetIasKt: 300,
    climbMach: 0.78,
    cruiseMach: 0.78,
    initialMassKg: 65000,
    isaDevC: 0,
    esfAcc: 0.30,
    kClb: 0.88,
    nRho: 0.78,
    cf1: 1.05e-5,
    cf2Kt: 640,
    cfCr: 0.96,
    waveDrag: true,
  };
  const rEngine = runPrediction(cfg);
  const rHtml = sandbox.runPrediction(cfg);
  assert.ok(Math.abs(rEngine.summary.totalTimeS - rHtml.summary.totalTimeS) < 1e-9);
  assert.ok(Math.abs(rEngine.summary.totalFuelKg - rHtml.summary.totalFuelKg) < 1e-9);
  assert.ok(Math.abs(rEngine.summary.tocDistNm - rHtml.summary.tocDistNm) < 1e-9);
});
