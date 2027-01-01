// Sfx — событийный процедурный звук без непрерывного шума (v2.0.1).
//
// Раньше в фоне крутился зацикленный источник белого шума через НЧ-фильтр
// (rumble) с громкостью от числа движущихся блоков — сплошное шипение всё
// время, пока мир не спит, плюс запись gain каждый кадр. Теперь шума-лупа нет:
// звук рождается только событиями:
//   shot()  — выстрел (тон + короткий шумовой всплеск), приоритетный голос;
//   boom()  — первое касание ядром башни, приоритетный;
//   crash() — разрушения за интервал (прирост счётчика destroyed), приоритетный;
//   thud()  — редкие стуки обломков: планировщик раз в ≥180 мс смотрит скорость
//             нескольких случайных блоков и стучит, только если кто-то быстрый.
//
// Оптимизации:
//   - update() зовётся каждый кадр, но работу делает не чаще раза в 120 мс;
//   - одновременно не больше MAX_VOICES голосов (приоритетные shot/boom/crash
//     этот лимит обходят, стуки — нет);
//   - после 2.5 с тишины AudioContext усыпляется (suspend): ноль нагрузки;
//   - единый гейт включено/выключено на всех путях (раньше выключенный звук
//     глушил только гул, выстрел и удары всё равно играли);
//   - векторы/узлы создаются только на события, буфер шума один на всех.
//
// Модуль не знает про DOM/sim: main.js инжектит «звук включён» и замер скорости
// случайного блока. Время приходит параметром nowMs — так логика тестируется
// в Node с фейковым AudioContext (tools/sfx-test.mjs).

const MAX_VOICES = 8;
const CHECK_MS = 120;       // планировщик update(): не чаще раза в 120 мс
const THUD_MS = 180;        // стуки реже раза в 180 мс
const CRASH_MS = 300;       // грохоты обвалов реже раза в 300 мс
const IDLE_SUSPEND_MS = 2500;

export class Sfx {
  constructor(isEnabled, sampleSpeed) {
    this._on = isEnabled;       // () => boolean
    this._sample = sampleSpeed; // () => скорость случайного блока, м/с (0 если спит)
    this.AC = null;
    this.noiseBuf = null;
    this.voices = 0;
    this.lastCheck = -1e9;
    this.lastThud = -1e9;
    this.lastCrash = -1e9;
    this.lastSoundAt = 0;
    this.lastDestroyed = 0;
  }

  init() {
    if (!this._on()) return;
    if (this.AC) {
      if (this.AC.state === 'suspended') {
        const p = this.AC.resume();
        if (p && p.catch) p.catch(() => {});
      }
      return;
    }
    try {
      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctor) return;
      this.AC = new Ctor();
      const len = Math.floor(this.AC.sampleRate * 1.5);
      this.noiseBuf = this.AC.createBuffer(1, len, this.AC.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch (e) {
      this.AC = null;
    }
  }

  // тумблер звука в UI: выключение глушит всё сразу (suspend), включение — init
  setEnabled(on) {
    if (on) { this.init(); return; }
    if (this.AC && this.AC.state === 'running') {
      const p = this.AC.suspend();
      if (p && p.catch) p.catch(() => {});
    }
  }

  _ready(priority) {
    return !!this.AC && this._on() && (priority || this.voices < MAX_VOICES);
  }

  _noise(dur, freq, gainValue, priority, nowMs) {
    if (!this._ready(priority) || !this.noiseBuf) return;
    try {
      const t = this.AC.currentTime;
      const src = this.AC.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = false; // принципиально: никаких зацикленных источников
      const f = this.AC.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = freq;
      const g = this.AC.createGain();
      g.gain.setValueAtTime(gainValue, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      src.connect(f);
      f.connect(g);
      g.connect(this.AC.destination);
      let done = false;
      const finish = () => { if (!done) { done = true; this.voices--; } };
      src.onended = finish;
      this.voices++;
      src.start(t);
      src.stop(t + dur);
      this.lastSoundAt = nowMs;
    } catch (e) { /* звук не критичен */ }
  }

  _tone(freq, dur, gainValue, priority, nowMs) {
    if (!this._ready(priority)) return;
    try {
      const t = this.AC.currentTime;
      const o = this.AC.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(freq, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * 0.45), t + dur);
      const g = this.AC.createGain();
      g.gain.setValueAtTime(gainValue, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g);
      g.connect(this.AC.destination);
      let done = false;
      const finish = () => { if (!done) { done = true; this.voices--; } };
      o.onended = finish;
      this.voices++;
      o.start(t);
      o.stop(t + dur);
      this.lastSoundAt = nowMs;
    } catch (e) { /* звук не критичен */ }
  }

  shot(nowMs = performance.now()) {
    this.init();
    this._tone(95, 0.3, 0.5, true, nowMs);
    this._noise(0.22, 500, 0.4, true, nowMs);
  }

  boom(nowMs = performance.now()) {
    this.init();
    this._tone(52, 0.7, 0.9, true, nowMs);
    this._noise(0.55, 320, 0.7, true, nowMs);
  }

  thud(v, nowMs = performance.now()) {
    this._noise(0.09, 600 + Math.random() * 900, Math.min(0.22, v), false, nowMs);
  }

  // intensity 0..1 — доля разрушенного за интервал
  crash(intensity, nowMs = performance.now()) {
    this._noise(0.3 + 0.25 * intensity, 200 + 120 * intensity, 0.28 + 0.32 * intensity, true, nowMs);
    if (intensity > 0.45) this._tone(55, 0.4, 0.35, true, nowMs);
  }

  // планировщик: зовётся каждый кадр, работает не чаще CHECK_MS.
  // awakeBlocks — сколько блоков в движении; destroyed — счётчик разрушений sim.
  update(nowMs, awakeBlocks, destroyed) {
    if (!this.AC) return;
    const delta = Math.max(0, destroyed - this.lastDestroyed);
    this.lastDestroyed = destroyed;
    if (nowMs - this.lastCheck < CHECK_MS) return;
    this.lastCheck = nowMs;
    if (this.AC.state !== 'running' || !this._on()) return;
    if (!this.lastSoundAt) this.lastSoundAt = nowMs;

    // событие разрушения: грохот по факту, не фон
    if (delta >= 2 && nowMs - this.lastCrash > CRASH_MS) {
      this.lastCrash = nowMs;
      this.crash(Math.min(1, delta / 30), nowMs);
      return;
    }
    // редкие стуки: максимум скорости нескольких случайных блоков
    if (awakeBlocks >= 3 && nowMs - this.lastThud > THUD_MS) {
      this.lastThud = nowMs;
      let sp = 0;
      for (let k = 0; k < 3; k++) {
        const v = this._sample();
        if (v > sp) sp = v;
      }
      if (sp > 3.5) this.thud(sp / 45, nowMs);
    }
    // тишина дольше 2.5 с — усыпляем контекст (разбудит следующий shot/init)
    if (nowMs - this.lastSoundAt > IDLE_SUSPEND_MS) {
      const p = this.AC.suspend();
      if (p && p.catch) p.catch(() => {});
    }
  }
}
