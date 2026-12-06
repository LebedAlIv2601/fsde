import { describe, expect, test } from "vitest";
import type { Workflow } from "../workflow";
import { createWorld, workflow } from "./fake-world";

const SHA_A = "aaaa1111";
const SHA_B = "bbbb2222";

function withImplementation(
  record: Partial<NonNullable<Workflow["stages"]["implementation"]>>,
  patch: Partial<Workflow> = {},
) {
  const state = workflow("c", patch);
  state.stages.implementation = { status: "done", commits: [], artifactPaths: [], updatedAt: 1, ...record };
  return state;
}

describe("RPC stageFiles: агрегация файлов этапа", () => {
  test("Ранний этап без коммитов отдаёт artifactPaths", async () => {
    // Given
    const world = await createWorld();
    const state = workflow();
    state.stages.requirements = {
      status: "done",
      commits: [],
      artifactPaths: ["changes/x/business-requirements.md"],
      updatedAt: 1,
    };
    world.seed("root", state);

    // When
    const files = await world.rpc("stageFiles", { threadId: "root", stage: "requirements" });

    // Then
    expect(files).toEqual([
      { path: "changes/x/business-requirements.md", status: "artifact", origin: "artifact" },
    ]);
    expect(world.gitCalls).toEqual([]);
  });

  test("Этап без записи отдаёт пустой список", async () => {
    const world = await createWorld();
    world.seed("root", workflow());
    expect(await world.rpc("stageFiles", { threadId: "root", stage: "review" })).toEqual([]);
  });

  test("Коммиты этапа читаются через bb--git с отметками Viewed, artifactPaths добавляются после", async () => {
    // Given
    const world = await createWorld();
    const commitA = { sha: SHA_A, environmentId: "env-1", round: 1 };
    const commitB = { sha: SHA_B, environmentId: "env-2" };
    world.seed("root", withImplementation({ commits: [commitA, commitB], artifactPaths: ["notes.md"] }));
    world.commits.set("env-1:" + SHA_A, [
      { path: "src/a.ts", changeKind: "added", revision: "ra", additions: 5, deletions: 0 },
      { path: "src/b.ts", changeKind: "modified", revision: "rb", additions: 2, deletions: 3 },
    ]);
    world.commits.set("env-2:" + SHA_B, [
      { path: "src/c.ts", changeKind: "deleted", revision: "rc", additions: 0, deletions: 7 },
    ]);
    // Viewed at an older revision does not count as viewed now.
    world.viewed.set("env-1:" + SHA_A, [
      { path: "src/a.ts", revision: "ra" },
      { path: "src/b.ts", revision: "old" },
    ]);

    // When
    const files = await world.rpc("stageFiles", { threadId: "root", stage: "implementation" });

    // Then
    expect(files).toEqual([
      {
        path: "src/a.ts",
        status: "added",
        additions: 5,
        deletions: 0,
        revision: "ra",
        viewed: true,
        origin: "commit",
        commit: commitA,
      },
      {
        path: "src/b.ts",
        status: "modified",
        additions: 2,
        deletions: 3,
        revision: "rb",
        viewed: false,
        origin: "commit",
        commit: commitA,
      },
      {
        path: "src/c.ts",
        status: "deleted",
        additions: 0,
        deletions: 7,
        revision: "rc",
        viewed: false,
        origin: "commit",
        commit: commitB,
      },
      { path: "notes.md", status: "artifact", origin: "artifact" },
    ]);
    expect(world.gitCalls.find((c) => c.method === "files")!.input).toEqual({
      environmentId: "env-1",
      target: { type: "commit", sha: SHA_A },
      ignoreWhitespace: false,
    });
  });

  test("После squash-merge недоступный коммит заменяется archivedFilesSnapshot", async () => {
    // Given
    const world = await createWorld();
    world.seed(
      "root",
      withImplementation(
        { commits: [{ sha: SHA_A, environmentId: "env-deleted" }], artifactPaths: ["notes.md"] },
        {
          stage: "archive",
          status: "done",
          archivedFilesSnapshot: [
            {
              stage: "implementation",
              files: [{ path: "src/a.ts", status: "added", additions: 5, deletions: 0 }],
            },
          ],
        },
      ),
    );

    // When
    const files = await world.rpc("stageFiles", { threadId: "root", stage: "implementation" });

    // Then
    expect(files).toEqual([
      { path: "src/a.ts", status: "added", additions: 5, deletions: 0, origin: "snapshot" },
      { path: "notes.md", status: "artifact", origin: "artifact" },
    ]);
  });

  test("Снимок используется и для этапа без сохранённых коммитов", async () => {
    // Given
    const world = await createWorld();
    world.seed(
      "root",
      workflow("c", {
        archivedFilesSnapshot: [{ stage: "checks", files: [{ path: "t.test.ts", status: "added" }] }],
      }),
    );

    // When
    const files = await world.rpc("stageFiles", { threadId: "root", stage: "checks" });

    // Then
    expect(files).toEqual([{ path: "t.test.ts", status: "added", origin: "snapshot" }]);
  });

  test("Недоступный коммит без снимка — явная ошибка, а не пустой список", async () => {
    const world = await createWorld();
    world.seed("root", withImplementation({ commits: [{ sha: SHA_A, environmentId: "env-1" }] }));
    await expect(world.rpc("stageFiles", { threadId: "root", stage: "implementation" })).rejects.toThrow(
      "commit not found",
    );
  });

  test("Для треда без валидного workflow — ошибка", async () => {
    const world = await createWorld();
    world.seed("root", { foo: "bar" });
    await expect(world.rpc("stageFiles", { threadId: "root", stage: "implementation" })).rejects.toThrow();
  });
});

describe("RPC stageFileDiff", () => {
  test("Читает дифф файла коммита по ключу gitPatchKey с ревизией из files", async () => {
    // Given
    const world = await createWorld();
    world.commits.set("env-1:" + SHA_A, [
      { path: "src/a.ts", changeKind: "modified", revision: "ra", additions: 1, deletions: 1 },
    ]);
    world.patches.set("src/a.ts", "@@ -1 +1 @@\n-a\n+b\n");

    // When
    const diff = await world.rpc("stageFileDiff", { environmentId: "env-1", sha: SHA_A, path: "src/a.ts" });

    // Then
    expect(diff).toEqual({ patch: "@@ -1 +1 @@\n-a\n+b\n", truncated: false });
    const keys = (world.gitCalls.find((c) => c.method === "patches")!.input as { keys: string[] }).keys;
    expect(JSON.parse(keys[0])).toEqual(["env-1", { type: "commit", sha: SHA_A }, false, "src/a.ts", "ra"]);
  });

  test("С переданной ревизией не перечитывает список файлов", async () => {
    const world = await createWorld();
    world.patches.set("src/a.ts", "patch");
    const diff = await world.rpc("stageFileDiff", {
      environmentId: "env-1",
      sha: SHA_A,
      path: "src/a.ts",
      revision: "ra",
    });
    expect(diff.patch).toBe("patch");
    expect(world.gitCalls.map((c) => c.method)).toEqual(["patches"]);
  });

  test("Файл вне коммита — ошибка", async () => {
    const world = await createWorld();
    world.commits.set("env-1:" + SHA_A, []);
    await expect(
      world.rpc("stageFileDiff", { environmentId: "env-1", sha: SHA_A, path: "missing.ts" }),
    ).rejects.toThrow("Файл отсутствует");
  });
});

describe("RPC toggleFileViewed", () => {
  const address = { environmentId: "env-1", sha: SHA_A, path: "src/a.ts", revision: "ra" };

  test("Отметка Viewed вызывает markViewed с ревизией и инвалидирует viewed-тег окружения", async () => {
    // Given
    const world = await createWorld();

    // When
    const result = await world.rpc("toggleFileViewed", { ...address, viewed: true });

    // Then
    expect(result).toEqual({ ok: true });
    expect(world.gitCalls).toEqual([
      {
        method: "markViewed",
        input: {
          environmentId: "env-1",
          target: { type: "commit", sha: SHA_A },
          path: "src/a.ts",
          revision: "ra",
        },
      },
    ]);
    expect(world.harness.experimental_rpcInvalidations.flat(2)).toContain("viewed:env-1");
  });

  test("Снятие Viewed вызывает clearViewed без ревизии", async () => {
    const world = await createWorld();
    await world.rpc("toggleFileViewed", { ...address, viewed: false });
    expect(world.gitCalls).toEqual([
      {
        method: "clearViewed",
        input: { environmentId: "env-1", target: { type: "commit", sha: SHA_A }, path: "src/a.ts" },
      },
    ]);
  });
});

describe("Архивный снимок: регрессии ревью", () => {
  test("stageFiles переходит на снимок, если после удаления окружения падает viewed", async () => {
    // Given
    const world = await createWorld();
    world.seed(
      "root",
      withImplementation(
        { commits: [{ sha: SHA_A, environmentId: "env-gone" }], artifactPaths: ["notes.md"] },
        {
          stage: "archive",
          status: "done",
          archivedFilesSnapshot: [
            { stage: "implementation", files: [{ path: "src/a.ts", status: "added" }] },
          ],
        },
      ),
    );
    // The commit is still readable (squash-merged into the base), but the worktree is gone.
    world.commits.set("env-gone:" + SHA_A, [
      { path: "src/a.ts", changeKind: "added", revision: "ra", additions: 1, deletions: 0 },
    ]);
    world.viewedUnavailable.add("env-gone");

    // When
    const files = await world.rpc("stageFiles", { threadId: "root", stage: "implementation" });

    // Then
    expect(files).toEqual([
      { path: "src/a.ts", status: "added", origin: "snapshot" },
      { path: "notes.md", status: "artifact", origin: "artifact" },
    ]);
  });

  test("Падение viewed без снимка — явная ошибка", async () => {
    const world = await createWorld();
    world.seed("root", withImplementation({ commits: [{ sha: SHA_A, environmentId: "env-gone" }] }));
    world.commits.set("env-gone:" + SHA_A, []);
    world.viewedUnavailable.add("env-gone");
    await expect(world.rpc("stageFiles", { threadId: "root", stage: "implementation" })).rejects.toThrow(
      "unknown environment",
    );
  });

  test("Снимок дедуплицирует путь в одном окружении и различает окружения", async () => {
    // Given
    const world = await createWorld();
    const state = withImplementation({
      commits: [
        { sha: SHA_A, environmentId: "env-1" },
        { sha: SHA_B, environmentId: "env-1" },
        { sha: "cccc3333", environmentId: "env-2" },
      ],
    });
    state.stages.checks = {
      status: "done",
      commits: [
        { sha: "dddd4444", environmentId: "env-1" },
        { sha: "eeee5555", environmentId: "env-1" },
      ],
      artifactPaths: [],
      updatedAt: 1,
    };
    world.seed("root", state);
    world.commits.set("env-1:" + SHA_A, [
      { path: "src/a.ts", changeKind: "added", revision: "r1", additions: 5, deletions: 0 },
    ]);
    world.commits.set("env-1:" + SHA_B, [
      { path: "src/a.ts", changeKind: "modified", revision: "r2", additions: 2, deletions: 1 },
    ]);
    world.commits.set("env-2:cccc3333", [
      { path: "src/a.ts", changeKind: "added", revision: "r3", additions: 9, deletions: 0 },
    ]);
    world.commits.set("env-1:dddd4444", [
      { path: "t.test.ts", changeKind: "added", revision: "r4", additions: 1, deletions: 0 },
    ]);
    world.commits.set("env-1:eeee5555", [
      { path: "t.test.ts", changeKind: "modified", revision: "r5", additions: 3, deletions: 0 },
    ]);

    // When
    await world.tool("fsde_workflow_archive_snapshot", {});

    // Then
    const snapshot = world.stored("root")!.archivedFilesSnapshot!;
    const implementation = snapshot.find((row) => row.stage === "implementation")!.files;
    expect(implementation).toHaveLength(2);
    expect(implementation.map((f) => [f.environmentId, f.path]).sort()).toEqual([
      ["env-1", "src/a.ts"],
      ["env-2", "src/a.ts"],
    ]);
    // A single-environment stage keeps the compact form without environmentId.
    expect(snapshot.find((row) => row.stage === "checks")!.files).toEqual([
      expect.objectContaining({ path: "t.test.ts" }),
    ]);
    expect(snapshot.find((row) => row.stage === "checks")!.files[0]).not.toHaveProperty("environmentId");
  });

  test("Усечённый список файлов коммита помечается truncated в stageFiles и снимке", async () => {
    // Given
    const world = await createWorld();
    world.seed("root", withImplementation({ commits: [{ sha: SHA_A, environmentId: "env-1" }] }));
    world.commits.set("env-1:" + SHA_A, [
      { path: "src/a.ts", changeKind: "added", revision: "r1", additions: 1, deletions: 0 },
    ]);
    world.truncated.add("env-1:" + SHA_A);

    // When
    const files = await world.rpc("stageFiles", { threadId: "root", stage: "implementation" });
    await world.tool("fsde_workflow_archive_snapshot", {});

    // Then
    expect(files).toEqual([expect.objectContaining({ path: "src/a.ts", origin: "commit", truncated: true })]);
    expect(
      world.stored("root")!.archivedFilesSnapshot!.find((r) => r.stage === "implementation"),
    ).toMatchObject({
      truncated: true,
      files: [{ path: "src/a.ts" }],
    });
  });

  test("Полный список файлов не помечается truncated", async () => {
    const world = await createWorld();
    world.seed("root", withImplementation({ commits: [{ sha: SHA_A, environmentId: "env-1" }] }));
    world.commits.set("env-1:" + SHA_A, [
      { path: "src/a.ts", changeKind: "added", revision: "r1", additions: 1, deletions: 0 },
    ]);
    const files = await world.rpc("stageFiles", { threadId: "root", stage: "implementation" });
    await world.tool("fsde_workflow_archive_snapshot", {});
    expect(files[0]).not.toHaveProperty("truncated");
    expect(world.stored("root")!.archivedFilesSnapshot![0]).not.toHaveProperty("truncated");
  });
});
