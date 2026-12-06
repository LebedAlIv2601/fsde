import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { rpcContract, type StageFile } from "./contract";
import { type Stage, type Workflow, commit, stages } from "./workflow";

type Ref = z.infer<typeof commit>;
const unavailable = z.union([
  z.object({ outcome: z.literal("not_applicable"), message: z.string() }),
  z.object({ outcome: z.literal("unavailable"), failure: z.object({ message: z.string() }) }),
]);
const filesResponse = z.union([
  unavailable,
  z.object({
    outcome: z.literal("available"),
    truncated: z.boolean(),
    repos: z.array(z.object({ error: z.string().nullable() })),
    files: z.array(
      z.object({
        path: z.string(),
        changeKind: z.string(),
        revision: z.string(),
        additions: z.number(),
        deletions: z.number(),
      }),
    ),
  }),
]);
const patches = z.record(
  z.string(),
  z.union([
    unavailable,
    z.object({
      outcome: z.literal("available"),
      patch: rpcContract.stageFileDiff.output,
    }),
  ]),
);
function target(ref: Ref) {
  return { environmentId: ref.environmentId, target: { type: "commit", sha: ref.sha } };
}

async function commitFiles(sdk: PluginBbSdk, ref: Ref) {
  const result = await sdk.plugins.callRpc({
    pluginId: "bb--git",
    method: "files",
    input: { ...target(ref), ignoreWhitespace: false },
    outputSchema: filesResponse,
  });
  if (result.outcome !== "available")
    throw new Error(result.outcome === "unavailable" ? result.failure.message : result.message);
  const repoError = result.repos[0]?.error;
  if (
    !result.files.length &&
    !result.truncated &&
    repoError &&
    result.repos.every((repo) => repo.error !== null)
  )
    throw new Error(repoError);
  return result;
}

export async function stageFiles(sdk: PluginBbSdk, workflow: Workflow, stage: Stage): Promise<StageFile[]> {
  const record = workflow.stages[stage];
  const snapshot = workflow.archivedFilesSnapshot?.find((row) => row.stage === stage);
  const files: StageFile[] = [];
  try {
    for (const ref of record?.commits ?? []) {
      const result = await commitFiles(sdk, ref);
      const viewed = await sdk.plugins.callRpc({
        pluginId: "bb--git",
        method: "viewed",
        input: target(ref),
        outputSchema: z.object({ files: z.array(z.object({ path: z.string(), revision: z.string() })) }),
      });
      const revisions = new Map(viewed.files.map((file) => [file.path, file.revision]));
      for (const entry of result.files) {
        files.push({
          path: entry.path,
          status: entry.changeKind,
          additions: entry.additions,
          deletions: entry.deletions,
          revision: entry.revision,
          viewed: revisions.get(entry.path) === entry.revision,
          origin: "commit",
          commit: ref,
          ...(result.truncated && { truncated: true as const }),
        });
      }
    }
    if (!snapshot || record?.commits.length) return [...files, ...artifacts(record)];
  } catch (error) {
    if (!snapshot) throw error;
  }
  return [...snapshot.files.map((file) => ({ ...file, origin: "snapshot" as const })), ...artifacts(record)];
}

function artifacts(record: Workflow["stages"][Stage]): StageFile[] {
  return (record?.artifactPaths ?? []).map((path) => ({ path, status: "artifact", origin: "artifact" }));
}

export async function archiveSnapshot(sdk: PluginBbSdk, workflow: Workflow) {
  const snapshot: NonNullable<Workflow["archivedFilesSnapshot"]> = [];
  for (const stage of stages) {
    const record = workflow.stages[stage];
    if (!record) continue;
    const files = new Map<string, (typeof snapshot)[number]["files"][number]>();
    const multipleEnvironments = new Set(record.commits.map((ref) => ref.environmentId)).size > 1;
    let truncated = false;
    for (const ref of record.commits) {
      const result = await commitFiles(sdk, ref);
      truncated ||= result.truncated;
      for (const { path, changeKind, additions, deletions } of result.files) {
        // The same path in two worktrees can refer to different repository files.
        files.set(JSON.stringify([ref.environmentId, path]), {
          path,
          status: changeKind,
          additions,
          deletions,
          ...(multipleEnvironments && { environmentId: ref.environmentId }),
        });
      }
    }
    snapshot.push({ stage, files: [...files.values()], ...(truncated && { truncated: true }) });
  }
  return snapshot;
}

export async function stageFileDiff(
  sdk: PluginBbSdk,
  input: z.infer<typeof rpcContract.stageFileDiff.input>,
) {
  const revision =
    input.revision ??
    (await commitFiles(sdk, input)).files.find((file) => file.path === input.path)?.revision;
  if (!revision) throw new Error("Файл отсутствует в коммите.");
  // Wire format of bb--git's gitPatchKey.
  const key = JSON.stringify([input.environmentId, target(input).target, false, input.path, revision]);
  const result = (
    await sdk.plugins.callRpc({
      pluginId: "bb--git",
      method: "patches",
      input: { keys: [key] },
      outputSchema: patches,
    })
  )[key];
  if (!result) throw new Error("Git не вернул запрошенный дифф.");
  if (result.outcome !== "available")
    throw new Error(result.outcome === "unavailable" ? result.failure.message : result.message);
  return result.patch;
}

export function toggleFileViewed(
  sdk: PluginBbSdk,
  input: z.infer<typeof rpcContract.toggleFileViewed.input>,
) {
  return sdk.plugins.callRpc({
    pluginId: "bb--git",
    method: input.viewed ? "markViewed" : "clearViewed",
    input: { ...target(input), path: input.path, ...(input.viewed && { revision: input.revision }) },
    outputSchema: rpcContract.toggleFileViewed.output,
  });
}
