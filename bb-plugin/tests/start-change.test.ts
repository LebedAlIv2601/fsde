import { describe, expect, test } from "vitest";
import { metadata } from "../workflow";
import { createWorld, type World } from "./fake-world";

function spawned(world: World) {
  const calls = world.harness.inspection.sdk.callsTo("threads.spawn");
  expect(calls).toHaveLength(1);
  return (calls[0] as [any])[0];
}
function promptContext(prompt: string) {
  const line = prompt.split("\n").find((l) => l.startsWith("Контекст целевого проекта"))!;
  return JSON.parse(line.slice(line.indexOf("{")));
}
async function catalogWorld(settings: Record<string, string> = {}) {
  const world = await createWorld({
    settings: { projectDiscoveryMode: "catalog", catalogProjectId: "home", ...settings },
  });
  world.projects.set("home", { name: "Home", hostId: "h1", path: "/home-repo" });
  world.projects.set("orch", { name: "Orchestrator", hostId: "h2", path: "/srv/orch" });
  return world;
}
function index(world: World, slug: string, yaml: string) {
  world.files.set("h1:/home-repo/Projects/" + slug + "/INDEX.md", "---\n" + yaml.trim() + "\n---\n");
}

describe("startChange без проекта-оркестратора (режим bb)", () => {
  test("Тред создаётся в целевом проекте в новом worktree от базовой ветки, без title", async () => {
    // Given
    const world = await createWorld({ settings: { projectWorkspaces: JSON.stringify({ p1: "ws" }) } });
    const overrides = { cross_provider_review: false, models: { "review.standard": ["r1"] } };

    // When
    const result = await world.rpc("startChange", {
      projectId: "p1",
      baseBranch: "develop",
      prompt: "Сделай Y",
      overrides,
    });

    // Then
    expect(result).toEqual({ threadId: "spawned-1" });
    const args = spawned(world);
    expect(args).not.toHaveProperty("title");
    expect(args.projectId).toBe("p1");
    expect(args.environment).toEqual({
      type: "host",
      hostId: "h1",
      workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: "develop" } },
    });
    const state = metadata.parse(args.pluginMetadata);
    expect(state).not.toHaveProperty("change");
    expect(state).not.toHaveProperty("catalogProject");
    expect(state).toMatchObject({ version: 1, stage: "context", status: "active", round: 1, overrides });
    expect(state.repos).toEqual([
      { projectId: "p1", name: "Alpha", role: "primary", hostId: "h1", path: "/repo/p1", branch: "develop" },
      { projectId: "ws", name: "Workspace", role: "workspace", hostId: "h1", path: "/repo/ws" },
    ]);
    expect(args.prompt).toContain("Сделай Y");
    expect(promptContext(args.prompt)).toMatchObject({
      projectId: "p1",
      baseBranch: "develop",
      repos: state.repos,
    });
  });

  test("Без ветки — база по умолчанию на хосте проекта, без overrides в метаданных", async () => {
    // Given
    const world = await createWorld();

    // When
    await world.rpc("startChange", { projectId: "remote", prompt: "p" });

    // Then
    const args = spawned(world);
    expect(args.environment).toEqual({
      type: "host",
      hostId: "h2",
      workspace: { type: "managed-worktree", baseBranch: { kind: "default" } },
    });
    expect(args.pluginMetadata).not.toHaveProperty("overrides");
    expect(args.pluginMetadata.repos).toEqual([
      { projectId: "remote", name: "Remote", role: "primary", hostId: "h2", path: "/srv/remote" },
    ]);
  });

  test.each([
    ["неизвестный проект", { projectId: "ghost", prompt: "p" }],
    ["каталожный проект в режиме bb", { catalogProject: "shop", prompt: "p" }],
    ["overrides с неизвестным ключом", { projectId: "p1", prompt: "p", overrides: { rules: ["x"] } }],
  ])("Отклоняет: %s", async (_name, input) => {
    const world = await createWorld();
    await expect(world.rpc("startChange", input)).rejects.toThrow();
    expect(world.harness.inspection.sdk.callsTo("threads.spawn")).toEqual([]);
  });
});

describe("startChange с проектом-оркестратором", () => {
  test("Режим bb: тред в проекте-оркестраторе в project-default, цель и ветка — в метаданных и промпте", async () => {
    // Given
    const world = await createWorld({ settings: { orchestratorProjectId: "p2" } });

    // When
    await world.rpc("startChange", { projectId: "p1", baseBranch: "feature", prompt: "p" });

    // Then
    const args = spawned(world);
    expect(args.projectId).toBe("p2");
    expect(args.environment).toEqual({ type: "project-default" });
    expect(args.pluginMetadata.repos[0]).toMatchObject({
      projectId: "p1",
      role: "primary",
      branch: "feature",
    });
    expect(promptContext(args.prompt)).toMatchObject({ projectId: "p1", baseBranch: "feature" });
  });

  test("Каталожный проект только с path запускается в оркестраторе", async () => {
    // Given
    const world = await catalogWorld({ orchestratorProjectId: "orch" });
    index(world, "local", "name: Local\nworkspace:\n  path: /local/ws\nrepos:\n  - path: /local/app");

    // When
    await world.rpc("startChange", { catalogProject: "local", baseBranch: "main", prompt: "p" });

    // Then
    const args = spawned(world);
    expect(args.projectId).toBe("orch");
    expect(args.environment).toEqual({ type: "project-default" });
    const state = metadata.parse(args.pluginMetadata);
    expect(state.catalogProject).toBe("local");
    expect(state.repos).toEqual([
      { role: "primary", path: "/local/app", hostId: "h1" },
      { role: "workspace", path: "/local/ws", hostId: "h1" },
    ]);
    expect(promptContext(args.prompt)).toMatchObject({
      name: "Local",
      catalogProject: "local",
      baseBranch: "main",
    });
  });
});

describe("startChange без оркестратора (режим каталога)", () => {
  test("Workspace с bbProjectId — worktree в workspace, базовая ветка у workspace", async () => {
    // Given
    const world = await catalogWorld();
    index(world, "shop", "workspace:\n  path: /repo/ws\n  bbProjectId: ws\nrepos:\n  - path: /repo/p1");

    // When
    await world.rpc("startChange", { catalogProject: "shop", baseBranch: "develop", prompt: "p" });

    // Then
    const args = spawned(world);
    expect(args.projectId).toBe("ws");
    expect(args.environment).toEqual({
      type: "host",
      hostId: "h1",
      workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: "develop" } },
    });
    const state = metadata.parse(args.pluginMetadata);
    expect(state.catalogProject).toBe("shop");
    expect(state.repos.find((r) => r.role === "workspace")).toMatchObject({
      projectId: "ws",
      branch: "develop",
    });
    expect(state.repos.find((r) => r.role === "primary")).not.toHaveProperty("branch");
  });

  test("Без workspace — worktree в первом repo, зарегистрированном в BB", async () => {
    // Given
    const world = await catalogWorld();
    index(world, "mixed", "repos:\n  - path: /local/only\n  - path: /srv/remote\n    bbProjectId: remote");

    // When
    await world.rpc("startChange", { catalogProject: "mixed", baseBranch: "main", prompt: "p" });

    // Then
    const args = spawned(world);
    expect(args.projectId).toBe("remote");
    expect(args.environment).toMatchObject({ type: "host", hostId: "h2" });
    expect(args.pluginMetadata.repos[1]).toMatchObject({ projectId: "remote", branch: "main" });
  });

  test("Проект только с path без оркестратора — понятная ошибка без создания треда", async () => {
    // Given
    const world = await catalogWorld();
    index(world, "local", "repos:\n  - path: /local/app");

    // When
    const call = world.rpc("startChange", { catalogProject: "local", prompt: "p" });

    // Then
    await expect(call).rejects.toThrow("Выберите проект-оркестратор");
    expect(world.harness.inspection.sdk.callsTo("threads.spawn")).toEqual([]);
  });

  test("Проект BB по projectId в режиме каталога не принимается", async () => {
    const world = await catalogWorld();
    index(world, "shop", "repos:\n  - path: /repo/p1");
    await expect(world.rpc("startChange", { projectId: "p1", prompt: "p" })).rejects.toThrow(
      "Выберите проект",
    );
  });
});

describe("RPC listProjectBranches: хост", () => {
  test("Переданный hostId используется без чтения проекта", async () => {
    // Given
    const world = await createWorld();
    world.harness.sdk.stub("projects.branches", (() => ({
      branches: ["main"],
      remoteBranches: [],
      branchesTruncated: false,
      remoteBranchesTruncated: false,
      defaultBranch: "main",
    })) as never);

    // When
    await world.rpc("listProjectBranches", { projectId: "p1", hostId: "h2" });

    // Then
    expect((world.harness.inspection.sdk.callsTo("projects.branches")[0] as [any])[0]).toMatchObject({
      projectId: "p1",
      hostId: "h2",
    });
    expect(world.harness.inspection.sdk.callsTo("projects.get")).toEqual([]);
  });
});
