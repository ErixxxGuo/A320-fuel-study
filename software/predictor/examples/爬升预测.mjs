// ISA troposphere. SI internally; scenarios below are illustrative, not engine data.
const g = 9.80665, foot = 0.3048, kt = 1852/3600;
function state(ft, target) {
  const temp = 288.15 - 0.0065 * ft * foot;
  const delta = (temp/288.15) ** (g/(287.05*0.0065));
  const cas = 250 + (target-250)*Math.min(1,(ft-10000)/2000);
  const qc = (1+(cas*kt/340.294)**2/5)**3.5-1;
  const mach = Math.min(0.78, Math.sqrt(5*((1+qc/delta)**(2/7)-1)));
  return {v:mach*Math.sqrt(1.4*287.05*temp),rho:101325*delta/(287.05*temp)};
}
function predict(target, thrustScale, step=100, fuelSlope=0) {
  let mass=65000,time=0,distance=0;
  for(let h=10000;h<35000;h+=step){
    const start=state(h,target), end=state(h+step,target), mid=state(h+step/2,target);
    const qS=0.5*mid.rho*mid.v**2*124;
    const drag=0.017*qS+0.038*(mass*g)**2/qS;
    const thrust=140000*(mid.rho/1.225)**0.8*thrustScale;
    const dh=step*foot;
    const dt=mass*(g*dh+(end.v**2-start.v**2)/2)/((thrust-drag)*mid.v);
    if (!(dt>dh/mid.v)) throw Error('Infeasible climb');
    distance+=Math.sqrt((mid.v*dt)**2-dh**2);
    mass-=0.000016*thrust*dt*(1+fuelSlope*(mid.v/state(h+step/2,300).v-1));
    time+=dt;
  }
  const remaining=200*1852-distance;
  if (remaining<0) throw Error('Endpoint before top of climb');
  const cruise=remaining/state(35000,target).v;
  return {climbTime:time,climbFuel:65000-mass,time:time+cruise,fuel:65000-mass+0.60*cruise};
}
for (const scale of [0.95,1,1.05]) {
  const base=predict(300,scale);
  console.table([280,300,310,315,320].map(ias=>{
    const p=predict(ias,scale);
    return {thrustScale:scale,ias,climbSecondsSaved:+(base.climbTime-p.climbTime).toFixed(1),climbExtraKg:+(p.climbFuel-base.climbFuel).toFixed(1),secondsSaved:+(base.time-p.time).toFixed(1),extraKg:+(p.fuel-base.fuel).toFixed(1)};
  }));
}

for (const slope of [0,0.5,1]) {
  const base=predict(300,1), fast=predict(315,1,100,slope);
  console.log(`315 KIAS: fuel elasticity ${slope}, extra ${(fast.fuel-base.fuel).toFixed(1)} kg, saved ${(base.time-fast.time).toFixed(1)} s`);
}
