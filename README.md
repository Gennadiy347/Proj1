# Башня и ядро — PWA-симулятор разрушения

Физическая игра: выберите количество блоков (100–1000), размер и скорость чугунного ядра — и выстрелите в центр башни. Ядро летит из точки обзора камеры в центр башенки, реалистичная физика разносит её на кубики.

**Три физических движка на выбор:**

| Движок | Язык | Особенности |
|---|---|---|
| Rapier | Rust → WebAssembly | быстрая, стабильные стеки |
| Jolt | C++ → WebAssembly | промышленный движок (Horizon games) |
| Cannon.js | чистый JavaScript | классика веб-физики, самый медленный |

Графика: Three.js (WebGL), InstancedMesh для 1000 блоков, тени, tone mapping ACES.

## Установка на iPhone (Home Screen)

1. Откройте сайт в **Safari**: https://gennadiy347.github.io/Proj1/
2. Кнопка «Поделиться» → **«На экран “Домой”»**
3. Иконка появится на домашнем экране — приложение запускается на весь экран и работает офлайн (PWA + Service Worker).

## Запуск локально

```bash
python3 tools/serve.py 8000   # http://localhost:8000
```

## Структура

- `app/` — само PWA (статика, деплоится на GitHub Pages через Actions)
- `app/js/engines/` — адаптеры трёх физических движков
- `app/lib/` — three.js, cannon-es, rapier (wasm inlined), jolt (wasm inlined)
- `tools/serve.py` — dev-сервер с правильными MIME
- `.github/workflows/deploy.yml` — деплой на Pages
