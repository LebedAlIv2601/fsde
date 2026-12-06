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
  if (result.truncated) throw new Error("Git вернул неполный список файлов коммита " + ref.sha);
  const repoError = result.repos.find((repo) => repo.error !== null)?.error;
  if (repoError) throw new Error(repoError);
  return result.files;
}

export async function stageFiles(sdk: PluginBbSdk, workflow: Workflow, stage: Stage): Promise<StageFile[]> {
  const record = workflow.stages[stage];
  const snapshot = workflow.archivedFilesSnapshot?.find((row) => row.stage === stage);
  const files: StageFile[] = [];
  for (const ref of record?.commits ?? []) {
    let entries;
    try {
      entries = await commitFiles(sdk, ref);
    } catch (error) {
      if (!snapshot) throw error;
      return [
        ...snapshot.files.map((file) => ({ ...file, origin: "snapshot" as const })),
        ...artifacts(record),
      ];
    }
    const viewed = await sdk.plugins.callRpc({
      pluginId: "bb--git",
      method: "viewed",
      input: target(ref),
      outputSchema: z.object({ files: z.array(z.object({ path: z.string(), revision: z.string() })) }),
    });
    const revisions = new Map(viewed.files.map((file) => [file.path, file.revision]));
    for (const entry of entries) {
      files.push({
        path: entry.path,
        status: entry.changeKind,
        additions: entry.additions,
        deletions: entry.deletions,
        revision: entry.revision,
        viewed: revisions.get(entry.path) === entry.revision,
        origin: "commit",
        commit: ref,
      });
    }
  }
  if (!record?.commits.length && snapshot)
    files.push(...snapshot.files.map((file) => ({ ...file, origin: "snapshot" as const })));
  return [...files, ...artifacts(record)];
}

function artifacts(record: Workflow["stages"][Stage]): StageFile[] {
  return (record?.artifactPaths ?? []).map((path) => ({ path, status: "artifact", origin: "artifact" }));
}

export async function archiveSnapshot(sdk: PluginBbSdk, workflow: Workflow) {
  const snapshot: NonNullable<Workflow["archivedFilesSnapshot"]> = [];
  for (const stage of stages) {
    const record = workflow.stages[stage];
    if (!record) continue;
    const files = [];
    for (const ref of record.commits) {
      for (const { path, changeKind, additions, deletions } of await commitFiles(sdk, ref)) {
        files.push({ path, status: changeKind, additions, deletions });
      }
    }
    snapshot.push({ stage, files });
  }
  return snapshot;
}

export async function stageFileDiff(
  sdk: PluginBbSdk,
  input: z.infer<typeof rpcContract.stageFileDiff.input>,
) {
  const revision =
    input.revision ?? (await commitFiles(sdk, input)).find((file) => file.path === input.path)?.revision;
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
