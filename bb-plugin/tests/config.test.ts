import { describe, expect, test } from "vitest";
import { createWorld, HOME, REMOTE_HOME, workflow, type World } from "./fake-world";

const USER = "h1:" + HOME + "/.config/fsde/dev-workflow.yaml";
const WORKSPACE = "h1:/repo/ws/.fsde/dev-workflow.yaml";
const PROJECT = "h1:/repo/p1/.fsde/dev-workflow.yaml";

function writeAllLayers(world: World) {
  world.files.set(
    USER,
    `models:
  implement: { standard: [user-impl], complex: [user-impl-complex] }
  review: { standard: [user-review] }
  spike: { standard: [user-spike] }
  cross_provider_review: false
rules: [user-rule]
`,
  );
  world.files.set(
    WORKSPACE,
    `models:
  implement: { standard: [ws-impl] }
  review: { standard: [ws-review] }
  cross_provider_review: true
rules: [ws-rule]
`,
  );
  world.files.set(
    PROJECT,
    `models:
  implement: { standard: [project-impl, project-impl-2] }
rules: [project-rule]
`,
  );
}

describe("Каскад YAML: default < user < workspace < project < override", () => {
  test("Устаревший блок моделей в пользовательском YAML игнорируется", async () => {
    // Given
    const world = await createWorld();
    world.files.set(
      USER,
      `models:
  checks: { standard: [legacy-standard], complex: [legacy-complex] }
  implement: { standard: [user-impl] }
rules: [user-rule]
`,
    );

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1" });

    // Then
    expect(config.models).toEqual({ "implement.standard": ["user-impl"] });
    expect(config.layers.find((l: { source: string }) => l.source === "user")).toMatchObject({
      present: true,
      models: { "implement.standard": ["user-impl"] },
    });
    expect(config.rules).toEqual(["user-rule"]);
  });

  test("Ближайший слой побеждает точечно по ключам профилей, источники указаны для инспектора", async () => {
    // Given
    const world = await createWorld();
    writeAllLayers(world);
    world.seed(
      "root",
      workflow("c", {
        repos: [
          { projectId: "p1", role: "primary" },
          { projectId: "ws", role: "workspace" },
        ],
        overrides: { cross_provider_review: false, models: { "spike.standard": ["override-spike"] } },
      }),
    );

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1", threadId: "root" });

    // Then
    expect(config.models).toEqual({
      "implement.standard": ["project-impl", "project-impl-2"],
      "implement.complex": ["user-impl-complex"],
      "spike.standard": ["override-spike"],
      "review.standard": ["ws-review"],
    });
    expect(config.sources).toMatchObject({
      "implement.standard": "project",
      "implement.complex": "user",
      "review.standard": "workspace",
      "spike.standard": "override",
      "spike.complex": "default",
      cross_provider_review: "override",
    });
    expect(config.cross_provider_review).toBe(false);
    expect(config.layers.map((l: { source: string }) => l.source)).toEqual([
      "default",
      "user",
      "workspace",
      "project",
      "override",
    ]);
  });

  test("rules накапливаются со всех уровней с указанием слоя-источника", async () => {
    // Given
    const world = await createWorld();
    writeAllLayers(world);

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1", workspaceProjectId: "ws" });

    // Then
    // From the most general layer to the closest one: later rules take precedence.
    expect(config.rules).toEqual(["user-rule", "ws-rule", "project-rule"]);
    expect(config.sources.rules).toBe("project");
    const bySource = Object.fromEntries(
      config.layers.map((l: { source: string; rules: string[] }) => [l.source, l.rules]),
    );
    expect(bySource).toEqual({
      default: [],
      user: ["user-rule"],
      workspace: ["ws-rule"],
      project: ["project-rule"],
    });
  });

  test("Override задаёт только явно указанные ключи, остальное остаётся из YAML", async () => {
    // Given
    const world = await createWorld();
    writeAllLayers(world);
    world.seed("root", workflow("c", { overrides: { models: { "spike.complex": ["override-spike"] } } }));

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1", threadId: "root" });

    // Then
    expect(config.models["spike.complex"]).toEqual(["override-spike"]);
    expect(config.sources["spike.complex"]).toBe("override");
    expect(config.models["implement.standard"]).toEqual(["project-impl", "project-impl-2"]);
    expect(config.cross_provider_review).toBe(false);
    expect(config.sources.cross_provider_review).toBe("user");
  });

  test("Workspace берётся из repos изменения, если workspaceProjectId не передан", async () => {
    // Given
    const world = await createWorld();
    world.files.set(WORKSPACE, "models:\n  review: { standard: [ws-review] }\n");
    world.seed(
      "root",
      workflow("c", {
        repos: [
          { projectId: "p1", role: "primary" },
          { projectId: "ws", role: "workspace" },
        ],
      }),
    );

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1", threadId: "root" });

    // Then
    expect(config.models["review.standard"]).toEqual(["ws-review"]);
    expect(config.sources["review.standard"]).toBe("workspace");
  });

  test("Без workspace слой workspace не читается и не попадает в инспектор", async () => {
    // Given
    const world = await createWorld();
    world.files.set(WORKSPACE, "models:\n  review: { standard: [ws-review] }\n");

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1" });

    // Then
    expect(config.layers.map((l: { source: string }) => l.source)).toEqual(["default", "user", "project"]);
    expect(config.models["review.standard"]).toBeUndefined();
  });

  test("Отсутствующие файлы не ломают разрешение: все ключи из default, слои помечены отсутствующими", async () => {
    // Given
    const world = await createWorld();

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1", workspaceProjectId: "ws" });

    // Then
    expect(config.models).toEqual({});
    expect(config.rules).toEqual([]);
    expect(config.cross_provider_review).toBeNull();
    expect(new Set(Object.values(config.sources))).toEqual(new Set(["default"]));
    expect(
      config.layers.map((l: { source: string; present: boolean; path?: string }) => [
        l.source,
        l.present,
        l.path,
      ]),
    ).toEqual([
      ["default", true, undefined],
      ["user", false, HOME + "/.config/fsde/dev-workflow.yaml"],
      ["workspace", false, "/repo/ws/.fsde/dev-workflow.yaml"],
      ["project", false, "/repo/p1/.fsde/dev-workflow.yaml"],
    ]);
  });

  test("Только часть слоёв на диске: присутствующий слой применяется, отсутствующие пропускаются", async () => {
    // Given
    const world = await createWorld();
    world.files.set(PROJECT, "models:\n  spike: { complex: [p-spike-c] }\n");

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1" });

    // Then
    expect(config.models).toEqual({ "spike.complex": ["p-spike-c"] });
    expect(config.sources["spike.complex"]).toBe("project");
  });

  test("Пустой YAML-файл считается присутствующим слоем без значений", async () => {
    // Given
    const world = await createWorld();
    world.files.set(USER, "");

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1" });

    // Then
    expect(config.layers[1]).toMatchObject({ source: "user", present: true, models: {}, rules: [] });
  });

  test("fsde_workflow_get отдаёт тот же каскад с override текущего изменения", async () => {
    // Given
    const world = await createWorld();
    writeAllLayers(world);
    world.seed("root", workflow("c", { overrides: { models: { "review.standard": ["ov-review"] } } }));

    // When
    const result = await world.tool("fsde_workflow_get", { projectId: "p1" }, { threadId: "root" });

    // Then
    expect(result.workflow.change).toBe("c");
    expect(result.config.models["review.standard"]).toEqual(["ov-review"]);
    expect(result.config.sources["review.standard"]).toBe("override");
    expect(result.config.sources["implement.standard"]).toBe("project");
  });
});

describe("Каскад YAML: пустые значения", () => {
  test("Пустые секции models: и rules: (null) дают присутствующий слой без значений", async () => {
    // Given
    const world = await createWorld();
    world.files.set(USER, "models:\n  implement: { standard: [user-impl] }\nrules: [user-rule]\n");
    world.files.set(PROJECT, "models:\nrules:\n");

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1" });

    // Then
    expect(config.layers.find((l: { source: string }) => l.source === "project")).toMatchObject({
      present: true,
      models: {},
      rules: [],
    });
    expect(config.models).toEqual({ "implement.standard": ["user-impl"] });
    expect(config.rules).toEqual(["user-rule"]);
    expect(config.sources.rules).toBe("user");
  });

  test("Пустые роли и варианты (implement:, complex:) не затирают нижний слой", async () => {
    // Given
    const world = await createWorld();
    world.files.set(
      USER,
      "models:\n  implement: { standard: [user-impl] }\n  spike: { complex: [user-spike-complex] }\n",
    );
    world.files.set(PROJECT, "models:\n  implement:\n  spike:\n    complex:\n");

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1" });

    // Then
    expect(config.models).toEqual({ "implement.standard": ["user-impl"], "spike.complex": ["user-spike-complex"] });
    expect(config.sources["implement.standard"]).toBe("user");
    expect(config.sources["spike.complex"]).toBe("user");
  });

  test("Пустые и пробельные строки в списках моделей и rules отбрасываются, значения обрезаются", async () => {
    // Given
    const world = await createWorld();
    world.files.set(
      PROJECT,
      'models:\n  implement: { standard: ["", "  ", " m1 ", m2] }\nrules: ["", "   ", " r1 "]\n',
    );

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1" });

    // Then
    expect(config.models["implement.standard"]).toEqual(["m1", "m2"]);
    expect(config.rules).toEqual(["r1"]);
  });
});

describe("Каскад YAML: проекты на разных машинах", () => {
  const hostsOf = (world: World, method: string) =>
    world.harness.inspection.sdk.callsTo(method).map(([args]) => (args as { hostId: string }).hostId);
  const reads = (world: World) =>
    world.harness.inspection.sdk
      .callsTo("files.read")
      .map(
        ([args]) => (args as { hostId: string; path: string }).hostId + ":" + (args as { path: string }).path,
      );

  test("Workspace на другой машине читается с её hostId, user и project — с машины проекта", async () => {
    // Given
    const world = await createWorld();
    world.files.set(USER, "rules: [user-h1]\n");
    world.files.set("h2:/srv/remote/.fsde/dev-workflow.yaml", "rules: [ws-h2]\n");
    // Same path on the wrong machine must not be used.
    world.files.set("h1:/srv/remote/.fsde/dev-workflow.yaml", "rules: [wrong-host]\n");
    world.files.set(PROJECT, "rules: [project-h1]\n");

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1", workspaceProjectId: "remote" });

    // Then
    expect(config.rules).toEqual(["user-h1", "ws-h2", "project-h1"]);
    expect(hostsOf(world, "hosts.directory")).toEqual(["h1"]);
    expect(reads(world)).toEqual([
      "h1:" + HOME + "/.config/fsde/dev-workflow.yaml",
      "h2:/srv/remote/.fsde/dev-workflow.yaml",
      "h1:/repo/p1/.fsde/dev-workflow.yaml",
    ]);
  });

  test("Проект на удалённой машине берёт user-слой из домашнего каталога этой машины", async () => {
    // Given
    const world = await createWorld();
    world.files.set("h2:" + REMOTE_HOME + "/.config/fsde/dev-workflow.yaml", "rules: [user-h2]\n");
    world.files.set(USER, "rules: [user-h1]\n");
    world.files.set("h1:/repo/ws/.fsde/dev-workflow.yaml", "rules: [ws-h1]\n");

    // When
    const config = await world.rpc("resolveConfig", { projectId: "remote", workspaceProjectId: "ws" });

    // Then
    expect(config.rules).toEqual(["user-h2", "ws-h1"]);
    expect(hostsOf(world, "hosts.directory")).toEqual(["h2"]);
    expect(reads(world)).toEqual([
      "h2:" + REMOTE_HOME + "/.config/fsde/dev-workflow.yaml",
      "h1:/repo/ws/.fsde/dev-workflow.yaml",
      "h2:/srv/remote/.fsde/dev-workflow.yaml",
    ]);
  });
});

describe("Каскад YAML: новые scope и наследование", () => {
  test('Список только из пустых строк (["", "  "]) наследует нижний слой', async () => {
    // Given
    const world = await createWorld();
    world.files.set(USER, "models:\n  implement: { standard: [user-impl] }\n");
    world.files.set(PROJECT, 'models:\n  implement: { standard: ["", "  "] }\n');

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1" });

    // Then
    expect(config.models["implement.standard"]).toEqual(["user-impl"]);
    expect(config.sources["implement.standard"]).toBe("user");
    expect(config.layers.find((l: { source: string }) => l.source === "project").models).toEqual({});
  });

  test("Режим bb: workspace проекта берётся из настроек projectWorkspaces", async () => {
    // Given
    const world = await createWorld({ settings: { projectWorkspaces: JSON.stringify({ p1: "remote" }) } });
    world.files.set("h2:/srv/remote/.fsde/dev-workflow.yaml", "rules: [ws-rule]\n");

    // When
    const config = await world.rpc("resolveConfig", { projectId: "p1" });

    // Then
    expect(config.layers.map((l: { source: string; path?: string }) => [l.source, l.path])).toEqual([
      ["default", undefined],
      ["user", HOME + "/.config/fsde/dev-workflow.yaml"],
      ["workspace", "/srv/remote/.fsde/dev-workflow.yaml"],
      ["project", "/repo/p1/.fsde/dev-workflow.yaml"],
    ]);
    expect(config.rules).toEqual(["ws-rule"]);
  });

  test("Каталожный проект: слои читаются по path и hostId репозиториев, даже без проекта BB", async () => {
    // Given
    const world = await createWorld({
      settings: { projectDiscoveryMode: "catalog", catalogProjectId: "home" },
    });
    world.projects.set("home", { name: "Home", hostId: "h1", path: "/home-repo" });
    world.files.set(
      "h1:/home-repo/Projects/local/INDEX.md",
      "---\nworkspace:\n  path: /local/ws\nrepos:\n  - path: /local/app\n---\n",
    );
    world.files.set("h1:/local/ws/.fsde/dev-workflow.yaml", "rules: [ws]\n");
    world.files.set("h1:/local/app/.fsde/dev-workflow.yaml", "rules: [app]\n");

    // When
    const config = await world.rpc("resolveConfig", { catalogProject: "local" });

    // Then
    expect(config.rules).toEqual(["ws", "app"]);
    expect(config.sources.rules).toBe("project");
  });

  test("repoIndex выбирает репозиторий изменения для project-слоя", async () => {
    // Given
    const world = await createWorld();
    world.seed(
      "root",
      workflow("c", {
        repos: [
          { role: "primary", path: "/local/app", hostId: "h2" },
          { role: "repo", projectId: "p2" },
        ],
      }),
    );
    world.files.set("h2:/local/app/.fsde/dev-workflow.yaml", "rules: [app-h2]\n");
    world.files.set("h1:/repo/p2/.fsde/dev-workflow.yaml", "rules: [p2]\n");

    // When
    const first = await world.rpc("resolveConfig", { repoIndex: 0, threadId: "root" });
    const second = await world.tool("fsde_workflow_get", { repoIndex: 1 }, { threadId: "root" });

    // Then
    expect(first.rules).toEqual(["app-h2"]);
    expect(first.layers[1].path).toBe(REMOTE_HOME + "/.config/fsde/dev-workflow.yaml");
    expect(second.config.rules).toEqual(["p2"]);
  });

  test("Без projectId, catalogProject и repoIndex fsde_workflow_get не разрешает каскад", async () => {
    const world = await createWorld();
    world.seed("root", workflow("c"));
    const result = await world.tool("fsde_workflow_get", {});
    expect(result.config).toBeUndefined();
  });
});
