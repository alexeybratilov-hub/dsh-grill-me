# Third-party notices

## Matt Pocock — `skills` (MIT)

- Repository: https://github.com/mattpocock/skills
- Commit used: `688f28b1fffc493a91d0d92f4a41ec1a8a853194` (main, 2026-12-23)
- License: MIT, Copyright (c) 2026 Matt Pocock (see `LICENSE` and `references/upstream/LICENSE`)
- Files consulted:
  - `skills/productivity/grilling/SKILL.md` (blob `bfbc297f16d840487f8682b91d40cd8004b1f8ce`)
  - `skills/productivity/grill-me/SKILL.md` (blob `3947ff9c4ad980d14fc07fccbf659d47c114e81d`)
  - `docs/productivity/grilling.md`, `docs/productivity/grill-me.md`, `skills/productivity/grill-me/agents/openai.yaml` — использованы для понимания поведения и FAQ.

### Что изменено в производных навыках

- Ядро `grilling` (design tree, frontier, rounds, формат вопросов, facts vs decisions, условие завершения) перенесено без изменений.
- Добавлен раздел «DSH notes and additions»: право пользователя остановить интервью, режим одного вопроса по запросу, fallback при отсутствии субагентов, ungrillable→прототип, «не знаю», финальное резюме и подтверждение.
- Обёртка `grill-me` вместо одной строки-делегирования содержит полный протокол `grilling`, чтобы `/grill-me` работал в DSH без вложенной загрузки навыков.
- `disable-model-invocation: true` отображён в invocation policy DSH (`modelInvocable: false, userInvocable: true`).

Точные исходные тексты сохранены в `references/upstream/`.
