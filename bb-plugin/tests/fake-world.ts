// Fake BB host for server tests: thread plugin metadata, projects, YAML files and the bb--git RPC.
import { experimental_BbHttpError as BbHttpError } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { z } from "zod";
import plugin from "../server";
import { initial, type Workflow } from "../workflow";

export const PLUGIN_ID = "fsde-dev-workflow";
export const HOME = "/home/user";
export const REMOTE_HOME = "/home/remote";

type Json = Record<string, unknown>;
export type CommitFile = {
  path: string;
  changeKind: string;
  revision: string;
  additions: number;
  deletions: number;
};
type Thread = { id: string; projectId: string; archivedAt?: number; title?: string };
export type Project = { name: string; hostId: string; path: string; isDefault?: boolean };

// Inputs of bb--git as reported by `bb plugin rpc inspect bb--git` (strict, like the real contract).
const sha = z.string().regex(/^[0-9a-f]{4,40}$/);
const commitTarget = z.strictObject({ type: z.literal("commit"), sha });
const gitInputs = {
  files: z.strictObject({
    environmentId: z.string().min(1),
    target: commitTarget,
    ignoreWhitespace: z.boolean(),
  }),
  viewed: z.strictObject({
    environmentId: z.string().min(1),
    target: commitTarget,
    paths: z.array(z.string()).optional(),
  }),
  patches: z.strictObject({ keys: z.array(z.string().min(1)).min(1).max(50) }),
  markViewed: z.strictObject({
    environmentId: z.string().min(1),
    target: commitTarget,
    path: z.string().min(1),
    revision: z.string().min(1),
  }),
  clearViewed: z.strictObject({
    environmentId: z.string().min(1),
    target: commitTarget,
    path: z.string().min(1).optional(),
  }),
};
// bb--git gitPatchKey wire format: [environmentId, target, ignoreWhitespace, path, revision].
const patchKey = z.tuple([z.string(), commitTarget, z.boolean(), z.string(), z.string()]);

export function workflow(change = "change-a", patch: Partial<Workflow> = {}): Workflow {
  return { ...initial(change, [{ projectId: "p1", role: "primary" }], 1), ...patch };
}

export async function createWorld(options: { settings?: Record<string, string | boolean> } = {}) {
  const metadata = new Map<string, Json>();
  const threads: Thread[] = [];
  const projects = new Map<string, Project>([
    ["p1", { name: "Alpha", hostId: "h1", path: "/repo/p1" }],
    ["p2", { name: "Beta", hostId: "h1", path: "/repo/p2" }],
    ["ws", { name: "Workspace", hostId: "h1", path: "/repo/ws" }],
    ["remote", { name: "Remote", hostId: "h2", path: "/srv/remote" }],
  ]);
  const listing = { truncated: false };
  const files = new Map<string, string>(); // `${hostId}:${absolutePath}` → content
  const commits = new Map<string, CommitFile[] | "unavailable">(); // `${environmentId}:${sha}`
  const viewed = new Map<string, { path: string; revision: string }[]>();
  const patches = new Map<string, string>(); // path → patch
  const truncated = new Set<string>(); // commits whose file list bb--git truncates
  const viewedUnavailable = new Set<string>(); // environments whose Viewed marks fail (removed worktree)
  const gitCalls: { method: string; input: unknown }[] = [];
  const homes = new Map([
    ["h1", HOME],
    ["h2", REMOTE_HOME],
  ]);
  // Thread event log for recordedModel: newest last, seq ascending.
  const events = new Map<string, { seq: number; type: string; data: unknown }[]>();
  let sendError: Error | null = null;

  const { bb, harness } = createFakePluginHost({
    pluginId: PLUGIN_ID,
    agentSkillIds: ["fsde-bb-plugin"],
    ...(options.settings && { settings: options.settings }),
  });
  const stub = harness.sdk.stub.bind(harness.sdk) as (path: string, fn: (...args: any[]) => unknown) => void;

  stub("threads.getPluginMetadata", async ({ threadId }: { threadId: string }) =>
    structuredClone(metadata.get(threadId) ?? {}),
  );
  stub(
    "threads.updatePluginMetadata",
    async ({ threadId, set, remove }: { threadId: string; set?: Json; remove?: string[] }) => {
      const next = { ...(metadata.get(threadId) ?? {}), ...structuredClone(set ?? {}) };
      for (const key of remove ?? []) delete next[key];
      metadata.set(threadId, next);
      return next;
    },
  );
  stub("threads.list", async (args: { archived: boolean; offset: number; limit: number }) =>
    threads
      .filter((t) => (t.archivedAt !== undefined) === args.archived)
      .slice(args.offset, args.offset + args.limit)
      .map((t) => ({
        id: t.id,
        projectId: t.projectId,
        archivedAt: t.archivedAt ?? null,
        title: t.title ?? null,
        parentThreadId: null,
      })),
  );
  stub("threads.experimental_listPluginMetadata", async ({ threadIds }: { threadIds: string[] }) => ({
    threads: threadIds
      .filter((id) => metadata.has(id))
      .map((id) => ({ threadId: id, metadata: metadata.get(id) })),
  }));
  stub("threads.spawn", async () => ({ id: "spawned-1" }));
  stub("threads.send", async () => {
    if (sendError) throw sendError;
    return {};
  });
  const projectResponse = (id: string, project: Project) => ({
    id,
    name: project.name,
    sources: [{ hostId: project.hostId, path: project.path, isDefault: project.isDefault ?? true }],
  });
  stub("projects.get", async ({ projectId }: { projectId: string }) => {
    const project = projects.get(projectId);
    if (!project) throw new Error("unknown project " + projectId);
    return projectResponse(projectId, project);
  });
  stub("projects.list", async () => [...projects].map(([id, project]) => projectResponse(id, project)));
  // Like host.list_paths: recursive, paths relative to the root, a fuzzy query that also lets unrelated
  // files through. Here every file under the root is returned, so the plugin must filter itself.
  stub("files.listPaths", async ({ hostId, path }: { hostId: string; path: string }) => {
    const prefix = hostId + ":" + path.replace(/\/$/, "") + "/";
    const paths = [...files.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length))
      .map((relative) => ({
        kind: "file",
        name: relative.split("/").at(-1)!,
        path: relative,
        positions: [],
        rootPath: path,
        score: 1,
      }));
    return { paths, truncated: listing.truncated };
  });
  stub("hosts.directory", async ({ hostId }: { hostId: string }) => {
    const directory = homes.get(hostId);
    if (!directory) throw new Error("unknown host " + hostId);
    return { directory };
  });
  stub(
    "threads.events.list",
    async (args: {
      threadId: string;
      types: string[];
      beforeSeq?: string;
      afterSeq?: string;
      limit: string;
    }) =>
      (events.get(args.threadId) ?? [])
        .filter(
          (e) =>
            args.types.includes(e.type) &&
            (args.beforeSeq === undefined || e.seq < Number(args.beforeSeq)) &&
            (args.afterSeq === undefined || e.seq > Number(args.afterSeq)),
        )
        .reverse()
        .slice(0, Number(args.limit)),
  );
  stub("files.read", async ({ hostId, path }: { hostId: string; path: string }) => {
    const content = files.get(hostId + ":" + path);
    if (content === undefined)
      // What the BB server returns for a missing file (404 with the daemon's ENOENT code).
      throw new BbHttpError({
        status: 404,
        code: "ENOENT",
        message: "no such file",
        body: { code: "ENOENT" },
      });
    return { content, contentEncoding: "utf8" };
  });
  stub(
    "plugins.callRpc",
    async ({ pluginId, method, input }: { pluginId: string; method: string; input: unknown }) => {
      if (pluginId !== "bb--git") throw new Error("unexpected plugin " + pluginId);
      const schema = gitInputs[method as keyof typeof gitInputs];
      if (!schema) throw new Error("unexpected bb--git method " + method);
      const parsed = schema.parse(input) as any;
      gitCalls.push({ method, input });
      if (method === "files") {
        const entry = commits.get(parsed.environmentId + ":" + parsed.target.sha);
        if (!entry || entry === "unavailable")
          return {
            outcome: "unavailable",
            failure: { code: "unknown", workspacePath: "/gone", message: "commit not found" },
          };
        return {
          outcome: "available",
          truncated: truncated.has(parsed.environmentId + ":" + parsed.target.sha),
          shortstat: "",
          mergeBaseRef: null,
          initialPatches: [],
          repos: [{ label: "main", rootPath: "/repo", source: "main", error: null }],
          files: entry.map((f) => ({
            ...f,
            previousPath: null,
            binary: false,
            origin: "tracked",
            loadMode: "auto",
          })),
        };
      }
      if (method === "viewed" && viewedUnavailable.has(parsed.environmentId))
        throw new Error("unknown environment " + parsed.environmentId);
      if (method === "viewed")
        return { files: viewed.get(parsed.environmentId + ":" + parsed.target.sha) ?? [] };
      if (method === "patches") {
        const out: Json = {};
        for (const key of parsed.keys as string[]) {
          const [, , , path] = patchKey.parse(JSON.parse(key));
          out[key] = {
            outcome: "available",
            patch: { path, patch: patches.get(path) ?? "", truncated: false },
          };
        }
        return out;
      }
      return { ok: true };
    },
  );

  await plugin(bb);

  return {
    bb,
    harness,
    metadata,
    threads,
    projects,
    listing,
    files,
    commits,
    viewed,
    patches,
    truncated,
    viewedUnavailable,
    gitCalls,
    events,
    failSend(error: Error | null) {
      sendError = error;
    },
    seed(threadId: string, state: unknown, thread: Partial<Thread> = {}) {
      metadata.set(threadId, structuredClone(state) as Json);
      threads.push({ id: threadId, projectId: "p1", ...thread });
    },
    stored(threadId: string) {
      return metadata.get(threadId) as Workflow | undefined;
    },
    rpc(method: string, input: unknown) {
      return harness.behavior.callRpc(method, input) as Promise<any>;
    },
    async tool(name: string, input: unknown, ctx: { threadId?: string; projectId?: string } = {}) {
      const result = await harness.behavior.callAgentTool(name, input, {
        threadId: "root",
        projectId: "p1",
        ...ctx,
      });
      if (typeof result !== "string") throw new Error("expected a string tool result");
      return JSON.parse(result);
    },
  };
}
export type World = Awaited<ReturnType<typeof createWorld>>;
