import { z } from "zod";
import {
  commit,
  decision,
  filePath,
  fileStats,
  id,
  metadata,
  models,
  overrides,
  repo,
  stage,
} from "./workflow";

export const changeRow = z.object({
  threadId: id,
  projectId: id,
  title: z.string().nullish(),
  archivedAt: z.number().nullish(),
  workflow: metadata,
});
export type Change = z.infer<typeof changeRow>;
export function inProject(change: Change, projectId: string) {
  const { repos } = change.workflow;
  return repos.length ? repos.some((repo) => repo.projectId === projectId) : change.projectId === projectId;
}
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
export const discoveryMode = z.enum(["bb", "catalog"]);
export const workspaceMap = z.record(id, id);
export const preferences = z.object({
  orchestratorProjectId: z.string(),
  projectDiscoveryMode: discoveryMode,
  catalogProjectId: z.string(),
  projectWorkspaces: workspaceMap,
  showThreadHeaderRow: z.boolean(),
  showThreadContextItem: z.boolean(),
  showNavBadge: z.boolean(),
});
export const projectChoice = z.object({
  id,
  name: id,
  catalogProject: id.optional(),
  projectId: id.optional(),
  hostId: id.optional(),
  repos: z.array(repo),
});
export type ProjectChoice = z.infer<typeof projectChoice>;
export const configScope = z.object({
  projectId: id.optional(),
  catalogProject: id.optional(),
  repoIndex: z.number().int().nonnegative().optional(),
  workspaceProjectId: id.optional(),
  threadId: id.optional(),
});
const threadTags = ({ threadId }: { threadId?: string }) => (threadId ? ["thread:" + threadId] : []);
export const rpcContract = {
  listProjects: { tags: () => ["projects"], input: z.object({}), output: z.array(projectChoice) },
  getSettings: {
    tags: () => ["settings"],
    input: z.object({}),
    output: preferences.extend({ projects: z.array(z.object({ id, name: id })) }),
  },
  saveSettings: {
    input: preferences
      .omit({ projectWorkspaces: true })
      .partial()
      .extend({
        workspace: z.object({ projectId: id, workspaceProjectId: z.string() }).optional(),
      }),
    output: z.object({ ok: z.literal(true) }),
  },
  recordedModel: {
    input: z.object({ threadId: id }),
    output: z.object({ model: id, reasoningLevel: z.string() }).nullable(),
  },
  listChanges: {
    tags: () => ["changes"],
    input: z.object({ projectId: id.optional(), catalogProject: id.optional() }),
    output: z.array(changeRow),
  },
  threadWorkflow: { tags: threadTags, input: z.object({ threadId: id }), output: metadata.nullable() },
  resolveConfig: {
    tags: (input: { threadId?: string }) => [...threadTags(input), "projects"],
    input: configScope,
    output: config,
  },
  listProjectBranches: {
    input: z.object({ projectId: id, hostId: id.optional(), query: z.string().optional() }),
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
      projectId: id.optional(),
      catalogProject: id.optional(),
      baseBranch: id.optional(),
      prompt: id,
      overrides: overrides.optional(),
    }),
    output: z.object({ threadId: id }),
  },
  submitAcceptance: { input: decision.extend({ threadId: id }), output: metadata },
};
