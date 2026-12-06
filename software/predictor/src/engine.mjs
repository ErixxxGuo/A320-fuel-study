// Stage A Predictor - A320neo (ToLiss V1.3.2) Physics Engine
// References: EUROCONTROL BADA 3.4, OpenAP (Sun et al., 2020), Bartel & Young (2008), Gur et al. (2010)
// All internal calculations use SI units: m, s, kg, N, Pa, K.

export const CONST = {
  G: 9.80665,
  R: 287.05287,
  GAMMA: 1.4,
  T0: 288.15,
  P0: 101325,
  RHO0: 1.225,
  A0: 340.294,
  BETA: -0.0065,
  H_TROP: 11000,
  T_TROP: 216.65,
  DELTA_TROP: Math.pow(216.65 / 288.15, 9.80665 / (287.05287 * 0.0065)),
  FT_TO_M: 0.3048,
  NM_TO_M: 1852,
  KT_TO_MS: 1852 / 3600,
};

export const ENGINE_PRESETS = {
  'LEAP-1A26': {
    id: 'LEAP-1A26',
    label: 'CFM LEAP-1A26 (A320-251N)',
    f00: 120640,        // N per engine (ICAO EEDB)
    bpr: 11.0,          // Bypass ratio
    kClb: 0.88,         // Max climb thrust ratio prior
    nRho: 0.78,         // Altitude density lapse exponent prior
    cf1: 1.05e-5,       // kg/(N*s) BADA-type TSFC base prior
    cf2Kt: 640,         // kt BADA-type speed sensitivity prior
    cfCr: 0.96,         // Cruise TSFC correction factor
  },
  'PW1127G-JM': {
    id: 'PW1127G-JM',
    label: 'PW1127G-JM (A320-271N)',
    f00: 120430,        // N per engine (ICAO EEDB)
    bpr: 12.5,          // Geared Turbofan bypass ratio
    kClb: 0.88,
    nRho: 0.78,
    cf1: 1.01e-5,
    cf2Kt: 640,
    cfCr: 0.96,
  },
};

export const AIRCRAFT_A20N = {
  name: 'ToLiss A320neo (V1.3.2 / OpenAP A20N)',
  nEng: 2,
  wingArea: 122.6,      // m^2
  cd0: 0.0175,          // Clean zero-lift drag coefficient
  kInduced: 0.0392,     // Induced drag factor
  sweepDeg: 25.0,       // Wing sweep angle (deg)
  tcRatio: 0.11,        // Wing thickness-to-chord ratio
  kappaA: 0.95,         // Supercritical airfoil Korn factor
  vmoKt: 350,
  mmo: 0.82,
  ceilingFt: 39800,
};

export const DEFAULT_CONFIG = {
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
  // Calibration / advanced parameters
  esfAcc: 0.30,
  waveDrag: true,
  kClb: 0.88,
  nRho: 0.78,
  cf1: 1.05e-5,
  cf2Kt: 640,
  cfCr: 0.96,
  stepFt: 100,
};

/**
 * Dual-layer ISA atmosphere (Troposphere + Lower Stratosphere up to 20,000 m).
 */
export function atmosphere(altM, isaDevC = 0) {
  const h = Math.max(0, altM);
  let tempIsa, delta;
  if (h <= CONST.H_TROP) {
    tempIsa = CONST.T0 + CONST.BETA * h;
    delta = Math.pow(tempIsa / CONST.T0, -CONST.G / (CONST.BETA * CONST.R));
  } else {
    tempIsa = CONST.T_TROP;
    delta = CONST.DELTA_TROP * Math.exp((-CONST.G * (h - CONST.H_TROP)) / (CONST.R * CONST.T_TROP));
  }
  const temp = tempIsa + isaDevC;
  const pressure = CONST.P0 * delta;
  const rho = pressure / (CONST.R * temp);
  const sound = Math.sqrt(CONST.GAMMA * CONST.R * temp);
  return { temp, tempIsa, pressure, delta, rho, sound };
}

/**
 * Compressible CAS (m/s) -> Mach at given pressure ratio delta.
 */
export function casToMach(casMs, delta) {
  const qcOverP0 = Math.pow(1 + 0.2 * Math.pow(casMs / CONST.A0, 2), 3.5) - 1;
  return Math.sqrt(5 * (Math.pow(1 + qcOverP0 / delta, 2 / 7) - 1));
}

/**
 * Compressible Mach -> CAS (m/s) at given pressure ratio delta.
 */
export function machToCas(mach, delta) {
  const qcOverP0 = delta * (Math.pow(1 + 0.2 * mach * mach, 3.5) - 1);
  return CONST.A0 * Math.sqrt(5 * (Math.pow(1 + qcOverP0, 2 / 7) - 1));
}

/**
 * Analytic crossover altitude (m) where constant CAS equals target Mach.
 */
export function crossoverAltitudeM(casKt, targetMach) {
  const casMs = casKt * CONST.KT_TO_MS;
  const qcCas = Math.pow(1 + 0.2 * Math.pow(casMs / CONST.A0, 2), 3.5) - 1;
  const qcMach = Math.pow(1 + 0.2 * targetMach * targetMach, 3.5) - 1;
  const deltaTrans = qcCas / qcMach;
  if (deltaTrans >= 1) return 0;
  if (deltaTrans >= CONST.DELTA_TROP) {
    const tRatio = Math.pow(deltaTrans, (-CONST.BETA * CONST.R) / CONST.G);
    return (CONST.T0 * (tRatio - 1)) / CONST.BETA;
  }
  return CONST.H_TROP - ((CONST.R * CONST.T_TROP) / CONST.G) * Math.log(deltaTrans / CONST.DELTA_TROP);
}

/**
 * Speed state along constant CAS / Mach climb schedule.
 */
export function scheduleState(altM, casKt, climbMach, isaDevC = 0) {
  const atm = atmosphere(altM, isaDevC);
  const rawMach = casToMach(casKt * CONST.KT_TO_MS, atm.delta);
  const mach = Math.min(climbMach, rawMach);
  const tas = mach * atm.sound;
  const isMachPhase = rawMach >= climbMach - 1e-9;
  return { ...atm, rawMach, mach, tas, isMachPhase };
}

/**
 * Aerodynamic drag (N) using OpenAP A20N polar + Korn-Gur transonic wave drag.
 */
export function computeDrag(massKg, tasMs, atm, cosGamma = 1, waveDrag = true) {
  const q = 0.5 * atm.rho * tasMs * tasMs;
  const qS = q * AIRCRAFT_A20N.wingArea;
  const cl = (massKg * CONST.G * cosGamma) / qS;
  const mach = tasMs / atm.sound;
  let cdWave = 0;
  if (waveDrag) {
    const cosL = Math.cos((AIRCRAFT_A20N.sweepDeg * Math.PI) / 180);
    const mdd =
      AIRCRAFT_A20N.kappaA / cosL -
      AIRCRAFT_A20N.tcRatio / (cosL * cosL) -
      cl / (10 * cosL * cosL * cosL);
    const mCrit = mdd - Math.cbrt(0.1 / 80);
    if (mach > mCrit) {
      cdWave = 20 * Math.pow(mach - mCrit, 4);
    }
  }
  const cd = AIRCRAFT_A20N.cd0 + AIRCRAFT_A20N.kInduced * cl * cl + cdWave;
  return { drag: qS * cd, cl, cd, cdWave };
}

/**
 * Bartel & Young (2008) high-bypass turbofan max climb thrust (total, N).
 */
export function computeClimbThrust(atm, mach, cfg) {
  const eng = ENGINE_PRESETS[cfg.engineId] || ENGINE_PRESETS['LEAP-1A26'];
  const bpr = eng.bpr;
  const g0 = 0.0606 * bpr + 0.6337;
  const k1 = (0.377 * (1 + bpr)) / Math.sqrt((1 + 0.82 * bpr) * g0);
  const k2 = 0.23 + 0.19 * Math.sqrt(bpr);
  const phiM = 1 - k1 * mach + k2 * mach * mach;
  const rhoRatio = atm.rho / CONST.RHO0;
  return AIRCRAFT_A20N.nEng * eng.f00 * cfg.kClb * Math.pow(rhoRatio, cfg.nRho) * phiM;
}

/**
 * BADA 3.x linear-airspeed TSFC fuel flow (kg/s).
 */
export function computeFuelFlow(thrustN, tasMs, cfg, isCruise = false) {
  const tasKt = tasMs / CONST.KT_TO_MS;
  const tsfc = cfg.cf1 * (1 + tasKt / cfg.cf2Kt) * (isCruise ? cfg.cfCr : 1);
  return tsfc * Math.max(0, thrustN);
}

/**
 * Great-circle distance in NM between two lat/lon coordinates (decimal degrees).
 */
export function haversineNm(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const earthRadiusM = 6371000;
  return (2 * earthRadiusM * Math.asin(Math.min(1, Math.sqrt(a)))) / CONST.NM_TO_M;
}

/**
 * Validate inputs before simulation.
 */
export function validateConfig(cfg) {
  const errors = [];
  if (!(cfg.initialMassKg >= 44000 && cfg.initialMassKg <= 82000)) {
    errors.push('起点总质量需在 44,000–82,000 kg 范围内。');
  }
  if (!(cfg.startAltFt >= 0 && cfg.cruiseAltFt > cfg.startAltFt && cfg.cruiseAltFt <= AIRCRAFT_A20N.ceilingFt)) {
    errors.push(`巡航高度需高于起点高度且不超过 ${AIRCRAFT_A20N.ceilingFt} ft。`);
  }
  if (!(cfg.startIasKt >= 180 && cfg.startIasKt <= AIRCRAFT_A20N.vmoKt)) {
    errors.push(`初始 IAS 需在 180–${AIRCRAFT_A20N.vmoKt} kt 之间。`);
  }
  if (!(cfg.targetIasKt >= 200 && cfg.targetIasKt <= AIRCRAFT_A20N.vmoKt)) {
    errors.push(`目标爬升 IAS 需在 200–${AIRCRAFT_A20N.vmoKt} kt 之间。`);
  }
  if (!(cfg.climbMach >= 0.60 && cfg.climbMach <= AIRCRAFT_A20N.mmo)) {
    errors.push(`爬升 Mach 需在 0.60–${AIRCRAFT_A20N.mmo} 之间。`);
  }
  if (!(cfg.cruiseMach >= 0.60 && cfg.cruiseMach <= AIRCRAFT_A20N.mmo)) {
    errors.push(`巡航 Mach 需在 0.60–${AIRCRAFT_A20N.mmo} 之间。`);
  }
  if (!(cfg.routeDistanceNm > 10 && cfg.routeDistanceNm <= 3500)) {
    errors.push('沿航路距离需在 10–3,500 NM 之间。');
  }
  if (!(cfg.esfAcc > 0.05 && cfg.esfAcc < 0.95)) {
    errors.push('加速段能量分配系数 ESF 需在 0.05–0.95 之间。');
  }
  return errors;
}

/**
 * Run single-profile prediction from common start gate to common end gate.
 */
export function runPrediction(userCfg = {}) {
  const engPreset = ENGINE_PRESETS[userCfg.engineId] || ENGINE_PRESETS[DEFAULT_CONFIG.engineId];
  const cfg = {
    ...DEFAULT_CONFIG,
    kClb: engPreset.kClb,
    nRho: engPreset.nRho,
    cf1: engPreset.cf1,
    cf2Kt: engPreset.cf2Kt,
    cfCr: engPreset.cfCr,
    ...userCfg,
  };

  const errors = validateConfig(cfg);
  if (errors.length > 0) {
    throw new Error(errors.join(' '));
  }

  const startAltM = cfg.startAltFt * CONST.FT_TO_M;
  const cruiseAltM = cfg.cruiseAltFt * CONST.FT_TO_M;
  const totalDistM = cfg.routeDistanceNm * CONST.NM_TO_M;
  const stepM = cfg.stepFt * CONST.FT_TO_M;

  let hM = startAltM;
  let mass = cfg.initialMassKg;
  let time = 0;
  let distM = 0;

  const startAtm = atmosphere(hM, cfg.isaDevC);
  const startMach = Math.min(cfg.climbMach, casToMach(cfg.startIasKt * CONST.KT_TO_MS, startAtm.delta));
  let tas = startMach * startAtm.sound;

  const profile = [
    {
      altFt: cfg.startAltFt,
      distNm: 0,
      timeS: 0,
      fuelKg: 0,
      tasKt: tas / CONST.KT_TO_MS,
      mach: startMach,
      rocFpm: 0,
      ffKgS: 0,
      phase: 'start',
    },
  ];

  const milestones = {
    start: { ...profile[0], label: `共同起点 (${cfg.startWaypoint || 'START'})` },
    accelEnd: null,
    crossover: null,
    toc: null,
    levelAccelEnd: null,
    end: null,
  };

  // --- Phase 1: Acceleration climb (ESF = cfg.esfAcc) from startIasKt to targetIasKt ---
  const targetCasMs = cfg.targetIasKt * CONST.KT_TO_MS;
  if (cfg.targetIasKt > cfg.startIasKt + 0.1) {
    const dtStep = 1.0; // 1 s integration step for acceleration
    let guard = 0;
    while (hM < cruiseAltM && guard < 1800) {
      guard++;
      const atm = atmosphere(hM, cfg.isaDevC);
      const mach = tas / atm.sound;
      const curCasMs = machToCas(mach, atm.delta);
      if (curCasMs >= targetCasMs - 0.05 || mach >= cfg.climbMach - 1e-4) {
        break;
      }

      const thrust = computeClimbThrust(atm, mach, cfg);
      const { drag } = computeDrag(mass, tas, atm, 1.0, cfg.waveDrag);
      const excessThrust = thrust - drag;
      if (excessThrust <= 0) {
        throw new Error(`加速爬升阶段在 ${Math.round(hM / CONST.FT_TO_M)} ft 推力不足，无法继续加速。`);
      }

      const rocMs = (excessThrust * tas * cfg.esfAcc) / (mass * CONST.G);
      const accMs2 = (excessThrust * (1 - cfg.esfAcc)) / mass;

      // Sub-step if approaching target CAS or cruise altitude
      const dh = rocMs * dtStep;
      const dv = accMs2 * dtStep;
      let dt = dtStep;
      if (hM + dh > cruiseAltM) {
        dt = (cruiseAltM - hM) / rocMs;
      }

      const nextH = hM + rocMs * dt;
      const nextTas = tas + accMs2 * dt;
      const nextAtm = atmosphere(nextH, cfg.isaDevC);
      const nextCasMs = machToCas(nextTas / nextAtm.sound, nextAtm.delta);
      if (nextCasMs > targetCasMs && nextCasMs > curCasMs) {
        const frac = (targetCasMs - curCasMs) / (nextCasMs - curCasMs);
        dt *= Math.max(0.05, Math.min(1, frac));
      }

      const midTas = tas + 0.5 * accMs2 * dt;
      const dhActual = rocMs * dt;
      const dxActual = Math.sqrt(Math.max(0, (midTas * dt) ** 2 - dhActual ** 2));
      const ff = computeFuelFlow(thrust, midTas, cfg, false);

      hM += dhActual;
      tas += accMs2 * dt;
      distM += dxActual;
      time += dt;
      mass -= ff * dt;

      if (guard % 5 === 0 || Math.abs(hM - cruiseAltM) < 1) {
        profile.push({
          altFt: hM / CONST.FT_TO_M,
          distNm: distM / CONST.NM_TO_M,
          timeS: time,
          fuelKg: cfg.initialMassKg - mass,
          tasKt: tas / CONST.KT_TO_MS,
          mach: tas / atmosphere(hM, cfg.isaDevC).sound,
          rocFpm: (rocMs / CONST.FT_TO_M) * 60,
          ffKgS: ff,
          phase: 'accel',
        });
      }
    }
    const endAtm = atmosphere(hM, cfg.isaDevC);
    milestones.accelEnd = {
      label: `加速完成 (${cfg.targetIasKt} KIAS)`,
      altFt: hM / CONST.FT_TO_M,
      distNm: distM / CONST.NM_TO_M,
      timeS: time,
      fuelKg: cfg.initialMassKg - mass,
      tasKt: tas / CONST.KT_TO_MS,
      mach: tas / endAtm.sound,
      phase: 'accel',
    };
  }

  // --- Phase 2 & 3: Constant CAS then Constant Mach layered energy climb ---
  const crossoverM = crossoverAltitudeM(cfg.targetIasKt, cfg.climbMach);
  const climbLayerStats = [];

  while (hM < cruiseAltM - 1e-4) {
    let nextH = Math.min(cruiseAltM, (Math.floor(hM / stepM) + 1) * stepM);
    if (nextH - hM < 1e-3) {
      nextH = Math.min(cruiseAltM, hM + stepM);
    }
    const hitsCrossover = hM < crossoverM - 0.5 && nextH > crossoverM + 0.5;
    if (hitsCrossover) {
      nextH = crossoverM;
    }

    const s1 = scheduleState(hM, cfg.targetIasKt, cfg.climbMach, cfg.isaDevC);
    const s2 = scheduleState(nextH, cfg.targetIasKt, cfg.climbMach, cfg.isaDevC);
    const midH = 0.5 * (hM + nextH);
    const sm = scheduleState(midH, cfg.targetIasKt, cfg.climbMach, cfg.isaDevC);

    const dh = nextH - hM;
    const thrust = computeClimbThrust(sm, sm.mach, cfg);
    const ff = computeFuelFlow(thrust, sm.tas, cfg, false);
    const specificEnergy = CONST.G * dh + 0.5 * (s2.tas * s2.tas - s1.tas * s1.tas);

    let dt = 0;
    let cosGamma = 1.0;
    let drag = 0;
    for (let iter = 0; iter < 3; iter++) {
      const midMass = mass - 0.5 * ff * dt;
      drag = computeDrag(midMass, sm.tas, sm, cosGamma, cfg.waveDrag).drag;
      const excessPower = (thrust - drag) * sm.tas;
      if (excessPower <= 0) {
        throw new Error(
          `在 ${Math.round(midH / CONST.FT_TO_M)} ft 处剩余功率不足（推力 ${(thrust / 1000).toFixed(1)} kN ≤ 阻力 ${(drag / 1000).toFixed(1)} kN），当前爬升方案不可行。`
        );
      }
      dt = (midMass * specificEnergy) / excessPower;
      if (!(dt > dh / sm.tas)) {
        throw new Error(`在 ${Math.round(midH / CONST.FT_TO_M)} ft 处爬升解异常，请检查推力与质量参数。`);
      }
      const sinGamma = dh / (sm.tas * dt);
      cosGamma = Math.sqrt(Math.max(0.5, 1 - sinGamma * sinGamma));
    }

    const dx = Math.sqrt(Math.max(0, (sm.tas * dt) ** 2 - dh * dh));
    const rocFpm = (dh / CONST.FT_TO_M) * (60 / dt);

    hM = nextH;
    tas = s2.tas;
    distM += dx;
    time += dt;
    mass -= ff * dt;

    const point = {
      altFt: hM / CONST.FT_TO_M,
      distNm: distM / CONST.NM_TO_M,
      timeS: time,
      fuelKg: cfg.initialMassKg - mass,
      tasKt: tas / CONST.KT_TO_MS,
      mach: s2.mach,
      rocFpm,
      ffKgS: ff,
      phase: sm.isMachPhase ? 'mach' : 'cas',
    };
    profile.push(point);
    climbLayerStats.push({ altFt: midH / CONST.FT_TO_M, rocFpm, thrustKn: thrust / 1000, dragKn: drag / 1000, ffKgS: ff });

    if (hitsCrossover && !milestones.crossover) {
      milestones.crossover = {
        label: `IAS/Mach 转换 (${cfg.targetIasKt} kt → M${cfg.climbMach.toFixed(2)})`,
        ...point,
      };
    }
  }

  milestones.toc = {
    label: `爬升顶点 TOC (FL${Math.round(cfg.cruiseAltFt / 100)})`,
    altFt: cfg.cruiseAltFt,
    distNm: distM / CONST.NM_TO_M,
    timeS: time,
    fuelKg: cfg.initialMassKg - mass,
    tasKt: tas / CONST.KT_TO_MS,
    mach: tas / atmosphere(cruiseAltM, cfg.isaDevC).sound,
    phase: 'toc',
  };

  // --- Phase 4a: Level acceleration at cruise altitude if TAS < cruiseMach * sound ---
  const crAtm = atmosphere(cruiseAltM, cfg.isaDevC);
  const cruiseTas = cfg.cruiseMach * crAtm.sound;
  if (tas < cruiseTas - 0.5) {
    while (tas < cruiseTas - 0.1) {
      const nextV = Math.min(cruiseTas, tas + 1.0);
      const midV = 0.5 * (tas + nextV);
      const midMach = midV / crAtm.sound;
      const thrust = computeClimbThrust(crAtm, midMach, cfg);
      const { drag } = computeDrag(mass, midV, crAtm, 1.0, cfg.waveDrag);
      if (thrust <= drag) {
        throw new Error('到顶平飞加速阶段推力不足，无法加速至目标巡航 Mach。');
      }
      const dt = (mass * (nextV - tas)) / (thrust - drag);
      const ff = computeFuelFlow(thrust, midV, cfg, false);
      distM += midV * dt;
      time += dt;
      mass -= ff * dt;
      tas = nextV;
    }
    milestones.levelAccelEnd = {
      label: `改平加速完成 (M${cfg.cruiseMach.toFixed(2)})`,
      altFt: cfg.cruiseAltFt,
      distNm: distM / CONST.NM_TO_M,
      timeS: time,
      fuelKg: cfg.initialMassKg - mass,
      tasKt: tas / CONST.KT_TO_MS,
      mach: cfg.cruiseMach,
      phase: 'cruise',
    };
    profile.push({
      ...milestones.levelAccelEnd,
      rocFpm: 0,
      ffKgS: computeFuelFlow(computeDrag(mass, cruiseTas, crAtm, 1.0, cfg.waveDrag).drag, cruiseTas, cfg, true),
    });
  }

  // --- Phase 4b: Variable-mass cruise to common end waypoint ---
  const remainingDistM = totalDistM - distM;
  if (remainingDistM < 0) {
    throw new Error(
      `共同终点距离（${cfg.routeDistanceNm.toFixed(1)} NM）小于爬升到顶所需距离（${(distM / CONST.NM_TO_M).toFixed(1)} NM），请增大沿航路距离。`
    );
  }

  const cruiseStartFuel = cfg.initialMassKg - mass;
  const cruiseStartTime = time;
  const cruiseStepM = 2 * CONST.NM_TO_M; // 2 NM sub-steps for mass burn accuracy
  let coveredCruiseM = 0;
  let cruiseFfSum = 0;
  let cruiseSteps = 0;

  while (coveredCruiseM < remainingDistM - 1e-3) {
    const dx = Math.min(cruiseStepM, remainingDistM - coveredCruiseM);
    const dt = dx / cruiseTas;
    const { drag: d1 } = computeDrag(mass, cruiseTas, crAtm, 1.0, cfg.waveDrag);
    const ff1 = computeFuelFlow(d1, cruiseTas, cfg, true);
    const midMass = mass - 0.5 * ff1 * dt;
    const { drag: dMid } = computeDrag(midMass, cruiseTas, crAtm, 1.0, cfg.waveDrag);
    const ffMid = computeFuelFlow(dMid, cruiseTas, cfg, true);

    coveredCruiseM += dx;
    distM += dx;
    time += dt;
    mass -= ffMid * dt;
    cruiseFfSum += ffMid * dt;
    cruiseSteps++;

    if (cruiseSteps % 5 === 0 || coveredCruiseM >= remainingDistM - 1e-3) {
      profile.push({
        altFt: cfg.cruiseAltFt,
        distNm: distM / CONST.NM_TO_M,
        timeS: time,
        fuelKg: cfg.initialMassKg - mass,
        tasKt: cruiseTas / CONST.KT_TO_MS,
        mach: cfg.cruiseMach,
        rocFpm: 0,
        ffKgS: ffMid,
        phase: 'cruise',
      });
    }
  }

  const cruiseTimeS = time - cruiseStartTime;
  const cruiseFuelKg = cfg.initialMassKg - mass - cruiseStartFuel;
  const avgCruiseFfKgS = cruiseTimeS > 0 ? cruiseFfSum / cruiseTimeS : 0;

  milestones.end = {
    label: `共同终点 (${cfg.endWaypoint || 'END'})`,
    altFt: cfg.cruiseAltFt,
    distNm: cfg.routeDistanceNm,
    timeS: time,
    fuelKg: cfg.initialMassKg - mass,
    tasKt: cruiseTas / CONST.KT_TO_MS,
    mach: cfg.cruiseMach,
    phase: 'end',
  };

  return {
    modelVersion: 'StageA-v1.0-Physics',
    generatedAt: new Date().toISOString(),
    config: cfg,
    summary: {
      totalTimeS: time,
      totalFuelKg: cfg.initialMassKg - mass,
      endMassKg: mass,
      tocDistNm: milestones.toc.distNm,
      tocTimeS: milestones.toc.timeS,
      tocFuelKg: milestones.toc.fuelKg,
      crossoverAltFt: crossoverM / CONST.FT_TO_M,
      cruiseDistNm: remainingDistM / CONST.NM_TO_M,
      cruiseTimeS,
      cruiseFuelKg,
      avgCruiseFfKgS,
      avgCruiseFfKgH: avgCruiseFfKgS * 3600,
      avgClimbRocFpm:
        milestones.toc.timeS > 0 ? ((cfg.cruiseAltFt - cfg.startAltFt) / milestones.toc.timeS) * 60 : 0,
    },
    milestones,
    profile,
  };
}
