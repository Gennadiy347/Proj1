// Node-тест звукового модуля app/js/sfx.js на фейковом AudioContext.
// Проверяет: нет зацикленных источников шума, выключенный звук молчит везде,
// лимит голосов, троттлинг update(), грохот по событию разрушения, suspend в простое.
// Запуск: node tools/sfx-test.mjs
import { Sfx } from '../app/js/sfx.js';

class FakeParam {
  constructor() { this.value = 0; }
  setValueAtTime(v) { this.value = v; }
  exponentialRampToValueAtTime() {}
}
class FakeGain { constructor() { this.gain = new FakeParam(); } connect() {} }
class FakeFilter { constructor() { this.type = ''; this.frequency = { value: 0 }; } connect() {} }
class FakeSource {
  constructor(ac) { this._ac = ac; this.buffer = null; this.loop = false; this.onended = null; this.startedAt = null; this.stoppedAt = null; this.filterFreq = null; }
  connect(node) { if (node && node.frequency) this.filterFreq = node.frequency.value; }
  start(t) { this.startedAt = t; this._ac.sources.push(this); }
  stop(t) { this.stoppedAt = t; }
  fireEnded() { if (this.onended) this.onended(); }
}
class FakeOsc {
  constructor(ac) { this._ac = ac; this.type = ''; this.frequency = new FakeParam(); this.onended = null; this.startedAt = null; this.stoppedAt = null; }
  connect() {}
  start(t) { this.startedAt = t; this._ac.oscs.push(this); }
  stop(t) { this.stoppedAt = t; }
  fireEnded() { if (this.onended) this.onended(); }
}
class FakeAC {
  constructor() {
    this.state = 'running';
    this.sampleRate = 44100;
    this.currentTime = 0;
    this.destination = {};
    this.sources = [];
    this.oscs = [];
    this.suspendCalls = 0;
    FakeAC.instances.push(this);
    FakeAC.last = this;
  }
  createBuffer() { return { getChannelData: () => new Float32Array(16) }; }
  createBufferSource() { return new FakeSource(this); }
  createBiquadFilter() { return new FakeFilter(); }
  createGain() { return new FakeGain(); }
  createOscillator() { return new FakeOsc(this); }
  suspend() { this.suspendCalls++; this.state = 'suspended'; return Promise.resolve(); }
  resume() { this.state = 'running'; return Promise.resolve(); }
  endAllVoices() { for (const s of this.sources) s.fireEnded(); for (const o of this.oscs) o.fireEnded(); }
}
FakeAC.instances = [];
FakeAC.last = null;
globalThis.AudioContext = FakeAC;

let fail = 0;
function check(ok, label, extra = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${extra ? ' :: ' + extra : ''}`);
  if (!ok) fail++;
}
const dur = (src) => (src.stoppedAt ?? 0) - (src.startedAt ?? 0);

// T1: shot = тон+шум; init сам по себе источников не создаёт; лупов нет
{
  const sfx = new Sfx(() => true, () => 0);
  sfx.init();
  const ac = FakeAC.last;
  check(ac.sources.length === 0 && ac.oscs.length === 0, 'T1 init не создаёт источников (нет базового шума)');
  sfx.shot(1000);
  check(ac.sources.length === 1 && ac.oscs.length === 1, 'T1 shot: 1 шум + 1 тон', `src=${ac.sources.length} osc=${ac.oscs.length}`);
  check(sfx.voices === 2, 'T1 voices учтены', `voices=${sfx.voices}`);
}

// T2: выключенный звук молчит на всех путях и не создаёт AudioContext
{
  let on = false;
  const sfx = new Sfx(() => on, () => 0);
  const before = FakeAC.instances.length;
  sfx.shot(1000);
  check(FakeAC.instances.length === before, 'T2 звук выкл: AudioContext не создаётся на выстреле');
  on = true;
  sfx.shot(1100);
  const ac = FakeAC.last;
  const srcCount = ac.sources.length;
  on = false;
  sfx.setEnabled(false);
  check(ac.state === 'suspended', 'T2 выключение тумблера усыпляет контекст');
  sfx.boom(1200);
  check(ac.sources.length === srcCount, 'T2 звук выкл: boom молчит', `src=${ac.sources.length} vs ${srcCount}`);
  on = true;
  sfx.setEnabled(true);
  check(ac.state === 'running', 'T2 включение обратно: контекст проснулся');
}

// T3: лимит голосов на стуках
{
  const sfx = new Sfx(() => true, () => 0);
  sfx.init();
  const ac = FakeAC.last;
  for (let k = 0; k < 20; k++) sfx.thud(1, 1000 + k);
  check(ac.sources.length === 8, 'T3 стуки упираются в лимит голосов (8)', `src=${ac.sources.length} voices=${sfx.voices}`);
  ac.endAllVoices();
  check(sfx.voices === 0, 'T3 голоса освобождаются по onended', `voices=${sfx.voices}`);
  sfx.thud(1, 2000);
  check(ac.sources.length === 9, 'T3 после освобождения стук снова проходит');
}

// T4: update() троттлится, стуки не чаще окна, сэмплы не на каждый кадр
{
  let sampleCalls = 0;
  const sfx = new Sfx(() => true, () => { sampleCalls++; return 12; });
  sfx.shot(10000);
  const ac = FakeAC.last;
  const srcAfterShot = ac.sources.length;
  sfx.update(10000, 10, 0);
  for (let t = 10010; t <= 11000; t += 10) sfx.update(t, 10, 0);
  const thuds = ac.sources.length - srcAfterShot;
  check(sampleCalls > 0 && sampleCalls <= 18, 'T4 семплирование скорости за 1 с кадров — единицы раз', `sampleCalls=${sampleCalls} за 100 update()`);
  check(thuds >= 3 && thuds <= 6, 'T4 стуков за секунду — по троттлингу, не сплошной поток', `thuds=${thuds}`);
  check(ac.state === 'running', 'T4 в активной фазе контекст не спит');
}

// T5: грохот по приросту разрушений, а не фоном
{
  const sfx = new Sfx(() => true, () => 0);
  sfx.shot(20000);
  const ac = FakeAC.last;
  sfx.update(20000, 10, 0);
  const before = ac.sources.length;
  sfx.update(20200, 10, 0);
  check(ac.sources.length === before, 'T5 разрушений нет — грохота нет');
  sfx.update(20500, 10, 45);
  const crashSrc = ac.sources.slice(before);
  check(crashSrc.some((x) => dur(x) >= 0.5), 'T5 +45 разрушений: длинный грохот', crashSrc.map((x) => dur(x).toFixed(2)).join(','));
  const mid = ac.sources.length;
  sfx.update(20900, 10, 90);
  check(ac.sources.length > mid, 'T5 вторая волна разрушений — второй грохот');
}

// T6: простой усыпляет контекст, shot будит
{
  const sfx = new Sfx(() => true, () => 0);
  sfx.shot(30000);
  const ac = FakeAC.last;
  sfx.update(30000, 0, 0);
  sfx.update(32800, 0, 0);
  check(ac.state === 'suspended' && ac.suspendCalls >= 1, 'T6 тишина >2.5 с — suspend', `state=${ac.state} calls=${ac.suspendCalls}`);
  const before = ac.sources.length;
  sfx.shot(33000);
  check(ac.state === 'running' && ac.sources.length > before, 'T6 shot после сна: контекст проснулся, звук есть');
}

// T7: ни одного зацикленного источника ни в одном тесте
{
  let loops = 0, total = 0;
  for (const ac of FakeAC.instances) for (const s of ac.sources) { total++; if (s.loop !== false) loops++; }
  check(loops === 0, 'T7 зацикленных источников шума нет нигде', `total=${total} loops=${loops}`);
}

console.log(fail ? `\nИТОГО: провалов ${fail}` : '\nИТОГО: все тесты звука чисто');
process.exit(fail ? 1 : 0);
