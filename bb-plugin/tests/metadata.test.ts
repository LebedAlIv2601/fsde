import { describe, expect, test } from "vitest";
import { initial, metadata } from "../workflow";
import { createWorld, workflow } from "./fake-world";

const valid = () => ({
  ...initial("change-a", [{ projectId: "p1", role: "primary" as const }], 1),
  stages: {
    context: { status: "done", commits: [], artifactPaths: ["changes/a/intent.md"], updatedAt: 1 },
    implementation: {
      status: "active",
      childThreadId: "child-1",
      commits: [{ sha: "0123abcd", environmentId: "env-1", round: 1, label: "impl" }],
      artifactPaths: [],
      updatedAt: 2,
    },
  },
});

describe("Схема pluginMetadata", () => {
  test("Принимает полное состояние изменения по архитектуре v1", () => {
    // Given
    const state = {
      ...valid(),
      overrides: { cross_provider_review: true, models: { "implement.standard": ["m1"] } },
      acceptance: { outcome: "partial", targetStage: "implementation", note: "n", decidedAt: 3 },
      archivedFilesSnapshot: [
        { stage: "implementation", files: [{ path: "a.ts", status: "added", additions: 1 }] },
      ],
      repos: [
        { projectId: "p1", role: "primary", branch: "main", prUrl: "https://example.com/pr/1" },
        { projectId: "ws", role: "workspace", environmentId: "env-ws" },
      ],
    };

    // When
    const result = metadata.safeParse(state);

    // Then
    expect(result.success).toBe(true);
  });

  test("Принимает изменение без change и репозиторий каталога только с path", () => {
    // Given
    const { change: _omit, ...state } = {
      ...valid(),
      catalogProject: "shop",
      repos: [{ role: "primary" as const, path: "/local/app", hostId: "h1", name: "app" }],
    };

    // Then
    expect(metadata.safeParse(state).success).toBe(true);
  });

  test.each([
    ["чужой namespace-объект", { foo: "bar" }],
    ["пустой объект", {}],
    ["неизвестная версия", { ...valid(), version: 2 }],
    ["неизвестный этап", { ...valid(), stage: "deploy" }],
    ["неизвестный статус", { ...valid(), status: "paused" }],
    ["отрицательный раунд", { ...valid(), round: -1 }],
    ["SHA в верхнем регистре", withCommit({ sha: "ABCDEF12", environmentId: "env-1" })],
    ["слишком короткий SHA", withCommit({ sha: "abc", environmentId: "env-1" })],
    ["пустой environmentId", withCommit({ sha: "abcd1234", environmentId: " " })],
    ["неизвестный ключ в overrides", { ...valid(), overrides: { rules: ["x"] } }],
    ["неизвестный профиль модели", { ...valid(), overrides: { models: { "deploy.standard": ["m"] } } }],
    ["repo без роли", { ...valid(), repos: [{ projectId: "p1" }] }],
    ["repo без projectId и path", { ...valid(), repos: [{ role: "primary", name: "app" }] }],
    [
      "prUrl не http(s)",
      { ...valid(), repos: [{ projectId: "p1", role: "primary", prUrl: "javascript:alert(1)" }] },
    ],
  ])("Отклоняет: %s", (_name, state) => {
    expect(metadata.safeParse(state).success).toBe(false);
  });

  function withCommit(commit: { sha: string; environmentId: string }) {
    const state = valid();
    state.stages.implementation.commits = [commit as (typeof state.stages.implementation.commits)[number]];
    return state;
  }
});

describe("Повреждённые и чужие метаданные не роняют сервер", () => {
  test("threadWorkflow возвращает null для пустых, чужих и повреждённых метаданных", async () => {
    // Given
    const world = await createWorld();
    world.seed("foreign", { foo: { nested: true } });
    world.seed("broken", { ...workflow(), stage: "deploy" });
    world.seed("ok", workflow("ok"));

    // When
    const results = await Promise.all(
      ["empty", "foreign", "broken", "ok"].map((threadId) => world.rpc("threadWorkflow", { threadId })),
    );

    // Then
    expect(results.slice(0, 3)).toEqual([null, null, null]);
    expect(results[3].change).toBe("ok");
  });

  test("listChanges пропускает треды с невалидными метаданными", async () => {
    // Given
    const world = await createWorld();
    world.seed("foreign", { foo: "bar" });
    world.seed("broken", { ...workflow(), version: 2 });
    world.seed("ok", workflow("ok"));

    // When
    const changes = await world.rpc("listChanges", {});

    // Then
    expect(changes.map((c: { threadId: string }) => c.threadId)).toEqual(["ok"]);
  });

  test("fsde_workflow_update не перезаписывает чужие метаданные корневого треда", async () => {
    // Given
    const world = await createWorld();
    const foreign = { foo: "bar", version: 7 };
    world.seed("root", foreign);

    // When
    const call = world.tool("fsde_workflow_update", { stage: "intent", change: "x" }, { threadId: "root" });

    // Then
    await expect(call).rejects.toThrow();
    expect(world.metadata.get("root")).toEqual(foreign);
  });
});
