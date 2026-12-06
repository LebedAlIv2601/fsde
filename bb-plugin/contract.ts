import { z } from "zod";
import { commit, decision, filePath, fileStats, id, metadata, models, overrides, stage } from "./workflow";

export const changeRow = z.object({ threadId: id, projectId: id, workflow: metadata });
export type Change = z.infer<typeof changeRow>;
export const source = z.enum(["default", "user", "workspace", "project", "override"]);
export const layer = z.object({
  source,
  path: z.string().optional(),
  present: z.boolean(),
  models,
  cross_provider_review: z.boolean().optional(),
  rules: z.array(id),
});
export const config = z.object({
  models,
  cross_provider_review: z.boolean().nullable(),
  rules: z.array(id),
  sources: z.record(z.string(), source),
  layers: z.array(layer),
});
export type Config = z.infer<typeof config>;
export const file = fileStats.extend({
  origin: z.enum(["commit", "artifact", "snapshot"]),
  commit: commit.optional(),
  revision: id.optional(),
  viewed: z.boolean().optional(),
  truncated: z.literal(true).optional(),
});
export type StageFile = z.infer<typeof file>;
const target = commit.pick({ sha: true, environmentId: true }).extend({ path: filePath });
export const configScope = z.object({
  projectId: id,
  workspaceProjectId: id.optional(),
  threadId: id.optional(),
});
const threadTags = ({ threadId }: { threadId?: string }) => (threadId ? ["thread:" + threadId] : []);
export const rpcContract = {
  recordedModel: {
    input: z.object({ threadId: id }),
    output: z.object({ model: id, reasoningLevel: z.string() }).nullable(),
  },
  listChanges: {
    tags: () => ["changes"],
    input: z.object({ projectId: id.optional() }),
    output: z.array(changeRow),
  },
  threadWorkflow: { tags: threadTags, input: z.object({ threadId: id }), output: metadata.nullable() },
  resolveConfig: { tags: threadTags, input: configScope, output: config },
  listProjectBranches: {
    input: z.object({ projectId: id, query: z.string().optional() }),
    output: z.object({ branches: z.array(id), truncated: z.boolean(), defaultBranch: id.nullable() }),
  },
  stageFiles: {
    tags: (input: { threadId: string }, files: StageFile[]) => [
      ...threadTags(input),
      ...new Set(files.flatMap((f) => (f.commit ? ["viewed:" + f.commit.environmentId] : []))),
    ],
    input: z.object({ threadId: id, stage }),
    output: z.array(file),
  },
  stageFileDiff: {
    input: target.extend({ revision: id.optional() }),
    output: z.object({ patch: z.string(), truncated: z.boolean() }),
  },
  toggleFileViewed: {
    input: target.extend({ revision: id, viewed: z.boolean() }),
    output: z.object({ ok: z.literal(true) }),
  },
  startChange: {
    input: z.object({
      projectId: id,
      baseBranch: id.optional(),
      workspaceProjectId: id.optional(),
      change: id,
      prompt: id,
      overrides: overrides.optional(),
    }),
    output: z.object({ threadId: id }),
  },
  submitAcceptance: { input: decision.extend({ threadId: id }), output: metadata },
};
