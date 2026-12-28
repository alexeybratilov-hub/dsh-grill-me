# Установка dsh-grill-me — автоматический grill-me с гейтом старта

Пакет: `dsh-grill-me` · версия `1.4.1` · совместимость с DSH `^0.4.0-rc.1`. Для DSH 0.4 требуется Node.js 24.22.3+ (или 26.13.1+).

## Требования

- DSH `^0.4.0-rc.1`.
- Плагин не требует внешних сервисов; для PTC-пресета доступен `run_code`.

## 1. Установка из GitHub Release (рекомендуется)

1. Скачайте на странице релизов
   [`dsh-grill-me-1.4.1.tgz`](https://github.com/alexeybratilov-hub/dsh-grill-me/releases/latest) и файл
   `SHA256SUMS` из того же релиза.
2. Проверьте целостность архива. В PowerShell:

   ```powershell
   $file = '.\dsh-grill-me-1.4.1.tgz'
   (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
   Select-String -Path .\SHA256SUMS -Pattern ([regex]::Escape('dsh-grill-me-1.4.1.tgz'))
   ```

   Строка в `SHA256SUMS` должна содержать тот же SHA-256 (сравнение без учёта регистра).
   В Linux/macOS: `sha256sum -c SHA256SUMS`.
3. Установите пакет в профиль DSH (обычно `desktop`):

   ```powershell
   dsh plugin --profile desktop add .\dsh-grill-me-1.4.1.tgz
   ```

   Для другого профиля замените `desktop` на его имя. Если команда `dsh` недоступна в PATH, используйте Plugin Manager в DSH (Plugins → добавить плагин → локальный путь) или `plugin_manager` `action: install_bundle` с абсолютным путём к распакованной папке/архиву.
4. Перезапустите DSH (для клиентских плагинов также обновите страницу). В Plugins или через `plugin_manager list_plugins` убедитесь, что строка плагина активна (`active`).
5. Проверьте работу:
   - В новом чате после запроса вызовите `grill_me`; карточка с вопросами должна появиться, а остальные инструменты — быть закрыты до ответа.

## 2. Установка из исходников

```powershell
git clone https://github.com/alexeybratilov-hub/dsh-grill-me.git
cd dsh-grill-me
dsh plugin --profile desktop add .
```

Для разработки/сборки: node --check index.js; node --test --test-isolation=none tests/plugin.test.mjs (25 тестов).

## 3. Что нужно знать после установки

- После нового прямого запроса первый инструмент агента — `grill_me` (или `frontierEmpty: true` для уже полностью заданного запроса).
- `/grill-me off|on|status` — необязательное управление для сессии; `/grill-me <текст>` передаёт текст дальше.
- Состояние гейта живёт только в памяти процесса; файлов плагин не пишет.

## 4. Обновление и удаление

- **Обновление из релиза:** скачайте новый `.tgz` и `SHA256SUMS`, проверьте хеш. Если DSH не предлагает обновить пакет сам, удалите старую версию и установите новую:

  ```powershell
  dsh plugin --profile desktop remove dsh-grill-me
  dsh plugin --profile desktop add .\dsh-grill-me-1.4.1.tgz
  ```

  Пользовательские данные плагина при этом обычно сохраняются (см. раздел «Безопасность и данные»).
- **Обновление из git:** `git pull` в каталоге плагина, затем `dsh plugin --profile desktop add .` или перезагрузка профиля.
- **Удаление:** `dsh plugin --profile desktop remove dsh-grill-me`; при необходимости удалите данные плагина вручную (см. ниже).

## 5. Безопасность и данные

- Плагин не делает сетевых и файловых операций; в PTC-режиме `run_code` остаётся транспортом, вложенные инструменты подчиняются гейту.

## 6. Проверка и разработка

- В новом чате после запроса вызовите `grill_me`; карточка с вопросами должна появиться, а остальные инструменты — быть закрыты до ответа.
- node --check index.js; node --test --test-isolation=none tests/plugin.test.mjs (25 тестов).

## Лицензия

MIT. См. файл [LICENSE](LICENSE) в репозитории.
