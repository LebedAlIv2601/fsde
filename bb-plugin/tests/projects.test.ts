import { describe, expect, test } from "vitest";
import { createWorld, type World } from "./fake-world";

const CATALOG = { projectDiscoveryMode: "catalog", catalogProjectId: "home" };

async function catalogWorld(settings: Record<string, string> = {}) {
  const world = await createWorld({ settings: { ...CATALOG, ...settings } });
  world.projects.set("home", { name: "Home", hostId: "h1", path: "/home-repo" });
  return world;
}
function index(world: World, slug: string, content: string) {
  world.files.set("h1:/home-repo/Projects/" + slug + "/INDEX.md", content);
}
const front = (yaml: string, body = "# Проект\n") => "---\n" + yaml.trim() + "\n---\n" + body;

describe("listProjects: режим bb", () => {
  test("Каждый проект BB — выбор с primary-репозиторием на его хосте", async () => {
    // Given
    const world = await createWorld();

    // When
    const projects = await world.rpc("listProjects", {});

    // Then
    expect(projects.find((p: { id: string }) => p.id === "remote")).toEqual({
      id: "remote",
      projectId: "remote",
      name: "Remote",
      hostId: "h2",
      repos: [{ projectId: "remote", name: "Remote", role: "primary", hostId: "h2", path: "/srv/remote" }],
    });
    expect(projects.map((p: { id: string }) => p.id)).toEqual(["p1", "p2", "ws", "remote"]);
  });

  test("Workspace из настроек projectWorkspaces добавляется вторым репозиторием", async () => {
    // Given
    const world = await createWorld({
      settings: { projectWorkspaces: JSON.stringify({ p1: "ws", p2: "ghost" }) },
    });

    // When
    const projects = await world.rpc("listProjects", {});

    // Then
    const p1 = projects.find((p: { id: string }) => p.id === "p1");
    expect(p1.repos.map((r: { projectId: string; role: string }) => [r.projectId, r.role])).toEqual([
      ["p1", "primary"],
      ["ws", "workspace"],
    ]);
    // A mapping to an unknown project is ignored.
    expect(projects.find((p: { id: string }) => p.id === "p2").repos).toHaveLength(1);
  });
});

describe("listProjects: режим каталога", () => {
  test("Frontmatter INDEX.md даёт проект: repos по bbProjectId и по path, workspace последним", async () => {
    // Given
    const world = await catalogWorld();
    index(
      world,
      "shop",
      front(`
name: Магазин
workspace:
  path: /repo/ws/
repos:
  - name: app
    path: /elsewhere/app
    bbProjectId: p1
  - path: /repo/p2
`),
    );

    // When
    const projects = await world.rpc("listProjects", {});

    // Then
    expect(projects).toEqual([
      {
        id: "shop",
        catalogProject: "shop",
        name: "Магазин",
        projectId: "ws",
        hostId: "h1",
        repos: [
          { role: "primary", projectId: "p1", name: "app", hostId: "h1", path: "/repo/p1" },
          { role: "repo", projectId: "p2", name: "Beta", hostId: "h1", path: "/repo/p2" },
          { role: "workspace", projectId: "ws", name: "Workspace", hostId: "h1", path: "/repo/ws" },
        ],
      },
    ]);
  });

  test("Пропускает не-кодовые проекты и посторонние файлы", async () => {
    // Given
    const world = await catalogWorld();
    index(world, "notes", "# Заметки без frontmatter\n");
    index(world, "life", front("name: Личное\ntags: [x]"));
    index(world, "late", "Текст\n---\nrepos:\n  - path: /repo/p1\n---\n");
    index(world, "code", front("repos:\n  - path: /repo/p1"));
    world.files.set("h1:/home-repo/Projects/code/docs/INDEX.md", front("repos:\n  - path: /repo/p2"));
    world.files.set("h1:/home-repo/Projects/code/I_N_D_E_X.md.bak", front("repos:\n  - path: /repo/p2"));
    world.files.set("h1:/home-repo/Projects/INDEX.md", front("repos:\n  - path: /repo/p2"));

    // When
    const projects = await world.rpc("listProjects", {});

    // Then
    expect(projects.map((p: { id: string }) => p.id)).toEqual(["code"]);
    expect(projects[0].name).toBe("code");
  });

  test("Произвольный frontmatter не-кодового проекта не ломает каталог", async () => {
    // Given
    const world = await catalogWorld();
    index(world, "diary", front("name: 2024\nstatus: [active]\npeople: { a: 1 }"));
    index(world, "code", front("repos:\n  - path: /repo/p1"));

    // When
    const projects = await world.rpc("listProjects", {});

    // Then
    expect(projects.map((p: { id: string }) => p.id)).toEqual(["code"]);
  });

  test("Репозиторий без проекта BB остаётся ссылкой по path; без workspace запуск — первый repo с BB", async () => {
    // Given
    const world = await catalogWorld();
    index(world, "mixed", front("repos:\n  - path: /local/only\n  - path: /repo/p2"));
    index(world, "paths", front("workspace:\n  path: /local/ws\nrepos:\n  - path: /local/app"));

    // When
    const projects = await world.rpc("listProjects", {});

    // Then
    const mixed = projects.find((p: { id: string }) => p.id === "mixed");
    expect(mixed.repos[0]).toEqual({ role: "primary", path: "/local/only", hostId: "h1" });
    expect(mixed).toMatchObject({ projectId: "p2", hostId: "h1" });
    const paths = projects.find((p: { id: string }) => p.id === "paths");
    expect(paths).not.toHaveProperty("projectId");
    expect(paths.repos.every((r: object) => !("projectId" in r))).toBe(true);
  });

  test("Совпадение по path учитывает машину каталога", async () => {
    // Given
    const world = await catalogWorld();
    index(world, "far", front("repos:\n  - path: /srv/remote"));

    // When
    const [far] = await world.rpc("listProjects", {});

    // Then
    expect(far.repos[0]).toEqual({ role: "primary", path: "/srv/remote", hostId: "h1" });
  });

  test.each([
    [
      "неизвестный bbProjectId",
      front("repos:\n  - path: /repo/p1\n    bbProjectId: ghost"),
      /bad.*привязка BB/s,
    ],
    ["относительный путь", front("repos:\n  - path: repo/p1"), /bad.*абсолютный путь/s],
  ])("Ошибка в INDEX.md (%s) сообщает файл", async (_name, content, message) => {
    const world = await catalogWorld();
    index(world, "bad", content);
    await expect(world.rpc("listProjects", {})).rejects.toThrow(message);
  });

  test("Два проекта BB на одном path — неоднозначная привязка", async () => {
    const world = await catalogWorld();
    world.projects.set("p1-copy", { name: "Alpha copy", hostId: "h1", path: "/repo/p1" });
    index(world, "dup", front("repos:\n  - path: /repo/p1"));
    await expect(world.rpc("listProjects", {})).rejects.toThrow("Неоднозначная");
  });

  test("Не выбран проект каталога — понятная ошибка", async () => {
    const world = await createWorld({ settings: { projectDiscoveryMode: "catalog" } });
    await expect(world.rpc("listProjects", {})).rejects.toThrow("Выберите проект каталога");
  });

  test("Неполный список INDEX.md — ошибка, а не молча урезанный каталог", async () => {
    const world = await catalogWorld();
    index(world, "code", front("repos:\n  - path: /repo/p1"));
    world.listing.truncated = true;
    await expect(world.rpc("listProjects", {})).rejects.toThrow("неполный список");
  });
});

describe("Настройки Пульта (getSettings / saveSettings)", () => {
  test("По умолчанию: режим bb, без оркестратора и каталога, все поверхности включены, проекты BB", async () => {
    const world = await createWorld();
    expect(await world.rpc("getSettings", {})).toEqual({
      orchestratorProjectId: "",
      projectDiscoveryMode: "bb",
      catalogProjectId: "",
      projectWorkspaces: {},
      showThreadHeaderRow: true,
      showThreadContextItem: true,
      showNavBadge: true,
      projects: [
        { id: "p1", name: "Alpha" },
        { id: "p2", name: "Beta" },
        { id: "ws", name: "Workspace" },
        { id: "remote", name: "Remote" },
      ],
    });
  });

  test("Сохранение и сброс оркестратора, режима и каталога; изменения инвалидируют проекты", async () => {
    // Given
    const world = await createWorld();

    // When
    await world.rpc("saveSettings", {
      orchestratorProjectId: "p2",
      projectDiscoveryMode: "catalog",
      catalogProjectId: "ws",
      showNavBadge: false,
    });
    const saved = await world.rpc("getSettings", {});
    await world.rpc("saveSettings", { orchestratorProjectId: "", catalogProjectId: "" });
    const cleared = await world.rpc("getSettings", {});

    // Then
    expect(saved).toMatchObject({
      orchestratorProjectId: "p2",
      projectDiscoveryMode: "catalog",
      catalogProjectId: "ws",
      showNavBadge: false,
    });
    expect(cleared).toMatchObject({
      orchestratorProjectId: "",
      catalogProjectId: "",
      projectDiscoveryMode: "catalog",
    });
    expect(world.harness.experimental_rpcInvalidations.flat(2)).toEqual(
      expect.arrayContaining(["settings", "projects"]),
    );
  });

  test("Привязка workspace добавляется, заменяется и снимается по одному проекту", async () => {
    // Given
    const world = await createWorld();

    // When
    await world.rpc("saveSettings", { workspace: { projectId: "p1", workspaceProjectId: "ws" } });
    await world.rpc("saveSettings", { workspace: { projectId: "p2", workspaceProjectId: "ws" } });
    await world.rpc("saveSettings", { workspace: { projectId: "p1", workspaceProjectId: "remote" } });
    const both = (await world.rpc("getSettings", {})).projectWorkspaces;
    await world.rpc("saveSettings", { workspace: { projectId: "p2", workspaceProjectId: "" } });

    // Then
    expect(both).toEqual({ p1: "remote", p2: "ws" });
    expect((await world.rpc("getSettings", {})).projectWorkspaces).toEqual({ p1: "remote" });
  });

  test("Параллельные привязки workspace не теряются", async () => {
    const world = await createWorld();
    await Promise.all(
      ["p1", "p2", "remote"].map((projectId) =>
        world.rpc("saveSettings", { workspace: { projectId, workspaceProjectId: "ws" } }),
      ),
    );
    expect((await world.rpc("getSettings", {})).projectWorkspaces).toEqual({
      p1: "ws",
      p2: "ws",
      remote: "ws",
    });
  });

  test("Проект не может быть собственным workspace", async () => {
    const world = await createWorld();
    await expect(
      world.rpc("saveSettings", { workspace: { projectId: "p1", workspaceProjectId: "p1" } }),
    ).rejects.toThrow("отдельный workspace");
    expect((await world.rpc("getSettings", {})).projectWorkspaces).toEqual({});
  });

  test("Хост отклоняет projectWorkspaces, не являющийся картой projectId → workspace", async () => {
    const world = await createWorld();
    await expect(world.harness.behavior.setSettings({ projectWorkspaces: "[1, 2]" })).rejects.toThrow();
    await expect(world.harness.behavior.setSettings({ projectWorkspaces: "not json" })).rejects.toThrow();
  });
});
