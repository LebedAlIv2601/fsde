# Архитектура изменения: BB-плагин `fsde-dev-workflow` (v1)

## 1. Цель и границы

Добавить в репозиторий FSDE опциональный плагин для BB (`bb-plugin/`, ID `fsde-dev-workflow`), который даёт:
- **Пульт управления изменениями** (`navPanel`) с канбан-доской, привязкой к проектам BB (включая multi-repo workspace) и просмотром точных файлов/диффов по каждому этапу.
- **Гибридный in-thread UI** внутри корневого треда изменения (компактная полоса этапов и строка контекста с переходом в Пульт).
- **Обратную совместимость («как раньше»):** скиллы `fsde-*` не зависят от плагина; обычные треды без `pluginMetadata` от `fsde-dev-workflow` получают нулевой визуальный шум; отключение или удаление плагина возвращает прежний полностью текстовый режим работы.

Вне скоупа v1:
- Редактирование YAML из UI (только чтение и инспектор источников).
- Автоматический перевод этапов без оркестратора (плагин фиксирует состояние по вызову оркестратора или действию пользователя в пульте).
- Удаление или изменение сторонних личных плагинов.

## 2. Расположение и структура

- Папка плагина: `bb-plugin/` в корне репозитория `fsde` (собственный `package.json`, `tsconfig.json`, сборка и тесты; корневой CLI `fsde` и `tests/cli.sh` не ломаются).
- Документация плагина: `bb-plugin/README.md` и `bb-plugin/skills/fsde-bb-plugin/SKILL.md`.
- В корневых `README.md` и `AGENTS.md` добавить упоминание `bb-plugin/` и правила его сборки/проверки.
- **Публичный репозиторий:** без личных путей, ID машин/проектов и пользовательских имён моделей в коде, тестах и документации.

## 3. Хранение и единый Source of Truth

| Данные | Source of Truth | Кто пишет / читает |
|---|---|---|
| Модели, `cross_provider_review`, `rules` | YAML-файлы (дефолты скилла → `~/.config/fsde/dev-workflow.yaml` → `<workspace>/.fsde/dev-workflow.yaml` → `<project>/.fsde/dev-workflow.yaml`) | Плагин **только читает** через `bb.sdk.files.read({ hostId, path })`. Копий в `bb.settings` или `bb.storage` нет. |
| Стартовые переопределения и живое состояние изменения | `pluginMetadata` корневого треда (namespace `fsde-dev-workflow`) | Пишут серверные инструменты и RPC плагина; валидация Zod-схемой. |
| Фактические файлы и диффы кодовых этапов | Git-коммиты этапа через RPC встроенного `bb--git` (`files`, `patches`, `viewed`, `markViewed`) | В `pluginMetadata` хранятся только `{ sha, environmentId, round?, label? }`. |
| Файлы ранних этапов (до создания worktree/коммита) | `artifactPaths[]` в `pluginMetadata.stages[stage]` | Передаёт оркестратор через `fsde_workflow_update`. |
| Файлы завершённого изменения после squash-merge | `archivedFilesSnapshot` в `pluginMetadata` | Снимается при архивации через `fsde_workflow_archive_snapshot` (списки файлов без диффов; дифф коммита архивации остаётся доступен в базовой ветке). |
| Факт использованной модели этапа | Дочерний тред BB (`experimental_useThread(childThreadId)`) | Плагин хранит только `childThreadId` и сравнивает факт с планом. |
| UI-настройки и привязки плагина | `bb.settings` | Глобальные настройки: `showThreadHeaderRow`, `showThreadContextItem`, `showNavBadge`, `orchestratorProjectId` (пусто = запуск в целевом проекте), `projectDiscoveryMode` (`"bb"` \| `"catalog"`), `catalogProjectId`, `projectWorkspaces` (карта `projectId → workspaceProjectId` для режима `"bb"`). |

### Режимы определения проектов (`projectDiscoveryMode`)

1. **`bb` (стандартный, по умолчанию):** проекты берутся из `bb.sdk.projects.list()`. Workspace при необходимости привязывается к проекту в настройках плагина (`projectWorkspaces`), а не в форме создания задачи.
2. **`catalog` (каталог проектов, например Home Repo):** в настройках выбирается BB-проект каталога (`catalogProjectId`). Плагин читает `Projects/<slug>/INDEX.md` через `bb.sdk.files.listPaths` + `bb.sdk.files.read` и парсит YAML frontmatter:
   ```yaml
   ---
   name: Project Name
   workspace:
     path: /path/to/workspace
     bbProjectId: proj_...   # опционально
   repos:
     - name: app
       path: /path/to/repo
       bbProjectId: proj_... # опционально; иначе матчится по path с проектами BB
   ---
   ```
   Проекты без frontmatter или без `workspace`/`repos` пропускаются (не-кодовые проекты). В форме создания задачи `workspace` не выбирается — подтягивается автоматически из описания проекта.

### Выбор места запуска оркестратора (`orchestratorProjectId`)

- Если `orchestratorProjectId` пуст: `startChange` создаёт тред в целевом проекте в новом `managed-worktree` от выбранной базовой ветки.
- Если `orchestratorProjectId` задан: `startChange` всегда запускает оркестратора в `orchestratorProjectId` в его `project-default` окружении (без создания worktree в проекте-оркестраторе), а целевой проект, его репозитории/workspace и базовая ветка передаются в `pluginMetadata` и начальный промпт.

### Приоритет конфигурации (чем ближе к месту реализации, тем приоритетнее)

```text
дефолты скилла
  → ~/.config/fsde/dev-workflow.yaml        (user)
  → <workspace>/.fsde/dev-workflow.yaml     (workspace, если multi-repo)
  → <project>/.fsde/dev-workflow.yaml       (project)
  → pluginMetadata.overrides                (override — только явно заданные ключи)
  → явное указание в чате                   (chat)
```

Слияние `models` точечное по ключам профилей (`implement.standard`, `implement.complex`, `checks.standard`, `checks.complex`, `review.standard`, `spike.standard`, `spike.complex`, `cross_provider_review`). Поле `rules` накапливается с приоритетом более близкого уровня. Для каждого ключа возвращается `source` для инспектора.

## 4. Схема `pluginMetadata` корневого треда

```ts
type Stage =
  | "context"
  | "intent"
  | "requirements"
  | "architecture"
  | "implementation"
  | "checks"
  | "review"
  | "acceptance"
  | "archive"
  | "spike";

type ChangeStatus = "active" | "waiting_user" | "rework" | "done";

type CommitRef = {
  sha: string;
  environmentId: string;
  round?: number;
  label?: string;
};

type RepoRef = {
  projectId: string;
  environmentId?: string;
  branch?: string;
  role: "primary" | "workspace" | "repo";
  prUrl?: string;
};

type StageRecord = {
  status: "pending" | "active" | "done" | "skipped" | "rework";
  childThreadId?: string;
  commits: CommitRef[];
  artifactPaths: string[];
  note?: string;
  updatedAt: number;
};

type WorkflowMetadataV1 = {
  version: 1;
  change?: string; // опционально; заголовок карточки берётся из thread.title (авто-заголовок BB)
  catalogProject?: string; // slug проекта из каталога в режиме projectDiscoveryMode: "catalog"
  stage: Stage;
  status: ChangeStatus;
  round: number;
  repos: RepoRef[];
  overrides?: {
    cross_provider_review?: boolean;
    models?: Record<string, string[]>;
  };
  stages: Partial<Record<Stage, StageRecord>>;
  events: Array<{
    id: string;
    at: number;
    stage: Stage;
    kind: "enter" | "complete" | "rework" | "acceptance" | "archive" | "spike";
    round?: number;
    childThreadId?: string;
    commits?: CommitRef[];
    artifactPaths?: string[];
    note?: string;
  }>;
  acceptance?: {
    outcome: "full" | "partial" | "rework";
    note?: string;
    targetStage?: Stage;
    decidedAt: number;
  };
  archivedFilesSnapshot?: Array<{
    stage: Stage;
    files: Array<{
      path: string;
      status: string;
      additions?: number;
      deletions?: number;
    }>;
  }>;
};
```

## 5. Серверные контракты (`server.ts`)

### Agent tools (`bb.agents.registerTool`)
1. `fsde_workflow_update` — оркестратор фиксирует смену/обновление этапа, статус, `childThreadId`, `commits[]` (валидируется формат SHA и `environmentId`), `artifactPaths[]`, `repos[]`, `round`, `note`. Записывает валидированное состояние в `pluginMetadata` корневого треда и публикует realtime-уведомление.
2. `fsde_workflow_get` — возвращает текущее состояние изменения из `pluginMetadata` и (при наличии `projectId`) разрешённый каскад YAML с источниками значений.
3. `fsde_workflow_archive_snapshot` — перед/при архивации собирает списки файлов всех сохранённых `commits[]` через `bb--git` RPC (`files`), записывает `archivedFilesSnapshot` в `pluginMetadata` и переводит изменение в `stage: "archive", status: "done"`.

### Условная конфигурация (`bb.agents.configure`)
- Синхронно читает `context.pluginMetadata`.
- Для корневых тредов (`context.thread.parentThreadId === null`) подключает инструменты `fsde_workflow_*` и краткую инструкцию по фиксации этапов/SHA/`artifactPaths`.
- Если в `context.pluginMetadata` валидно заданы `overrides`, добавляет их в инструкции в сериализованном виде как данные (не как произвольный текст).

### RPC для фронтенда (`bb.rpc`)
- `listChanges({ projectId? })` — собирает активные и недавние workflow-треды через `threads.list` + `experimental_listPluginMetadata`, фильтрует по `projectId` (учитывая и `thread.projectId`, и `repos[].projectId` для multi-repo).
- `resolveConfig({ projectId, workspaceProjectId?, threadId? })` — читает YAML-слои через `bb.sdk.files.read` с `hostId` проекта и возвращает эффективный конфиг + provenance каждого ключа.
- `listProjectBranches({ projectId })` — возвращает ветки проекта через `bb.sdk.projects.branches` (для формы «+ Новое», где окружения ещё нет).
- `stageFiles({ threadId, stage })` — возвращает файлы выбранного этапа:
  - для `commits[]` вызывает `bb--git` RPC `files({ environmentId, target: { type: "commit", sha } })` и `viewed(...)`;
  - добавляет `artifactPaths[]` (как ранние артефакты без коммита);
  - если коммиты недоступны после squash-merge, отдаёт данные из `archivedFilesSnapshot`.
- `stageFileDiff({ environmentId, sha, path })` — читает дифф конкретного файла коммита через `bb--git` RPC (`patches` / `diff`).
- `toggleFileViewed({ environmentId, sha, path, revision, viewed })` — вызывает `bb--git` `markViewed` / `clearViewed`.
- `listProjects()` — возвращает проекты по текущему `projectDiscoveryMode` (`"bb"` с привязанными `projectWorkspaces` или `"catalog"` из `Projects/*/INDEX.md` с сопоставлением `bbProjectId`/`path`).
- `startChange({ projectId?, catalogProject?, baseBranch?, prompt, overrides? })` — создаёт корневой тред через `bb.sdk.threads.spawn` **без `title`** (работает авто-заголовок BB). Если задан `orchestratorProjectId`, запускает тред в нём (`environment: { type: "project-default" }`); иначе в целевом `projectId` (`managed-worktree` от `baseBranch`). Workspace подтягивается автоматически из `projectWorkspaces` или frontmatter каталога.
- `submitAcceptance({ threadId, outcome, note?, targetStage? })` — обновляет `pluginMetadata.acceptance` / `status` / `stage` и отправляет сообщение оркестратору через `bb.sdk.threads.send` (неблокирующая приёмка).

## 6. UI-поверхности (`app.tsx`)

```mermaid
flowchart LR
  subgraph Nav["Пульт (navPanel)"]
    SB["experimental_sidebar\nФильтр по проектам BB\n+ «Ждут меня»"] --> KB["Канбан (6 колонок)\nПодготовка → Реализация → Проверки\n→ Ревью → Приёмка → Завершено"]
    KB --> DT["Панель деталей карточки\n• Этапы → файлы (bb--git) → дифф + Viewed\n• Модели: план → факт\n• Инспектор YAML\n• Приёмка + «Открыть тред»"]
    NEW["«+ Новое»\nПроект + ветки (projects.branches)\n+ каскад YAML + overrides"] --> KB
  end

  subgraph Thread["Гибрид в треде (0 шума на обычных чатах)"]
    HR["experimental_threadHeaderRow\nКомпактный степпер этапов + ↻N + кнопка «Пульт»"]
    CI["experimental_threadContextItem\n1 строка статуса + переход в Пульт"]
  end

  HR -. "открыть карточку" .-> DT
  CI -. "открыть карточку" .-> DT
```

1. **Пульт (`navPanel` + `experimental_sidebar` + `experimental_useBadge`):**
   - Бейдж навигации показывает число изменений со статусом `waiting_user` или `rework`.
   - Левый сайдбар: «Все проекты», «Ждут меня», список проектов BB со счётчиками.
   - Канбан (6 колонок): Подготовка (`context`/`intent`/`requirements`/`architecture`), Реализация (`implementation`/`spike`), Проверки (`checks`), Ревью (`review`), Приёмка (`acceptance`), Завершено (`archive`).
   - Детали карточки: клик на этап → файлы этапа (`Added`/`Modified`/`Deleted`, `+N`/`-M`, `artifactPaths`, `archivedFilesSnapshot`), клик на файл → дифф + чекбокс `Viewed`; вкладки «Модели: план → факт» (`experimental_useThread`), «Настройки» (инспектор слоёв YAML), форма приёмки (полная / частичная / доработка).
2. **Гибридный in-thread UI:**
   - `experimental_threadHeaderRow`: рендерится только если у треда есть валидный `pluginMetadata` от `fsde-dev-workflow` (и включено в `bb.settings`), иначе `null`. Показывает компактную полосу этапов, индикатор возврата `↻N` и кнопку перехода в Пульт.
   - `experimental_threadContextItem`: 1 компактная строка/баннер со стадией и кнопкой перехода в Пульт (`null` на обычных тредах).
3. **Форма «+ Новое»:**
   - Выбор проекта (из `bb` или `catalog`), базовая ветка (`projects.branches`, если у проекта есть `bbProjectId`), поле задачи оркестратору, просмотр каскада YAML и переопределения моделей через `experimental_ProviderModelPicker` (без `<textarea>`, без поля «Название изменения» и без поля `Workspace`).
4. **Настройки (экран в Пульте + `settingsSection`):**
   - Выбор проекта-оркестратора (`orchestratorProjectId`, опционально), выбор режима проектов (`bb` | `catalog`), выбор проекта каталога (`catalogProjectId`), привязка `workspace` к проектам в режиме `bb` (`projectWorkspaces`), UI-флаги (`showThreadHeaderRow`, `showThreadContextItem`, `showNavBadge`) + read-only справка по путям YAML.

## 7. Критерии проверки

- `bb plugin types --check` (пин на версию SDK живого хоста), `npm run typecheck`, `npm run build`, `npm test` в `bb-plugin/`.
- Unit-тесты сервера: каскад приоритета YAML (`default < user < workspace < project < override`), Zod-валидация `pluginMetadata`, инструменты `fsde_workflow_*`, агрегация `artifactPaths` + `bb--git` + `archivedFilesSnapshot`, безопасная работа `bb.agents.configure` на обычных и повреждённых метаданных.
- Тесты фронтенда: фильтрация канбана по проектам (включая multi-repo), отображение файлов выбранного этапа, возврат `null` в in-thread слотах для обычных тредов.
- В корне `fsde`: `bash tests/cli.sh` проходит.
