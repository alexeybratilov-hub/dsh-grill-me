# dsh-grill-me — автоматический «grill me» для DSH с гейтом старта

> Подробная установка, обновление и удаление: [INSTALL.md](INSTALL.md). Требуется DSH `^0.4.0-rc.1`.

## Capability Pool mode (2.0.0)

In the separate `capability-pool` agent preset (bundle `dsh-capability-pool-preset`) the plugin switches to a lightweight, pool-based workflow. Other presets keep the classic automatic grill-me behaviour described below.

- **Router first:** after every new direct user message `route_request` must be the first tool call. It classifies the request as `answer` (trivial question/search — reply directly with read-only base tools, no skills loaded) or `interview` (development, plan, research needing competences).
- **Light layer:** `list_capabilities` builds/refreshes a compact snapshot from live DSH registries — skills (name + one-line description), installed enabled plugin bundles (id + description + tools known from `TOOL_HINTS`) and tools. The snapshot is saved to `~/.dsh/plugin-data/dsh-grill-me/capability-catalog.json` and `capability-map.md`; learned routing links belong in the Mnemon document "Capability map".
- **One interview:** the same `grill_me` tool runs the rounds. The final round uses `{ final: true, plan, pool: { skills, plugins, tools? }, questions }`; the pool is validated against the snapshot and unlocks only after the user explicitly confirms that card.
- **Hard allowlist:** in the routing phase only `route_request` (and the `run_code` transport) is callable. During the interview — `route_request`, `grill_me`, `ask_user_question`, `list_capabilities` and read-only base tools (`read`, `read_image`, `grep`, `glob`, `web_search`, `web_fetch`, `todo_write`). After confirmation — plus the confirmed pool's tools; skills load only from the pool. `/grill-me off` lifts the restrictions for the session.
- **On-demand expansion:** in the active phase `load_skill` loads a skill's full body (adding it to the pool when new) and `load_plugin` unlocks the tools of an installed enabled plugin (adding it to the pool when new); both accept `reason`, appended to the session plan. Plugins are never installed or enabled automatically — that stays a separate explicit user request.
- **Full bodies only in session context:** long-term memory keeps the light layer and routing links, not loaded skill texts.
- **Known limitation:** the hard allowlist is enforced by a call guard, so tool schemas of host plugins may still be present in the request; the skill catalog and the large classic interview prompt are not injected in this preset.

Tests: `node --test tests/plugin.test.mjs tests/capability-pool.test.mjs` (25 legacy + 7 capability-pool tests).

Плагин включает интервью **после каждого прямого пользовательского запроса** (специальный вызов не нужен) и гарантирует, что агент не начнёт работу, пока не отработает шаг опроса. С версии **1.4.0** детерминированный per-turn гейт старта (`ctx.tools.guard`) требует вызвать `grill_me` **первым же инструментом**: новый прямой запрос закрывает гейт, и любой другой инструмент, включая чтение и поиск, получает отказ, пока не вызван `grill_me` (карточка с вопросами или `frontierEmpty: true`) либо не вернул успешный результат `ask_user_question`. Карточка теперь асинхронная: `grill_me` сразу возвращает `pending`, а ответы пользователя приходят отдельным follow-up сообщением, поэтому долгий ответ больше не обрывается 120-секундным таймаутом `run_code`. С версии **1.4.1** ожидание карточки не блокирует транспорт `run_code` (вложенные инструменты закрыты), а служебный follow-up — ретроспектива, отчёт DSH-Safety или смена политики — отменяет устаревшую карточку и снимает гейт. С версии **1.2.0** вопросы задаются интерактивной карточкой `grill_me`: рекомендуемый ответ первый и предвыбран, альтернативы рядом, пользователь может выбрать вариант или написать свой ответ.

> **Источник.** Оригинальные `grill-me` / `grilling` — открытые навыки **Matt Pocock** из [`mattpocock/skills`](https://github.com/mattpocock/skills) под лицензией MIT. Использован `main` на коммите `688f28b1fffc493a91d0d92f4a41ec1a8a853194` (23.12.2026): `skills/productivity/grill-me/SKILL.md` и `skills/productivity/grilling/SKILL.md`. Точные копии и лицензия лежат в `references/upstream/`.

## Что взято из оригинала

- Ядро `grilling` без изменений: интервью до общего понимания; модель предмета — **дерево решений** (design tree); вопросы задаются **раундами весь frontier** (решения, чьи предпосылки уже решены); формат `❓ **QN** - **<title>**: ...` + `➡️ ...`; факты ищет агент, решения принимает пользователь; сессия завершена, когда frontier пуст, и до подтверждения понимания действовать нельзя.
- `grill-me` в апстриме — user-invoked only (`disable-model-invocation: true`). В DSH-плагине протокол **активен автоматически**; рантайм-навык `grill-me` сохранён как user-only обёртка, а `/grill-me` стала необязательным управлением (mute/restore/status/forward).
- Лицензия MIT и указание авторства (`THIRD_PARTY_NOTICES.md`).

## Что добавлено для DSH

0. **Автозапуск после любого запроса.** Полный протокол (`ACTIVE_INTERVIEW_PROMPT`) отдаётся динамической секцией `workflow:grill-me:active` для каждой сессии, пока она не заглушена `/grill-me off`.
0a. **Карточки `grill_me` (1.2.0).** Один вызов = весь текущий раунд: у каждого вопроса есть `title`, `question`, `recommendation` и короткие `options`; рекомендация помечена `(Recommended)` и предвыбрана. Если `grill_me` недоступен — `ask_user_question` с рекомендацией первым вариантом, затем текстовый формат `❓/➡️`.
0b. **Детерминированный гейт старта (1.4.0).** После каждого нового прямого пользовательского сообщения в обычной верхнеуровневой сессии любой вызов инструмента, кроме `grill_me`, `ask_user_question` и внешнего транспорта `run_code` (вложенные вызовы внутри PTC проходят тот же guard), получает отказ с текстом, который велит немедленно вызвать `grill_me`. Чтение и поиск (`read`, `glob`, `grep`, `web_search`, `web_fetch`, `skill`, Mnemon и т. п.) тоже закрыты до первого шага опроса и открываются сразу после `grill_me({ frontierEmpty: true, ... })` или ответа/закрытия карточки. В режиме ожидания карточки внешний `run_code` и сам `grill_me` остаются вызываемыми, а вложенные вызовы получают `GRILL_CARD_PENDING_DENIAL`.
1. **`grill-me` самодостаточен**: полный текст `grilling` встроен внутрь, без вложенной загрузки навыка.
2. **Право остановить интервью.** Фразы «хватит вопросов», «достаточно», «просто делай», «делай», «не спрашивай», «без вопросов», «just do it», «wrap up» в сообщении автоматически обходят гейт: агент немедленно прекращает спрашивать, резюмирует решения и действует по рекомендованным умолчаниям.
3. **Режим «frontier пуст».** Если запрос уже полностью задан или тривиален, агент вызывает `grill_me({ frontierEmpty: true, understanding: "<одно предложение>" })` — карточка не показывается, гейт открывается, агент коротко подтверждает понимание и работает без выдуманных вопросов.
4. **Карточка не блокирует инструмент.** `grill_me` показывает карточку в фоне и сразу возвращает `pending`; пока она ждёт, агент завершает ход коротким сообщением, а другие инструменты ему закрыты. Ответ (или закрытие карточки) приходит асинхронно: при ответе плагин отправляет в ту же сессию follow-up `source.kind = grill-me-answer` с выбранными/своими ответами и открывает гейт. Новый прямой запрос отменяет старую карточку. Невалидные аргументы гейт не открывают.
5. **Факты в DSH.** Если запрос уже понятен, `grill_me({ frontierEmpty: true, ... })` открывает гейт сразу, после чего агенту доступны чтение, поиск и делегирование субагенту для изучения фактов. Субагенты и side-сессии гейтом не затрагиваются.
6. **«Не знаю» — валидный ответ**: открытый вопрос фиксируется, предлагается рекомендованное умолчание или прототип.
7. **Финальное резюме** с целью, решёнными вопросами, ограничениями, предположениями и открытыми вопросами.

## Как это работает

- **Секция `workflow:grill-me`** (order 710) — постоянная подсказка о режиме и формате.
- **Секция `workflow:grill-me:active`** (order 711) — полный протокол + ядро `grilling`; пусто после `/grill-me off`.
- **Гейт `GrillGate`** слушает `session/event` (`user/message` с `source.kind === 'user'` закрывает гейт; если в этот момент ждала карточка, служебный follow-up с другим `source.kind` отменяет её и снимает гейт; time-context, ptc-mode, мнемон-снимки гейт не трогают). Сессия с `delegationDepth > 0` или `origin === 'subagent'` игнорируется. Состояние — в памяти на объект сессии (WeakMap), на диск ничего не пишется.
- **Разблокировка**: `grill_me` с карточкой — когда пользователь ответил или закрыл её (асинхронный `finally` фонового `ask`), `grill_me({frontierEmpty:true})` — сразу; а также `tools/result` для успешного `ask_user_question`. `/grill-me off` отключает подсказку и гейт для этой сессии; `/grill-me on` возвращает. `session/disposed` и новый прямой запрос отменяют ожидающую карточку её собственным `AbortController`, не связанным с коротким `exec.signal`.
- **Отказ гейта** (`GRILL_GATE_DENIAL` / `GRILL_CARD_PENDING_DENIAL`) — обычный текстовый отказ инструмента: агент видит его и должен первой же командой вызвать `grill_me` либо завершить ход, пока карточка ждёт ответа. Гейт не задаёт вопросы сам и не блокирует текст.

## Проверка

```powershell
cd C:/path/to/dsh-workspace/dsh-grill-me
node --check index.js
node --test --test-isolation=none tests/plugin.test.mjs
```

Ожидается: `tests 25`, `pass 25`, `fail 0`. Покрыты: принудительный первый вызов `grill_me`, блокировка чтения/побочных инструментов до опроса, `pending`-карточка и follow-up с ответами, отмена карточки новым запросом, обход стоп-фразами, субагенты/side-сессии, `frontierEmpty`/`ask_user_question`/`/grill-me off`, невалидные аргументы, рекомендации и альтернативы, пропуск/отмена, политики рантайм-навыков, дословное ядро апстрима.

## Установка и включение

Плагин — локальный host-only бандл без внешних зависимостей. В профиле `~/.dsh/profiles/desktop/package.json` он подключён в `dependencies` (`link:C:/.../dsh-grill-me`) и в `dsh.profile.bundles`. После изменения кода перезагрузить плагин через Plugin Manager (`set_bundle enabled:true`) или перезапустить DSH. `dsh-plan-first` остаётся выключенным и не требуется.

## Ограничения

- Гейт — про вызовы инструментов DSH. Он не мешает модели ответить текстом без инструментов и не может заставить пользователя отвечать: карточку можно закрыть или пропустить — тогда ход просто откроется.
- В PTC-пресетах `run_code` разрешён как транспорт; вложенные вызовы `tools.*` проходят через guard и получают отказ, но произвольный JavaScript внутри `run_code` может обратиться к `node:fs`/`child_process` напрямую в обход. Промпт запрещает такой обход; для жёсткой безопасности от недоверенного кода отключайте PTC.
- Вкус/внешний вид и другие невербальные вопросы разговором не решаются — нужен прототип.
- `grill-me` не пишет файлов и не делает изменений; состояние гейта живёт только в памяти.
