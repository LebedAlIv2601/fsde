import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { configScope, rpcContract, type Change } from "./contract";
import { resolveConfig, projectSource } from "./config";
import { archiveSnapshot, stageFileDiff, stageFiles, toggleFileViewed } from "./git";
import { applyUpdate, initial, metadata, update, type Workflow } from "./workflow";

export { rpcContract };

export default function plugin(bb: BbPluginApi) {
  const { sdk } = bb;
  bb.settings.define({
    showThreadHeaderRow: { type: "boolean", label: "Полоса этапов в треде", default: true },
    showThreadContextItem: { type: "boolean", label: "Строка состояния в треде", default: true },
    showNavBadge: { type: "boolean", label: "Счётчик «Ждут меня»", default: true },
  });

  // Serialize read-modify-write operations on one namespace, including snapshot and acceptance.
  const pending = new Map<string, Promise<unknown>>();
  async function edit<T>(threadId: string, operation: () => Promise<T>) {
    const task = (pending.get(threadId) ?? Promise.resolve()).then(operation, operation);
    pending.set(threadId, task);
    try {
      return await task;
    } finally {
      if (pending.get(threadId) === task) pending.delete(threadId);
    }
  }
  const read = (threadId: string) => sdk.threads.getPluginMetadata({ threadId });
  const required = async (threadId: string) => metadata.parse(await read(threadId));
  function changed(threadId: string) {
    bb.rpc.experimental_invalidate(["changes", "thread:" + threadId]);
    bb.realtime.publish("workflow-changed", { threadId });
  }
  for (const event of ["thread.archived", "thread.unarchived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread }) => changed(thread.id));
  }
  async function writeMetadata(threadId: string, data: Workflow, remove: string[] = []) {
    await sdk.threads.updatePluginMetadata({ threadId, set: data, remove });
    changed(threadId);
    return data;
  }

  function save(threadId: string, state: Workflow) {
    const data = metadata.parse(JSON.parse(JSON.stringify(state)));
    // Keep the newest history that fits alongside the authoritative stage records.
    const history = data.events.slice(-128);
    data.events = [];
    let remaining = 256 * 1024 - Buffer.byteLength(JSON.stringify(data));
    if (remaining < 0) throw new Error("Записи этапов превышают лимит BB в 256 КиБ.");
    for (const { commits, artifactPaths, ...event } of history.reverse()) {
      remaining -= Buffer.byteLength(JSON.stringify(event)) + Number(data.events.length > 0);
      if (remaining < 0) break;
      data.events.unshift(event);
    }
    return writeMetadata(threadId, data);
  }

  async function listChanges(projectId?: string) {
    const changes: Change[] = [];
    const limit = 100;
    const recent = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const archived of [false, true]) {
      for (let offset = 0; ; offset += limit) {
        const page = await sdk.threads.list({ hasParent: false, archived, offset, limit });
        if (!page.length) break;
        const threads = archived ? page.filter((thread) => (thread.archivedAt ?? 0) >= recent) : page;
        const batch = threads.length
          ? await sdk.threads.experimental_listPluginMetadata({
              threadIds: threads.map((t) => t.id),
            })
          : { threads: [] };
        const namespaces = new Map(batch.threads.map((row) => [row.threadId, row.metadata]));
        for (const thread of threads) {
          const parsed = metadata.safeParse(namespaces.get(thread.id));
          if (!parsed.success) continue;
          if (
            !projectId ||
            thread.projectId === projectId ||
            parsed.data.repos.some((repo) => repo.projectId === projectId)
          ) {
            changes.push({ threadId: thread.id, projectId: thread.projectId, workflow: parsed.data });
          }
        }
        if (page.length < limit) break;
      }
    }
    return changes;
  }

  bb.rpc.register(rpcContract, {
    recordedModel: async ({ threadId }) => {
      const events = sdk.threads.events;
      const [started] = await events.list({ threadId, types: ["turn/started"], order: "desc", limit: "1" });
      if (!started) return null;
      const [request] = await events.list({
        threadId,
        types: ["client/turn/requested"],
        beforeSeq: String(started.seq),
        order: "desc",
        limit: "1",
      });
      if (request?.type !== "client/turn/requested") return null;
      const { model, reasoningLevel } = request.data.execution;
      const [switchEvent] = await events.list({
        threadId,
        types: ["provider/modelFallback"],
        afterSeq: String(started.seq),
        order: "desc",
        limit: "1",
      });
      const recorded = (
        switchEvent?.type === "provider/modelFallback" ? switchEvent.data.fallbackModel : model
      ).trim();
      return recorded ? { model: recorded, reasoningLevel } : null;
    },
    listChanges: (input) => listChanges(input.projectId),
    threadWorkflow: async ({ threadId }) => metadata.safeParse(await read(threadId)).data ?? null,
    resolveConfig: async (scope) =>
      resolveConfig(sdk, scope, scope.threadId ? await required(scope.threadId) : undefined),
    listProjectBranches: async ({ projectId, query }) => {
      const { hostId } = await projectSource(sdk, projectId);
      const result = await sdk.projects.branches({ projectId, hostId, query });
      return {
        branches: [...new Set([...result.branches, ...result.remoteBranches])],
        defaultBranch: result.defaultWorktreeBaseBranch ?? result.defaultBranch,
        truncated: result.branchesTruncated || result.remoteBranchesTruncated,
      };
    },
    stageFiles: async ({ threadId, stage }) => stageFiles(sdk, await required(threadId), stage),
    stageFileDiff: (input) => stageFileDiff(sdk, input),
    toggleFileViewed: async (input) => {
      const result = await toggleFileViewed(sdk, input);
      bb.rpc.experimental_invalidate(["viewed:" + input.environmentId]);
      return result;
    },
    startChange: async ({ projectId, change, prompt, overrides, workspaceProjectId, baseBranch }) => {
      const { hostId } = await projectSource(sdk, projectId);
      const repos: Workflow["repos"] = [
        { projectId, role: "primary", ...(baseBranch && { branch: baseBranch }) },
      ];
      if (workspaceProjectId && workspaceProjectId !== projectId)
        repos.push({ projectId: workspaceProjectId, role: "workspace" });
      const now = Date.now();
      const state = initial(change, repos, now);
      if (overrides) state.overrides = overrides;
      state.events.push({
        id: crypto.randomUUID(),
        stage: "context",
        kind: "enter",
        at: now,
        round: state.round,
      });
      const thread = await sdk.threads.spawn({
        projectId,
        title: change,
        prompt: "Используй fsde-dev-workflow.\n\n" + prompt,
        environment: {
          type: "host",
          hostId,
          workspace: {
            type: "managed-worktree",
            baseBranch: baseBranch ? { kind: "named", name: baseBranch } : { kind: "default" },
          },
        },
        pluginMetadata: metadata.parse(state),
      });
      changed(thread.id);
      return { threadId: thread.id };
    },
    submitAcceptance: ({ threadId, ...decision }) =>
      edit(threadId, async () => {
        const state = await required(threadId);
        if (state.stage !== "acceptance" || state.status === "done")
          throw new Error("Изменение не находится на приёмке.");
        const previous = structuredClone(state);
        const next = decision.outcome === "full" ? "archive" : (decision.targetStage ?? "implementation");
        if (decision.outcome !== "full" && ["archive", "acceptance"].includes(next))
          throw new Error("Выберите этап продолжения.");
        const now = Date.now();
        applyUpdate(state, { stage: "acceptance", stageStatus: "done", note: decision.note }, now);
        state.events[state.events.length - 1].kind = "acceptance";
        const accepted = {
          outcome: decision.outcome,
          note: decision.note,
          ...(decision.outcome !== "full" && { targetStage: next }),
        };
        state.acceptance = { ...accepted, decidedAt: now };
        applyUpdate(
          state,
          {
            stage: next,
            status: decision.outcome === "rework" ? "rework" : "active",
            stageStatus: decision.outcome === "rework" ? "rework" : "active",
            round: state.round + Number(decision.outcome !== "full"),
          },
          now,
        );
        const message =
          "Решение пользователя по приёмке FSDE: " + JSON.stringify(accepted) + ". Следующий этап: " + next;
        // The resumed orchestrator must see the decision on its first read.
        const saved = await save(threadId, state);
        try {
          await sdk.threads.send({
            threadId,
            mode: "queue-if-active",
            input: [{ type: "text", text: message, mentions: [] }],
          });
        } catch (error) {
          try {
            await writeMetadata(threadId, previous, previous.acceptance ? [] : ["acceptance"]);
          } catch (rollbackError) {
            bb.log.error("Ошибка отката приёмки " + threadId + ": " + String(rollbackError));
          }
          throw error;
        }
        return saved;
      }),
  });

  bb.agents.registerTool({
    name: "fsde_workflow_get",
    description: "Состояние текущего изменения FSDE и эффективный YAML указанного проекта.",
    parameters: configScope.omit({ threadId: true }).partial(),
    async execute(scope, ctx) {
      const raw = await read(ctx.threadId);
      const workflow = Object.keys(raw).length ? metadata.parse(raw) : null;
      const config = scope.projectId
        ? await resolveConfig(sdk, { ...scope, projectId: scope.projectId }, workflow ?? undefined)
        : undefined;
      return JSON.stringify({ workflow, config });
    },
  });
  bb.agents.registerTool({
    name: "fsde_workflow_update",
    description: "Записать этап FSDE. Для первого обновления обычного корневого треда укажите change.",
    parameters: update,
    execute: (input, ctx) =>
      edit(ctx.threadId, async () => {
        const raw = await read(ctx.threadId);
        if (!Object.keys(raw).length && !input.change) throw new Error("Укажите название изменения.");
        const state = Object.keys(raw).length
          ? metadata.parse(raw)
          : initial(input.change!, [{ projectId: ctx.projectId, role: "primary" }], Date.now());
        if (state.status === "done") throw new Error("Изменение архивировано.");
        applyUpdate(state, input, Date.now());
        return JSON.stringify(await save(ctx.threadId, state));
      }),
  });
  bb.agents.registerTool({
    name: "fsde_workflow_archive_snapshot",
    description: "Сохранить файлы этапов перед удалением worktree и завершить изменение.",
    parameters: z.object({}),
    execute: (_, ctx) =>
      edit(ctx.threadId, async () => {
        const state = await required(ctx.threadId);
        if (state.status === "done" && state.archivedFilesSnapshot) return JSON.stringify(state);
        state.archivedFilesSnapshot = await archiveSnapshot(sdk, state);
        applyUpdate(state, { stage: "archive", status: "done", stageStatus: "done" }, Date.now());
        state.events[state.events.length - 1].kind = "archive";
        return JSON.stringify(await save(ctx.threadId, state));
      }),
  });
  bb.agents.configure((context) => {
    if (context.thread.parentThreadId !== null || context.origin?.pluginId === "side-chat")
      return { tools: [], skills: [] };
    const workflow = metadata.safeParse(context.pluginMetadata).data;
    const overrides = workflow?.overrides;
    const hasOverrides =
      overrides?.cross_provider_review !== undefined || Object.keys(overrides?.models ?? {}).length > 0;
    const instructions =
      "Для изменения FSDE получи план моделей и правила через fsde_workflow_get с projectId. Фиксируй этапы, дочерние треды, SHA с environmentId и ранние artifactPaths через fsde_workflow_update. Перед удалением worktree сохрани fsde_workflow_archive_snapshot.";
    return {
      tools: ["fsde_workflow_get", "fsde_workflow_update", "fsde_workflow_archive_snapshot"],
      skills: ["fsde-bb-plugin"],
      instructions:
        instructions +
        (hasOverrides ? "\nСтартовые переопределения (данные JSON): " + JSON.stringify(overrides) : ""),
    };
  });
}
