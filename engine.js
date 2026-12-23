'use strict';
/* Menjalankan logika game dari index.html di server, supaya server dan HP memakai aturan yang sama. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadEngine(file = path.join(__dirname, 'index.html')) {
  const html = fs.readFileSync(file, 'utf8');
  const cut = (from, to) => {
    const a = html.indexOf(from), b = html.indexOf(to, a);
    if (a < 0 || b < 0) throw new Error('index.html tidak cocok dengan server (bagian "' + from + '" tidak ada). Unggah versi yang sama.');
    return html.slice(a, b);
  };
  const code = [
    "'use strict';",
    'const rnd=n=>Math.floor(Math.random()*n);let G=null;const S={pre:[],skn:{}},V={ok:0},skinFor=()=>"",$=()=>null;',
    'const pop=()=>{},fx=()=>{},dr=()=>{},qa=()=>{};let OUT=null;const er=w=>{OUT=w};',
    cut('const IC={', 'let S={}'),
    cut('const crMax=', 'function sm('),
    cut('function gain(p,b){', 'function rpk('),
    cut('const dist=', 'function go('),
    cut('function pick(u,al,en)', 'const pw='),
    cut('/*ENGINE-SHARED-START*/', '/*ENGINE-SHARED-END*/'),
    `function crRun(kind,list,boss,round,rng){G={mode:'on',kind,round,k:0,rng,ps:[],u:[]};OUT=null;const sim=crUnits(kind,list,boss);
      while(OUT===null&&G.k<1801)bt();
      return{win:OUT,ticks:G.k,mcLast:sim.map(p=>p.mc.last==null?null:p.mc.last),mcEn:sim.map(p=>p.mc.en||0),bossHp:G.bossUnit&&kind==='coop'?Math.max(0,G.bossUnit.hp):null}}`,
    'globalThis.E={R,MC,EQ,SY,DMG,AN,np,shf,ai,gain,crRun,RD:{rdNew,rdStep,rdBot,RDC,RDD,RDV,dlNew,DL,dlGrade,dlRoom},setRound:(r,k)=>{G={mode:"on",kind:k,round:r}}};'
  ].join('\n');
  const ctx = vm.createContext({});
  vm.runInContext(code, ctx, { filename: 'engine-from-index.html' });
  return ctx.E;
}
module.exports = { loadEngine };
