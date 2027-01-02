// TowerSim — управление симуляцией «Башни и ядра» без DOM и three.js.
// Этот же модуль гоняется в Node-тесте tools/physics-test.mjs: одна логика сна,
// пробуждения и бюджета шагов — и в браузере, и в лаборатории.
//
// Почему пересобрано заново (v2.0.0, iPhone 15 Pro Max: 5 FPS и «все блоки
// в движении» постоянно):
//   1. Старый цикл при просадке FPS ДОГОНЯЛ симуляцию (до 3 шагов на кадр) —
//      спираль смерти: шаг дороже → FPS ниже → снова 3 шага. Теперь бюджет
//      физики на кадр жёсткий, backlog отбрасывается (slow-motion вместо 5 FPS).
//   2. Сон наступал только через 12 СИМУЛЯЦИОННЫХ секунд; при 5 FPS сим-час
//      течёт в 8 раз медленнее реального и башня «в движении» минутами.
//      Теперь сон — глобальный по всему активному набору: когда ВСЕ активные
//      тела устойчиво медленные (12 шагов подряд), засыпают они все разом,
//      как остров Rapier. Индивидуальный сон тел внутри активного острова
//      ОПАСЕН (проверено: стопка тонет сквозь землю — Trial B в лаборатории),
//      поэтому по одному тела не усыпляем никогда.
//   3. Солвер ×12 дорог на устройстве. Итерации адаптивные по числу активных
//      тел: >2500 — ×6, >1000 — ×7, >300 — ×8, мало активных — ×10. Плюс
//      саморегуляция по фактической цене микрошага (v2.2.0): на башне в
//      тысячи блоков шаг на iPhone стоил 40–190 мс (5 FPS в обвале) — если
//      микрошаг стабильно дороже ~22 мс, солвер сползает ступенями до ×3,
//      но только ПОСЛЕ выстрела, когда ядро вышло из зоны башни И идёт
//      настоящий хаос обвала (медленных тел <50% активных). Оседание,
//      пробитие и ползущие кучи держим ≥×5: лёгкий солвер в ползучей куче
//      гасит микроползучесть ниже порога сна — башня засыпала за шаг до
//      лавины. Дешёвый шаг — солвер возвращается к норме.
//   4. На 150 м/с ядро пролетает 2.5 м за шаг: CCD контакт ловит, но глубина
//      проникновения выбрасывает блоки (лаборатория: блок улетал на −3000 м
//      и держал мир вечно бодрым). Быстрый полёт дробится на микрошаги
//      (≤0.35 м за микрошаг, до 8): выброс блока падает с 760 м до ~58 м —
//      правдоподобные обломки. Плюс страховка от блоков за пределами мира.
//      На огромных активных башнях число микрошагов тоже адаптивно (v2.2.0):
//      если весь шаг стабильно дороже ~60 мс, потолок микрошагов сползает
//      до 3, но НЕ пока живое ядро вблизи башни (иначе пробитие на 150 м/с
//      ломается) и сбрасывается в максимум при каждом выстреле; на дешёвом
//      шаге потолок возвращается к 8.
//   5. Куски разного размера (v2.3.0): формы «Замок» и «Дженга» строятся из
//      балок/столбов/плит (до 2000 элементов вместо 5000 кубиков при том же
//      объёме) — активных тел и контактов в разы меньше, шаг физики дешевле
//      в несколько раз. Пороги пола и соседство будилки обобщены на куски
//      любого размера и поворота (мировая полувысота, ячейки 0.5 м).

export const STEP = 1 / 60;

// материалы физики: плотность (кг/м³) и трение. Визуальные палитры — в main.js.
export const BLOCK_MATS = {
  wood:  { label: 'Дерево', density: 650,  friction: 0.55 },
  stone: { label: 'Камень', density: 2500, friction: 0.72 },
  ice:   { label: 'Лёд',    density: 900,  friction: 0.18 },
};
export const CORE_MATS = {
  iron:    { label: 'Чугун',    density: 7800 },
  wolfram: { label: 'Вольфрам', density: 19300 },
  stone:   { label: 'Камень',   density: 2500 },
  wood:    { label: 'Дерево',   density: 650 },
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* ================= раскладки башен (проверенные законы из PROMPT §4) ================= */
function finishLayout(all, n) {
  const pts = all.slice(0, n).map((p) => ({
    x: p.x, y: p.y, z: p.z,
    hx: p.hx ?? 0.5, hy: p.hy ?? 0.5, hz: p.hz ?? 0.5,
  }));
  let maxTop = 0, extent = 0;
  for (const p of pts) {
    if (p.y + p.hy > maxTop) maxTop = p.y + p.hy;
    extent = Math.max(extent, Math.hypot(p.x, p.z) + Math.max(p.hx, p.hz));
  }
  const layers = new Set(pts.map((p) => (p.y - p.hy).toFixed(2))).size;
  return { pts, layers, h: maxTop, extent: Math.max(extent, 3) };
}

function layoutRing(n) {
  // Высота жёстко ≤ 17 слоёв: лёд выше ползёт при постройке (26 слоёв = 206 падений,
  // 17 слоёв = 0). С ростом n растут ШИРИНА (c) и толщина стенок.
  // Укладка РОВНО, блок над блоком (как просил пользователь) — углы и полотна
  // строго по целой сетке: никаких свесов и скользящих стыков
  const t = n > 800 ? 2 : 1; // толщина стенок: одноблочная ледяная стенка длиннее ~10 м ползёт
  const c = Math.max(3, Math.ceil((n / 17 + 8) / (t === 2 ? 16 : 8))); // полусторон
  const rings = t === 2 ? [c, c - 1] : [c];
  const p = 8 * rings.reduce((a, b) => a + b, 0);
  const all = [];
  for (let l = 0; l < Math.ceil(n / p); l++) {
    const y = 0.5 + l;
    for (const cc of rings) {
      // углы
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]])
        all.push({ x: sx * cc, y, z: sz * cc });
      // полотна
      for (let i = 1; i < cc; i++) {
        all.push({ x: i, y, z: cc }, { x: -i, y, z: cc }, { x: i, y, z: -cc }, { x: -i, y, z: -cc });
        all.push({ x: cc, y, z: i }, { x: cc, y, z: -i }, { x: -cc, y, z: i }, { x: -cc, y, z: -i });
      }
      // середины полотен
      all.push({ x: 0, y, z: cc }, { x: 0, y, z: -cc }, { x: cc, y, z: 0 }, { x: -cc, y, z: 0 });
    }
  }
  return finishLayout(all, n);
}

function layoutSolid(n, layersCap = 17) {
  // высота ≤ layersCap слоёв (сплошная 26 слоёв льда «плывёт» — 5000/5000 в движении);
  // с ростом n растёт основание s. Вариант «Плита» — layersCap=6: широкое и низкое.
  const s = Math.round(clamp(Math.ceil(Math.sqrt(n / layersCap)), 4, 32));
  const off = (s - 1) / 2;
  const all = [];
  for (let l = 0; l < Math.min(layersCap, Math.ceil(n / (s * s))); l++) {
    const y = 0.5 + l;
    for (let i = 0; i < s; i++)
      for (let j = 0; j < s; j++)
        all.push({ x: i - off, y, z: j - off });
  }
  return finishLayout(all, n);
}

function layoutPyramid(n, stepEvery = 1) {
  // сумма s^2 от вершины к базе ≈ S^3/3 → S ≈ cubert(3n)
  // stepEvery=2 (вариант «Ступени»): размер убывает раз в два слоя — широкие террасы
  const S = Math.round(clamp(Math.cbrt(3 * n), 5, 28));
  const all = [];
  let l = 0;
  while (all.length < n) {
    const s = Math.max(4, S - Math.floor(l / stepEvery));
    const off = (s - 1) / 2;
    for (let i = 0; i < s; i++)
      for (let j = 0; j < s; j++)
        all.push({ x: i - off, y: 0.5 + l, z: j - off });
    l++;
  }
  return finishLayout(all, n);
}

function layoutWall(n) {
  let H = Math.round(clamp(Math.sqrt(n / 8), 4, 26));
  let W = Math.ceil(n / (2 * H));
  if (W > 60) { H = Math.min(26, Math.ceil(n / 120)); W = Math.ceil(n / (2 * H)); }
  const all = [];
  // РОВНО, блок над блоком, без перевязки. Раньше нечётные ряды были смещены
  // на полблока «как кирпичная кладка» — Node-тесты показали: концевые блоки
  // на льду стоят с центром тяжести ровно на краю опоры и падают при постройке
  // (стена 2000/лёд: 3 блока с 16 м; прямая укладка: 0 падений даже на 26 слоёв).
  // Прямая укладка заодно чинит будилку: соседи сверху/снизу находятся точно.
  for (let l = 0; l < H; l++) {
    const y = 0.5 + l;
    for (const x of [-0.5, 0.5])
      for (let j = 0; j < W; j++)
        all.push({ x, y, z: j - (W - 1) / 2 });
  }
  return finishLayout(all, n);
}

// Круг (v2.4.0): кольцо из кубиков по окружности (центры на целой сетке,
// колонки вертикальные — устойчивость как у квадратного кольца).
function layoutCircle(n) {
  const t = n > 800 ? 2 : 1;
  const cellsOf = (R) => {
    const set = new Set();
    const steps = Math.max(16, Math.ceil(2 * Math.PI * R * 2));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      set.add(Math.round(R * Math.cos(a)) + ',' + Math.round(R * Math.sin(a)));
    }
    return set;
  };
  const R = Math.round(clamp(Math.ceil(Math.sqrt(n / (17 * 8 * t))) + 1, 3, 40));
  const ringCells = new Set();
  for (const RR of (t === 2 ? [R, R - 1] : [R])) for (const k of cellsOf(RR)) ringCells.add(k);
  const layer = [...ringCells].map((k) => { const [x, z] = k.split(',').map(Number); return { x, z }; });
  const layers = Math.min(17, Math.ceil(n / layer.length));
  const all = [];
  for (let l = 0; l < layers; l++) for (const p of layer) all.push({ x: p.x, y: 0.5 + l, z: p.z });
  return finishLayout(all, n);
}

// Лестница (v2.4.0): стена, где высота колонок убывает от одного конца к
// другому (ступени). Колонки — ровно, блок над блоком, толщина 2 как у стены.
function layoutWallStairs(n) {
  const W = Math.round(clamp(Math.sqrt(n), 6, 64));
  const H1 = Math.round(clamp(Math.round(n / W) - 1, 4, 26));
  const all = [];
  for (let j = 0; j < W; j++) {
    const h = Math.max(1, Math.round(H1 * (1 - j / W)));
    const z = j - (W - 1) / 2;
    for (let l = 0; l < h; l++) {
      all.push({ x: -0.5, y: 0.5 + l, z }, { x: 0.5, y: 0.5 + l, z });
    }
  }
  return finishLayout(all, n);
}

// Дженга (v2.3.0): башня из балок разной длины. Каждый слой — квадрат s×s,
// выложенный балками вдоль одной оси (сегменты длиной 3/2/1 со сдвигом по
// слоям, как кирпичная кладка), следующий слой — поперёк. Балки опираются на
// перекрестья ниже по всей длине. Элементов ~n/3 при том же объёме: физика
// кратно дешевле кубической башни того же размера.
function layoutJenga(n, opts = {}) {
  // opts: {sx, sz, layersCap} — варианты «Широкая» (прямоугольное основание,
  // мало слоёв) и «Высокая» (узко, слоёв больше квадратных 17 — проверено тестом).
  const layersCap = opts.layersCap ?? 17;
  let sx = opts.sx, sz = opts.sz;
  if (!sx || !sz) {
    const s = Math.round(clamp(Math.ceil(Math.sqrt(n / layersCap)), 3, 16));
    sx = s; sz = s;
  }
  const layers = Math.min(layersCap, Math.ceil(n / (sx * sz)));
  const all = [];
  for (let l = 0; l < layers; l++) {
    const y = 0.5 + l;
    const alongX = l % 2 === 0;
    const lenSide = alongX ? sx : sz;   // длина ряда балок
    const rows = alongX ? sz : sx;      // число рядов в слое
    const off = (rows - 1) / 2;
    for (let row = 0; row < rows; row++) {
      const c = row - off;
      let pos = -lenSide / 2;
      let seg = 0;
      while (pos < lenSide / 2 - 1e-9) {
        let len = 3 - ((seg + row + l) % 3 === 2 ? 1 : 0); // 3,3,2,3,3,2… со сдвигом
        const remain = lenSide / 2 - pos;
        if (len > remain) len = remain;
        if (remain - len > 0 && remain - len < 1) len = remain; // без осколков <1 м
        const cen = pos + len / 2;
        if (alongX) all.push({ x: cen, y, z: c, hx: len / 2, hy: 0.5, hz: 0.5 });
        else all.push({ x: c, y, z: cen, hx: 0.5, hy: 0.5, hz: len / 2 });
        pos += len;
        seg++;
      }
    }
  }
  return finishLayout(all, Infinity);
}

// Замок (v2.3.0): стены из длинных балок (3×1×1, кладка со сдвигом по слоям),
// угловые столбы 1×2×1, ворота с балкой-перемычкой, зубцы-кубики сверху,
// в центре — донжон из плит 2×1×2 со ступенчатой крышей. Масштаб растёт с n,
// число элементов при этом в разы меньше кубического аналога (потолок 2000).
function layoutCastle(n, style = 1) {
  // стили замков (v2.4.0): 0 «Домик» — классика в миниатюре; 1 «Замок»/«Двубашенный»
  // база; 2 — с двумя внутренними башнями; 3 «Крепость» — угловые башни выше
  // стен + широкие ворота; 4 «Цитадель» — всё сразу и зубцы в два ряда.
  const ST = [
    { boots: 0, boost: 0, towers: false, gate: 1.5, merlonRows: 1 },
    { boots: 0, boost: 0, towers: false, gate: 1.5, merlonRows: 1 },
    { boots: 0, boost: 1, towers: true, gate: 1.5, merlonRows: 1 },
    { boots: 2, boost: 2, towers: false, gate: 2.5, merlonRows: 1 },
    { boots: 2, boost: 2, towers: true, gate: 2.5, merlonRows: 2 },
  ][style] || { boots: 0, boost: 0, towers: false, gate: 1.5, merlonRows: 1 };
  const c = Math.round(clamp(Math.sqrt(n / 8), 4, 16)); // полусторона периметра
  let H = Math.round(clamp(c, 6, 16));
  if (H % 2) H++; // чётная высота: угловые столбы ложатся ровно по 2 м
  const all = [];
  const P = (x, y, z, hx, hy, hz) => all.push({ x, y, z, hx, hy, hz });
  // ряд балок вдоль X от x0 до x1 (края), первый отрезок — заданной длины (сдвиг кладки)
  function runX(z, y, x0, x1, firstLen) {
    let pos = x0, first = true;
    while (pos < x1 - 1e-9) {
      let len = first && firstLen ? firstLen : 3;
      first = false;
      const remain = x1 - pos;
      if (len > remain) len = remain;
      if (remain - len > 0 && remain - len < 1) len = remain;
      P(pos + len / 2, y, z, len / 2, 0.5, 0.5);
      pos += len;
    }
  }
  function runZ(x, y, z0, z1, firstLen) {
    let pos = z0, first = true;
    while (pos < z1 - 1e-9) {
      let len = first && firstLen ? firstLen : 3;
      first = false;
      const remain = z1 - pos;
      if (len > remain) len = remain;
      if (remain - len > 0 && remain - len < 1) len = remain;
      P(x, y, pos + len / 2, 0.5, 0.5, len / 2);
      pos += len;
    }
  }
  const e0 = -c + 0.5, e1 = c - 0.5; // внутренняя длина стены между угловыми столбами
  for (let l = 0; l < H; l++) {
    const y = 0.5 + l;
    const first = l % 2 ? 2 : 3;
    runX(-c, y, e0, e1, first);                       // северная стена
    runZ(-c, y, e0, e1, first);                       // западная
    runZ(c, y, e0, e1, first);                        // восточная
    if (l < 3) {                                      // южная с воротами (ширина 2*gate)
      runX(c, y, e0, -ST.gate, first);
      runX(c, y, ST.gate, e1, 3);
    } else if (l === 3) {                             // перемычка над воротами
      runX(c, y, e0, -(ST.gate + 1), first);
      P(0, y, c, ST.gate + 1, 0.5, 0.5);
      runX(c, y, ST.gate + 1, e1, 3);
    } else {
      runX(c, y, e0, e1, first);
    }
  }
  // угловые столбы 1×2×1; у «Крепости»/«Цитадели» башни на boots×2 м выше стен
  const cornerTop = Math.min(H + ST.boots * 2, 18);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    for (let base = 0; base < cornerTop; base += 2) P(sx * c, base + 1, sz * c, 0.5, 1, 0.5);
    P(sx * c, cornerTop + 0.5, sz * c, 0.5, 0.5, 0.5);
  }
  // зубцы по верху стен (у «Цитадели» — в два ряда по высоте)
  for (let r = 0; r < ST.merlonRows; r++) {
    for (let t = -c + 1; t <= c - 1; t += 2) {
      P(t, H + 0.5 + r, -c, 0.5, 0.5, 0.5);
      P(t, H + 0.5 + r, c, 0.5, 0.5, 0.5);
      P(-c, H + 0.5 + r, t, 0.5, 0.5, 0.5);
      P(c, H + 0.5 + r, t, 0.5, 0.5, 0.5);
    }
  }
  // донжон в центре: плиты 2×1×2, ступенчатая крыша; общая высота ≤16 м
  const dn = clamp(Math.round(c / 3), 1, 5); // плит по стороне донжона (ширина 2*dn)
  const Hd = Math.min(H + 2 + ST.boost, 14);
  for (let l = 0; l < Hd; l++) {
    const y = 0.5 + l;
    for (let gx = -(dn - 1); gx <= dn - 1; gx += 2)
      for (let gz = -(dn - 1); gz <= dn - 1; gz += 2)
        P(gx, y, gz, 1, 0.5, 1);
  }
  P(0, Hd + 0.5, 0, 1.5, 0.5, 1.5);        // крыша: широкая плита 3×1×3
  P(0, Hd + 1.5, 0, 1, 0.5, 1);            // плита 2×1×2
  P(0, Hd + 2.5, 0, 0.5, 0.5, 0.5);        // финиал-кубик
  // внутренние башни по диагонали («Двубашенный»/«Цитадель»): колонны плит 2×1×2
  if (ST.towers && c >= 9) {
    const Ht = Math.min(H + 3, 15);
    for (const [tx, tz] of [[-(c - 3), -(c - 3)], [c - 3, c - 3]]) {
      for (let l = 0; l < Ht; l++) P(tx, 0.5 + l, tz, 1, 0.5, 1);
      P(tx, Ht + 0.5, tz, 1.5, 0.5, 1.5);
      P(tx, Ht + 1.5, tz, 0.5, 0.5, 0.5);
    }
  }
  const out = finishLayout(all, Infinity);
  if (out.pts.length > 2000) out.pts.length = 2000;
  return out;
}

export const LAYOUTS = { ring: layoutRing, solid: layoutSolid, pyramid: layoutPyramid, wall: layoutWall, jenga: layoutJenga, castle: layoutCastle };

/* Пресеты (v2.4.0): у каждого типа строения 5 готовых вариантов вместо
   ползунка количества блоков. n — объём-цель генератора (для замка/дженги
   это не число элементов: куски крупнее, элементов выходит меньше). */
export const PRESETS = {
  ring: [
    { name: 'Кружок', n: 200 },
    { name: 'Кольцо', n: 800 },
    { name: 'Круг', n: 1200, gen: 'circle' },
    { name: 'Крепость', n: 2500 },
    { name: 'Гигант', n: 5000 },
  ],
  solid: [
    { name: 'Кубик', n: 200 },
    { name: 'Блок', n: 800 },
    { name: 'Плита', n: 2000, gen: 'solidWide' },
    { name: 'Монолит', n: 3500 },
    { name: 'Гигант', n: 5000 },
  ],
  pyramid: [
    { name: 'Горка', n: 200 },
    { name: 'Пирамида', n: 800 },
    { name: 'Ступени', n: 1800, gen: 'pyramidSteps' },
    { name: 'Пирамида XL', n: 3200 },
    { name: 'Гигант', n: 5000 },
  ],
  wall: [
    { name: 'Забор', n: 200 },
    { name: 'Стена', n: 800 },
    { name: 'Лестница', n: 1500, gen: 'wallStairs' },
    { name: 'Стена XL', n: 3000 },
    { name: 'Гигант', n: 5000 },
  ],
  castle: [
    { name: 'Домик', n: 350, style: 0 },
    { name: 'Замок', n: 900, style: 1 },
    { name: 'Двубашенный', n: 1400, style: 2 },
    { name: 'Крепость', n: 2200, style: 3 },
    { name: 'Цитадель', n: 3000, style: 4 },
  ],
  jenga: [
    { name: 'Башенка', n: 300 },
    { name: 'Дженга', n: 800 },
    { name: 'Широкая', n: 1600, opts: { sx: 20, sz: 8, layersCap: 10 } },
    { name: 'Высокая', n: 2200, opts: { sx: 6, sz: 6, layersCap: 24 } },
    { name: 'Дженга XL', n: 5000 },
  ],
};

const PRESET_GENS = {
  ring: (n) => layoutRing(n),
  circle: (n) => layoutCircle(n),
  solid: (n) => layoutSolid(n),
  solidWide: (n) => layoutSolid(n, 6),
  pyramid: (n) => layoutPyramid(n),
  pyramidSteps: (n) => layoutPyramid(n, 2),
  wall: (n) => layoutWall(n),
  wallStairs: (n) => layoutWallStairs(n),
  castle: (n, p) => layoutCastle(n, p.style ?? 1),
  jenga: (n, p) => layoutJenga(n, p.opts || {}),
};

export function getPreset(shape, idx) {
  const list = PRESETS[shape] || PRESETS.ring;
  const i = Math.min(list.length - 1, Math.max(0, idx | 0));
  return list[i];
}

// сколько элементов даст пресет (генератор без физики — для подписей в UI)
export function presetPieceCount(shape, idx) {
  const p = getPreset(shape, idx);
  const layout = (PRESET_GENS[p.gen || shape] || layoutRing)(p.n, p);
  return layout.pts.length;
}

/* ================= пороги глобального сна / будилки ================= */
// Сон уровня набора (не по одному телу!): если КАЖДОЕ активное тело блока
// CALM_STREAK шагов подряд удовлетворяет условию яруса — усыпляем весь набор.
//   Ярус 1 (быстрый): скорость <0.25 м/с, |vy|<0.25, угловая <0.5 рад/с.
//     Падающее тело не проходит; в полёте по дуге окно таких скоростей длится
//     ~0.04 с (2–3 шага), а нужно 12 подряд — в воздухе не заморозится.
//   Ярус 2 (принудительный, как старый calm): те же 12 шагов, но мягче —
//     скорость <1.2 м/с и |vy|<0.4, и только после CALM2_SINCE шагов с
//     выстрела/постройки (всё успело лечь). Ловит ползущие обломки на льду.
const TIER1_V2 = 0.0625;     // 0.25 м/с
const TIER1_VY = 0.25;
const TIER1_ANG2 = 0.25;     // 0.5 рад/с
const TIER2_V2 = 1.44;       // 1.2 м/с
const TIER2_VY = 0.4;
const CALM_STREAK = 12;
const CALM2_SINCE = 720;     // 12 сим-секунд с последнего выстрела/постройки
const STEP_MOVE2 = 4e-4;     // >2 см за шаг ≈ >1.2 м/с — быстрый отсев без запроса скорости
// Вжатие в пол: центр покоящегося на плоскости куска — на высоте его hy
// (у кубика 0.5 м). Центр <0.8·hy = кусок вдавлен глубже допустимого:
// ярусам сна в этот момент не срабатывать, а спящего с центром <0.68·hy —
// будить, чтобы солвер его вытолкнул (случается при зажатии ядром у земли).
// Относительные пороги: у плит hy=0.25, у столбов hy=1 — абсолютные 0.40/0.34
// для кубиков (0.8/0.68 от 0.5) здесь не работают.
const SUNK_TIER_R = 0.8;
const SUNK_WAKE_R = 0.68;

// Мировая полувысота куска с учётом поворота: упавший столб 1×2×1 лежит
// поперёк (центр на 0.5 при hy=1) — пороги вжатия обязаны смотреть на
// повёрнутую высоту, иначе такой кусок вечно блокирует сон ярусов.
function worldHalfY(qx, qy, qz, qw, hx, hy, hz) {
  return Math.abs(2 * (qx * qy + qw * qz)) * hx
    + Math.abs(1 - 2 * (qx * qx + qz * qz)) * hy
    + Math.abs(2 * (qy * qz - qw * qx)) * hz;
}
// микрошаги быстрого ядра: не дальше MICRO_TRAVEL метров за один подшаг
const MICRO_TRAVEL = 0.35;
const MICRO_MAX = 8;

const WAKE_DISP2 = 0.12;     // сдвиг от дома >0.35 м — потеря опоры
const WAKE_PROGRESS2 = 0.12; // новые события — только если сдвинулся ещё дальше
const DESTROY2 = 2.25;       // сдвиг >1.5 м — блок разрушен (счётчик)

const _V = { x: 0, y: 0, z: 0 };
const _A = { x: 0, y: 0, z: 0 };

export class TowerSim {
  constructor(engine) {
    this.engine = engine;
    this.blocks = [];                 // [{ h }] — ручка тела Rapier по индексу блока
    this.handleIdx = new Map();       // rapier handle -> индекс блока
    this.coreByHandle = new Map();    // rapier handle -> объект ядра
    this.cores = [];                  // { h, r, v0, boom, slow, x,y,z,qx,qy,qz,qw, mesh }
    this.neighbors = [];              // исходные соседи по решётке (будилка)
    this.count = 0;
    this.awakeBlocks = 0;
    this.destroyed = 0;
    this.coresMoving = false;
    this.extent = 8;
    this.height = 10;
    this.layers = 0;
    // текущие трансформации (обновляются, пока тело активно; у спящего — последние)
    this.pos = new Float32Array(0);
    this.quat = new Float32Array(0);
    this.home = new Float32Array(0);
    this.half = new Float32Array(0);
    this.counted = new Uint8Array(0);
    this.wakeMark = new Float32Array(0);  // disp², при котором последний раз будили соседей
    this.dirtyStamp = new Uint32Array(0);
    this.dirtyList = [];                  // блоки, изменившиеся в этом кадре (для рендера)
    this._epoch = 1;
    this.stepMsEma = 0;
    this.solverIters = 8;
    this._solverCool = 0;
    this._acc = 0;
    this._wakeQueue = [];
    this._sleepQueue = [];
    this._tier1Queue = [];
    this._tier2Queue = [];
    this._calm1 = 0;           // подряд шагов, где весь активный набор — ярус 1
    this._calm2 = 0;           // подряд шагов, где весь активный набор — ярус 2
    this._stepsSinceFire = 0;  // шаги с постройки/последнего ядра (для яруса 2)
    this._stepsSinceBuild = 0;
    this._warm = 0;            // прогрев EMA цены шага (первые шаги — JIT/контакты)
    this._lastActive = 0;      // активных тел на прошлом шаге (адаптивный солвер)
    this._microMsEma = 0;      // EMA цены одного микрошага (шаг / число микрошагов)
    this._slowFrac = 0;        // доля активных тел — кандидатов яруса-1 (хаос или ползучесть)
    this._microCap = MICRO_MAX; // адаптивный потолок микрошагов (саморегуляция цены)
    this._fired = false;       // был выстрел после постройки (солверу можно дешевле)
  }

  isIdle() {
    return this.awakeBlocks === 0 && !this.coresMoving;
  }

  // новый кадр рендера: сброс списка «грязных» блоков
  beginFrame() {
    this._epoch++;
    this.dirtyList.length = 0;
  }

  build(shape, n, bmatId) {
    const layout = (LAYOUTS[shape] || layoutRing)(n);
    return this._build(layout, bmatId);
  }

  // пресет из PRESETS (тип строения + индекс варианта 0..4)
  buildPreset(shape, idx, bmatId) {
    const p = getPreset(shape, idx);
    const layout = (PRESET_GENS[p.gen || shape] || layoutRing)(p.n, p);
    const info = this._build(layout, bmatId);
    info.presetName = p.name;
    info.presetN = p.n;
    return info;
  }

  _build(layout, bmatId) {
    const e = this.engine;
    e.destroyWorld();
    e.createWorld();
    const bm = BLOCK_MATS[bmatId] || BLOCK_MATS.stone;
    const count = layout.pts.length;

    this.solverIters = count > 2500 ? 6 : 8;
    e.setSolver(this.solverIters);
    e.addGround(0, -1, 0, 800, 1, 800);

    this.blocks = [];
    this.handleIdx = new Map();
    this.coreByHandle = new Map();
    this.cores = [];
    this.pos = new Float32Array(count * 3);
    this.quat = new Float32Array(count * 4);
    this.home = new Float32Array(count * 3);
    this.half = new Float32Array(count * 3); // полуоси кусков (для рендера и порогов пола)
    this.wakeMark = new Float32Array(count);
    this.counted = new Uint8Array(count);
    this.dirtyStamp = new Uint32Array(count);

    // Соседство для будилки — по занятым ячейкам 0.5 м: кусок регистрируется во
    // всех своих ячейках, соседи — куски в соседних по грани ячейках. Для
    // кубиков даёт ровно старое решёточное соседство; для балок/плит работает
    // без изменений логики пробуждения (потерял опору — буди тех, кто сверху).
    const cells = new Map();
    layout.pts.forEach((p, i) => {
      const x0 = Math.round((p.x - p.hx) * 2), x1 = Math.round((p.x + p.hx) * 2) - 1;
      const y0 = Math.round((p.y - p.hy) * 2), y1 = Math.round((p.y + p.hy) * 2) - 1;
      const z0 = Math.round((p.z - p.hz) * 2), z1 = Math.round((p.z + p.hz) * 2) - 1;
      for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) for (let cz = z0; cz <= z1; cz++) {
        const k = cx + ',' + cy + ',' + cz;
        let arr = cells.get(k);
        if (!arr) { arr = []; cells.set(k, arr); }
        arr.push(i);
      }
    });
    const nbSets = layout.pts.map(() => new Set());
    for (const [k, arr] of cells) {
      const [cx, cy, cz] = k.split(',').map(Number);
      for (const [dx, dy, dz] of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
        const other = cells.get((cx + dx) + ',' + (cy + dy) + ',' + (cz + dz));
        if (!other) continue;
        for (const a of arr) for (const b of other) {
          if (a !== b) { nbSets[a].add(b); nbSets[b].add(a); }
        }
      }
    }
    this.neighbors = nbSets.map((s) => [...s]);

    layout.pts.forEach((pt, i) => {
      const h = e.addBoxSized(pt.x, pt.y, pt.z, pt.hx, pt.hy, pt.hz, bm.density, bm.friction);
      this.blocks.push({ h });
      this.handleIdx.set(h.handle, i);
      const o = i * 3;
      this.pos[o] = pt.x; this.pos[o + 1] = pt.y; this.pos[o + 2] = pt.z;
      this.home[o] = pt.x; this.home[o + 1] = pt.y; this.home[o + 2] = pt.z;
      this.half[o] = pt.hx; this.half[o + 1] = pt.hy; this.half[o + 2] = pt.hz;
      this.quat[i * 4 + 3] = 1;
    });

    this.count = count;
    this.extent = layout.extent;
    this.height = layout.h;
    this.layers = layout.layers;
    this.destroyed = 0;
    this.awakeBlocks = count; // свежая башня формально в движении, пока не уснёт
    this.coresMoving = false;
    this._acc = 0;
    this.stepMsEma = 0;
    this._solverCool = 0;
    this._calm1 = 0;
    this._calm2 = 0;
    this._stepsSinceFire = 0;
    this._stepsSinceBuild = 0;
    this._warm = 0;
    this._lastActive = 0;
    this._microMsEma = 0;
    this._slowFrac = 0;
    this._microCap = MICRO_MAX;
    this._fired = false;
    this.beginFrame();
    return layout;
  }

  // выстрел сделан: точки отсчёта будилки — текущие позиции (обломки уже не дома)
  onFire() {
    this._fired = true; // после выстрела солверу/микрошагам разрешена экономия
    this._microCap = MICRO_MAX; // свежий выстрел — полные микрошаги: уползший
    // при оседании потолок ломал пробитие на 150 м/с (ядро отскакивало от грани)
    const { pos, home, wakeMark } = this;
    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      const dx = pos[o] - home[o], dy = pos[o + 1] - home[o + 1], dz = pos[o + 2] - home[o + 2];
      wakeMark[i] = dx * dx + dy * dy + dz * dz;
    }
  }

  // спавн ядра; возвращает { core, removed } — removed (старейшее, за лимитом) снимает вызывающий (меш)
  fireCore(r, density, speed, sx, sy, sz, dx, dy, dz) {
    const e = this.engine;
    const vol = (4 / 3) * Math.PI * r * r * r;
    const h = e.addSphere(sx, sy, sz, r, density * vol);
    e.launch(h, dx * speed, dy * speed, dz * speed);
    const core = {
      h, r, v0: speed, boom: false, slow: 0,
      x: sx, y: sy, z: sz, qx: 0, qy: 0, qz: 0, qw: 1, mesh: null,
    };
    let removed = null;
    if (this.cores.length >= 14) {
      removed = this.cores.shift();
      e.remove(removed.h);
      this.coreByHandle.delete(removed.h.handle);
    }
    this.cores.push(core);
    this.coreByHandle.set(h.handle, core);
    this.coresMoving = true;
    this._stepsSinceFire = 0; // ярус-2 сон отсчитывается от выстрела
    return { core, removed };
  }

  // один фиксированный шаг 1/60 + вся книжняя логика (сон, будилка, счётчик, ядра)
  stepOnce() {
    const e = this.engine;
    // микрошаги быстрого ядра: на 150 м/с шаг 1/60 — это 2.5 м пролёта, глубина
    // проникновения за такой шаг выбрасывает блоки. Делим шаг так, чтобы ядро
    // проходило ≤MICRO_TRAVEL м за подшаг (книжняя логика ниже — раз за полный шаг).
    let micros = 1;
    for (const c of this.cores) {
      if (e.isSleeping(c.h)) continue;
      const v = e.getVelInto(c.h, _V);
      const n = Math.ceil(Math.hypot(v.x, v.y, v.z) * STEP / MICRO_TRAVEL);
      if (n > micros) micros = n;
    }
    const cap = Math.min(MICRO_MAX, this._microCap);
    if (micros > cap) micros = cap;
    const t0 = performance.now();
    if (micros === 1) e.stepOnce();
    else {
      const mdt = STEP / micros;
      for (let k = 0; k < micros; k++) e.stepDt(mdt);
    }
    const took = performance.now() - t0;
    this._stepsSinceFire++;
    this._stepsSinceBuild++;
    // EMA цены шага: первые шаги — прогрев JIT/контактов, их в среднее не тащим
    if (this._warm < 5) { this.stepMsEma = took; this._microMsEma = took / micros; this._warm++; }
    else {
      this.stepMsEma += (took - this.stepMsEma) * 0.12;
      this._microMsEma += (took / micros - this._microMsEma) * 0.12;
    }
    // Саморегуляция цены шага (проверяется раз в 30 шагов, сдвиги — по одной
    // ступени, чтобы не дёргать физику резко):
    //  - норма солвера по числу активных тел: >2500 — ×5, >1000 — ×6, >300 — ×8, мало — ×10;
    //  - микрошаг дороже ~22 мс (iPhone в обвале 3800 блоков: 40–190 мс/шаг) —
    //    солвер минус ступень, но не ниже ×3 после выстрела и не ниже ×5 при
    //    оседании постройки (там качество определяет чистый сон башни);
    //  - весь шаг дороже ~60 мс — потолок микрошагов минус ступень (пол ×3):
    //    8 микрошагов по огромной башне — главный источник пиков ~190 мс;
    //  - шаг подешевел — всё возвращается к норме ступенями вверх.
    if (--this._solverCool <= 0) {
      this._solverCool = 60; // как в v2.1.0: чаще трогать солвер нельзя —
      // микросостояние осевшей башни влияет на пробитие плотных граней
      // живое ядро вблизи башни (или быстрое на подлёте): пока оно там,
      // экономию не включаем ни по солверу, ни по микрошагам — лаборатория:
      // уползший потолок микрошагов ломал пробитие на 150 м/с (ядро
      // отскакивало от плотной грани, разрушений 31 вместо ~1700).
      let coreNear = false;
      if (this._fired) {
        for (const c of this.cores) {
          if (e.isSleeping(c.h)) continue;
          const nearTower = Math.abs(c.x) < this.extent + 4 && Math.abs(c.z) < this.extent + 4 && c.y < this.height + 3;
          const v = e.getVelInto(c.h, _V);
          const hot2 = (0.35 * c.v0) * (0.35 * c.v0);
          if (nearTower || v.x * v.x + v.y * v.y + v.z * v.z > hot2) { coreNear = true; break; }
        }
      }
      if (this._stepsSinceBuild > 30 && this._lastActive > 0) {
        const want = this._lastActive > 2500 ? 6 : this._lastActive > 1000 ? 7 : this._lastActive > 300 ? 8 : 10;
        // пол солвера: ядро вблизи башни — не ниже ×5 (пробитие как в v2.1.0).
        // Экономия ×3 — когда ядро вышло из зоны/остановилось: на ползущей
        // куче обломков это уже не опасно, а кадр там дороже всего остального.
        // Экономия ×3 — только в настоящем хаосе обвала: если медленных тел
        // (кандидаты яруса-1) меньше половины активных. В ползущей куче
        // солвер ×3/×4 гасит микроползучесть ниже порога яруса-1 — башня
        // засыпала за шаг до лавины (лаборатория: лёд 3800/150 м/с,
        // разрушений 13 вместо 1747). Там держим ≥×5.
        const floor = this._fired && !coreNear && this._slowFrac < 0.5 ? 3 : 5;
        let it = this.solverIters;
        if (this._microMsEma > 22) it = Math.max(floor, it - 1);
        else if (this._microMsEma < 9 && it < want) it++;
        if (it > want) it = Math.max(floor, want);
        if (it !== this.solverIters) {
          this.solverIters = it;
          e.setSolver(it);
        }
      }
      if (this.stepMsEma > 60 && this._microCap > 3 && !coreNear) this._microCap--;
      else if (this.stepMsEma < 22 && this._microCap < MICRO_MAX) this._microCap++;
    }

    const pos = this.pos, quat = this.quat, home = this.home;
    const wakeQueue = this._wakeQueue, sleepQueue = this._sleepQueue;
    const tier1Queue = this._tier1Queue, tier2Queue = this._tier2Queue;
    wakeQueue.length = 0;
    sleepQueue.length = 0;
    tier1Queue.length = 0;
    tier2Queue.length = 0;
    let active = 0;
    let tier1All = true, tier2All = true;

    e.forActive((handle, p, q, body) => {
      const bi = this.handleIdx.get(handle);
      if (bi !== undefined) {
        active++;
        const o = bi * 3;
        const mdx = p.x - pos[o], mdy = p.y - pos[o + 1], mdz = p.z - pos[o + 2];
        const move2 = mdx * mdx + mdy * mdy + mdz * mdz;
        pos[o] = p.x; pos[o + 1] = p.y; pos[o + 2] = p.z;
        const qo = bi * 4;
        quat[qo] = q.x; quat[qo + 1] = q.y; quat[qo + 2] = q.z; quat[qo + 3] = q.w;
        if (move2 > 1e-10 && this.dirtyStamp[bi] !== this._epoch) {
          this.dirtyStamp[bi] = this._epoch;
          this.dirtyList.push(bi);
        }
        const hx = p.x - home[o], hy = p.y - home[o + 1], hz = p.z - home[o + 2];
        const disp2 = hx * hx + hy * hy + hz * hz;
        if (!this.counted[bi] && disp2 > DESTROY2) {
          this.counted[bi] = 1;
          this.destroyed++;
        }
        // потеря опоры: заметно сдвинулся — будим исходных соседей СВЕРХУ и на уровне.
        // Снизу не будим (опору не теряет — иначе лавина). Повторно — только если
        // сдвинулся ещё на WAKE_PROGRESS2 дальше с прошлого пробуждения.
        if (disp2 > WAKE_DISP2 && disp2 > this.wakeMark[bi] + WAKE_PROGRESS2) {
          this.wakeMark[bi] = disp2;
          const nb = this.neighbors[bi];
          const hyHome = home[o + 1];
          for (let k = 0; k < nb.length; k++) {
            const j = nb[k];
            if (home[j * 3 + 1] >= hyHome) wakeQueue.push(j);
          }
        }
        if (p.y < worldHalfY(q.x, q.y, q.z, q.w, this.half[o], this.half[o + 1], this.half[o + 2]) * SUNK_TIER_R) { tier1All = false; tier2All = false; }
        // ГЛОБАЛЬНЫЙ сон: лишь флаги и кандидаты. Усыпление — после обхода и
        // только всему активному набору разом (см. шапку файла: по одному нельзя).
        if (move2 > STEP_MOVE2) {
          tier1All = false;
          tier2All = false;
        } else {
          const v = e.getVelInto(body, _V);
          const sp2 = v.x * v.x + v.y * v.y + v.z * v.z;
          const avAbs = Math.abs(v.y);
          if (sp2 < TIER2_V2 && avAbs < TIER2_VY) tier2Queue.push(body);
          else tier2All = false;
          if (sp2 < TIER1_V2 && avAbs < TIER1_VY) {
            const av = e.getAngVelInto(body, _A);
            if (av.x * av.x + av.y * av.y + av.z * av.z < TIER1_ANG2) tier1Queue.push(body);
            else tier1All = false;
          } else tier1All = false;
        }
        return;
      }

      const core = this.coreByHandle.get(handle);
      if (core) {
        // страховка от «зажатия» ядром в пол падающими блоками (см. v1.7.1):
        // глубоко утонувшее ядро поднимаем на поверхность, скорость не трогаем
        if (p.y < core.r * 0.55) {
          e.teleport(core.h, p.x, core.r + 0.05, p.z);
          const t = e.copyTransform(core.h);
          core.x = t.p.x; core.y = t.p.y; core.z = t.p.z;
          core.qx = t.q.x; core.qy = t.q.y; core.qz = t.q.z; core.qw = t.q.w;
        } else {
          core.x = p.x; core.y = p.y; core.z = p.z;
          core.qx = q.x; core.qy = q.y; core.qz = q.z; core.qw = q.w;
        }
        const v = e.getVelInto(core.h, _V);
        const sp = Math.hypot(v.x, v.y, v.z);
        if (!core.boom && sp < core.v0 * 0.65) {
          const near = Math.hypot(core.x, core.z) < this.extent + 4 && core.y < this.height + 3;
          if (near) core.boom = true;
        }
        // Остановившееся ядро засыпает: иначе катится/ползёт вечно и держит
        // мир активным. Раньше — только у земли; ядро, застрявшее на башне
        // (замок v2.3.0: на стене/донжоне), не засыпало никогда. На вершине
        // дуги полёта окно скорости <1.2 м/с — ~15 шагов, нужно 72 подряд.
        if (sp < 1.2) {
          if (++core.slow >= 72) { sleepQueue.push(core.h); core.slow = 0; }
        } else core.slow = 0;
      }
    });

    // пробуждения — после обхода: тела во время обхода не трогаем
    for (let k = 0; k < wakeQueue.length; k++) {
      const b = this.blocks[wakeQueue[k]];
      if (b) e.wakeBody(b.h);
    }
    // глобальный сон наборами по ярусам (ядра из sleepQueue — отдельно, как прежде)
    this._slowFrac = active > 0 ? tier1Queue.length / active : 0;
    this._calm1 = active > 0 && tier1All ? this._calm1 + 1 : 0;
    this._calm2 = active > 0 && tier2All ? this._calm2 + 1 : 0;
    let sleptBlocks = 0;
    // При облегчённом солвере (<×5) ярус-1 требует длинный streak: за 60 шагов
    // настройка солвера гарантированно вернётся к ≥×5 (пол по _slowFrac), и
    // ползучая метастабильная башня снова поползёт вместо заморозки сном.
    // Настоящий покой за 60 шагов тоже уснёт — задержка ≤1 сим-секунды.
    const calm1Need = this.solverIters >= 5 ? CALM_STREAK : 60;
    if (this._calm1 >= calm1Need) {
      sleptBlocks = tier1Queue.length;
      for (let k = 0; k < tier1Queue.length; k++) sleepQueue.push(tier1Queue[k]);
      this._calm1 = 0; this._calm2 = 0;
    } else if (this._calm2 >= CALM_STREAK && this._stepsSinceFire >= CALM2_SINCE) {
      sleptBlocks = tier2Queue.length;
      for (let k = 0; k < tier2Queue.length; k++) sleepQueue.push(tier2Queue[k]);
      this._calm1 = 0; this._calm2 = 0;
    }
    for (let k = 0; k < sleepQueue.length; k++) e.sleepBody(sleepQueue[k]);

    this.awakeBlocks = Math.max(0, active - sleptBlocks);
    this._lastActive = active;
    // страховки по сохранённым позициям: вжатый в пол спящий блок — будим
    // (солвер вытолкнет); блок под плитой земли или за миром (выброс солвером
    // на большой скорости ядра) — переносим на поверхность у края карты, иначе
    // падает вечно и держит мир активным. awakeBlocks честно пересчитается
    // на следующем шаге; здесь лишь не даём миру уснуть мимо этих блоков.
    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      const y = pos[o + 1];
      const b = this.blocks[i];
      if (!b) continue;
      const qo2 = i * 4;
      const wy = worldHalfY(quat[qo2], quat[qo2 + 1], quat[qo2 + 2], quat[qo2 + 3], this.half[o], this.half[o + 1], this.half[o + 2]);
      if (y < -2.5 || Math.abs(pos[o]) > 850 || Math.abs(pos[o + 2]) > 850) {
        e.teleport(b.h, clamp(pos[o], -700, 700), wy + 0.05, clamp(pos[o + 2], -700, 700));
        if (this.awakeBlocks === 0) this.awakeBlocks = 1;
      } else if (y < wy * SUNK_WAKE_R && e.isSleeping(b.h)) {
        e.wakeBody(b.h);
        if (this.awakeBlocks === 0) this.awakeBlocks = 1;
      }
    }
    this.coresMoving = false;
    for (const c of this.cores) {
      if (!e.isSleeping(c.h)) { this.coresMoving = true; break; }
    }
  }

  // бюджетное продвижение симуляции на один рендер-кадр.
  // budgetMs — сколько миллисекунд физики можно потратить в этом кадре.
  // Backlog сверх одного шага отбрасывается: устройство со слабым шагом
  // получает slow-motion, а не спираль смерти (5 FPS навсегда).
  advance(dt, budgetMs = 11) {
    this.beginFrame();
    if (Number.isFinite(dt) && dt > 0) this._acc += Math.min(dt, 0.1);
    let steps = 0;
    const t0 = performance.now();
    const maxSteps = this.stepMsEma > 28 ? 1 : this.stepMsEma > 13 ? 2 : 3;
    while (this._acc >= STEP && steps < maxSteps) {
      this.stepOnce();
      this._acc -= STEP;
      steps++;
      if (performance.now() - t0 > budgetMs) break;
    }
    if (this._acc > STEP) this._acc = STEP; // дроп отставания: дальше только в темпе кадра
    return steps;
  }

  // случайный активный блок для звука стуков: скорость или 0, если спит/нет блоков
  randomActiveSpeed() {
    if (!this.count) return 0;
    const b = this.blocks[(Math.random() * this.count) | 0];
    if (!b || this.engine.isSleeping(b.h)) return 0;
    const v = this.engine.getVelInto(b.h, _V);
    return Math.hypot(v.x, v.y, v.z);
  }
}
