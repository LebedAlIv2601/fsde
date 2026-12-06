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
