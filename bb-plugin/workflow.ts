import { z } from "zod";

export const id = z.string().trim().min(1);
export const filePath = z.string().min(1);
export const stages = [
  "context",
  "intent",
  "requirements",
  "architecture",
  "implementation",
  "checks",
  "review",
  "acceptance",
  "archive",
  "spike",
] as const;
export const stage = z.enum(stages);
export type Stage = z.infer<typeof stage>;
export const status = z.enum(["active", "waiting_user", "rework", "done"]);
const round = z.number().int().nonnegative();
export const commit = z.object({
  sha: z.string().regex(/^[0-9a-f]{4,40}$/),
  environmentId: id,
  round: round.optional(),
  label: id.optional(),
});
export const repo = z
  .object({
    projectId: id.optional(),
    path: id.optional(),
    hostId: id.optional(),
    name: id.optional(),
    environmentId: id.optional(),
    branch: id.optional(),
    role: z.enum(["primary", "workspace", "repo"]),
    prUrl: z.httpUrl().optional(),
  })
  .refine((ref) => Boolean(ref.projectId || ref.path), "Нужен projectId или path");
export type RepoRef = z.infer<typeof repo>;
export const profiles = [
  "implement.standard",
  "implement.complex",
  "checks.standard",
  "checks.complex",
  "review.standard",
  "spike.standard",
  "spike.complex",
] as const;
export const models = z.partialRecord(z.enum(profiles), z.array(id));
export const overrides = z.strictObject({
  cross_provider_review: z.boolean().optional(),
  models: models.optional(),
});
const stageStatus = z.enum(["pending", "active", "done", "skipped", "rework"]);
const record = z.object({
  status: stageStatus,
  childThreadId: id.optional(),
  commits: z.array(commit),
  artifactPaths: z.array(filePath),
  note: z.string().optional(),
  updatedAt: z.number(),
});
const event = z.object({
  id,
  at: z.number(),
  stage,
  kind: z.enum(["enter", "complete", "rework", "acceptance", "archive", "spike"]),
  round: round.optional(),
  childThreadId: id.optional(),
  commits: z.array(commit).optional(),
  artifactPaths: z.array(filePath).optional(),
  note: z.string().optional(),
});
export const decision = z.object({
  outcome: z.enum(["full", "partial", "rework"]),
  note: z.string().optional(),
  targetStage: stage.optional(),
});
export const fileStats = z.object({
  environmentId: id.optional(),
  path: filePath,
  status: id,
  additions: z.number().optional(),
  deletions: z.number().optional(),
});
export const metadata = z.object({
  version: z.literal(1),
  change: id.optional(),
  catalogProject: id.optional(),
  stage,
  status,
  round,
  repos: z.array(repo),
  overrides: overrides.optional(),
  stages: z.partialRecord(stage, record),
  events: z.array(event),
  acceptance: decision.extend({ decidedAt: z.number() }).optional(),
  archivedFilesSnapshot: z
    .array(z.object({ stage, files: z.array(fileStats), truncated: z.literal(true).optional() }))
    .optional(),
});
export type Workflow = z.infer<typeof metadata>;

export const update = z.object({
  change: id.optional(),
  stage,
  status: status.optional(),
  round: round.optional(),
  stageStatus: stageStatus.optional(),
  childThreadId: id.optional(),
  repos: z.array(repo).optional(),
  commits: z.array(commit).optional(),
  artifactPaths: z.array(filePath).optional(),
  note: z.string().optional(),
});

export function initial(change: string | undefined, repos: Workflow["repos"], now: number): Workflow {
  return {
    version: 1,
    ...(change && { change }),
    stage: "context",
    status: "active",
    round: 1,
    repos,
    stages: { context: { status: "active", commits: [], artifactPaths: [], updatedAt: now } },
    events: [],
  };
}

export function applyUpdate(state: Workflow, input: z.infer<typeof update>, now: number) {
  const prior = state.stages[input.stage];
  const commits = new Map((prior?.commits ?? []).map((ref) => [ref.environmentId + ":" + ref.sha, ref]));
  for (const ref of input.commits ?? []) commits.set(ref.environmentId + ":" + ref.sha, ref);
  const nextStatus =
    input.stageStatus ??
    (input.status === "rework"
      ? "rework"
      : state.stage === input.stage
        ? (prior?.status ?? "active")
        : "active");
  state.stages[input.stage] = {
    ...prior,
    status: nextStatus,
    updatedAt: now,
    commits: [...commits.values()],
    artifactPaths: [...new Set([...(prior?.artifactPaths ?? []), ...(input.artifactPaths ?? [])])],
    ...(input.childThreadId && { childThreadId: input.childThreadId }),
    ...(input.note !== undefined && { note: input.note }),
  };
  state.stage = input.stage;
  state.status = input.status ?? state.status;
  state.round = input.round ?? state.round;
  state.repos = input.repos ?? state.repos;
  state.change = input.change ?? state.change;
  const kind =
    nextStatus === "done" || nextStatus === "skipped"
      ? "complete"
      : nextStatus === "rework"
        ? "rework"
        : input.stage === "spike"
          ? "spike"
          : "enter";
  state.events.push({
    id: crypto.randomUUID(),
    at: now,
    stage: input.stage,
    kind,
    round: state.round,
    childThreadId: input.childThreadId,
    note: input.note,
  });
}
