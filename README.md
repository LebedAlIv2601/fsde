# FSDE — Flexible Software Development Engine

Набор agent skills для разработки с coding-агентами: от уточнения цели до реализации с проверками, ревью и приёмки. Глубину проработки выбирают под задачу: ясную правку можно сразу реализовать, неясную — сначала уточнить интентом, требованиями или архитектурой.

## Установка

Установка или обновление скиллов без клонирования репозитория

```bash
curl -fsSL https://raw.githubusercontent.com/LebedAlIv2601/fsde/main/fsde | bash -s -- install bb codex
```

Удаление скиллов

```bash
curl -fsSL https://raw.githubusercontent.com/LebedAlIv2601/fsde/main/fsde | bash -s -- uninstall bb codex
```

Можно указать одну цель или обе.

- `bb` устанавливает скиллы в `~/.bb/skills`.
- `codex` устанавливает скиллы в `~/.agents/skills`.

Установка целиком заменяет записи `fsde-*` в каталоге цели, для которых в архиве есть скилл, и удаляет остальные. Удаление скиллов убирает все записи `fsde-*`. Обе команды пропускают симлинки с предупреждением.

Установка создаёт `~/.config/fsde/dev-workflow.yaml` из шаблона, если его ещё нет. Обновление сохраняет настройки, удаление скиллов сохраняет конфиг и выводит его путь.

## Пульт для BB

В `bb-plugin/` находится опциональный плагин `fsde-dev-workflow`. Пульт показывает изменения по проектам, файлы и диффы этапов и передаёт решение по приёмке оркестратору. Полоса этапов появляется в связанных тредах. Скиллы из `skills/` можно использовать самостоятельно.

Для сборки перейдите в `bb-plugin/` и выполните `npm ci`, `bb plugin types --check`, `npm run typecheck` и `npm run build`. [Установка и работа с Пультом](bb-plugin/README.md).

## Скиллы

| Скилл | Назначение |
|---|---|
| [fsde-dev-workflow](skills/fsde-dev-workflow/SKILL.md) | Старт проекта и цикл изменения до архивации, в том числе в нескольких репозиториях с общим workspace. |
| [fsde-create-intent](skills/fsde-create-intent/SKILL.md) | Цель продукта в `README.md` или цель изменения в `changes/<изменение>/intent.md`. |
| [fsde-define-business-requirements](skills/fsde-define-business-requirements/SKILL.md) | Предметные правила и сценарии Given/When/Then в `changes/<изменение>/business-requirements.md`. |
| [fsde-design-architecture](skills/fsde-design-architecture/SKILL.md) | Карта продукта или проекта в `docs/architecture.md`, карточки слоёв и ролей, ADR и проектирование изменения в `changes/<изменение>/architecture.md`. |
| [fsde-write-checks](skills/fsde-write-checks/SKILL.md) | Написание и изменение тестов и других проверок. |
| [fsde-review-implementation](skills/fsde-review-implementation/SKILL.md) | Независимое ревью реализации и проверок. |
| [fsde-archive-change](skills/fsde-archive-change/SKILL.md) | Перенос принятых решений в постоянные документы проекта и сохранение проверок. |
| [fsde-run-spike](skills/fsde-run-spike/SKILL.md) | Эксперимент для проверки гипотезы или сравнения вариантов. |
| [fsde-project-bootstrap](skills/fsde-project-bootstrap/SKILL.md) | Запускаемый каркас проекта с проверками или отдельный workspace-репозиторий продукта. |
| [fsde-bb-plugin](bb-plugin/skills/fsde-bb-plugin/SKILL.md) | Инструменты карточки изменения в BB. Поставляется с Пультом. |

## Примеры запросов

> Используй fsde-create-intent. Хотим, чтобы продавец мог замечать дни, когда заказов становится больше, а выручка падает. Помоги сформулировать интент.

> Используй fsde-define-business-requirements. Составь бизнес-требования для заявок на возврат и уточни, в каких случаях покупатель ещё может подать заявку.

> Используй fsde-design-architecture. Спроектируй импорт заказов из вебхуков. Поставщик повторяет доставку, если ответ потерялся. Как избежать дублей?

## Настройки

`fsde-dev-workflow` читает настройки моделей и дополнительные правила из `~/.config/fsde/dev-workflow.yaml` (глобально) и `<repo>/.fsde/dev-workflow.yaml` (для проекта). Формат и приоритет — в [шаблоне](skills/fsde-dev-workflow/assets/dev-workflow.yaml) и [скилле](skills/fsde-dev-workflow/SKILL.md).
