// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { ComponentType } from "react";
import { afterEach, describe, expect, test } from "vitest";
import type { Change, StageFile } from "../contract";
import { workflow } from "./fake-world";

afterEach(cleanup);

const app = await loadPluginApp(() => import("../app"));
const panel = app.navPanels[0]!;
const header = app.threadHeaderRows[0]!;
const contextItem = app.threadContextItems[0]!;
const headerProps = (threadId: string) => ({ threadId, projectId: "p1", environment: null });
const allSurfaces = { showThreadHeaderRow: true, showThreadContextItem: true, showNavBadge: true };

const project = (id: string, name: string) => ({
  id,
  name,
  isPersonal: false,
  href: "/p/" + id,
  settingsHref: "/p/" + id + "/settings",
});
const sidebarThreads = {
  projects: [project("p1", "Alpha"), project("p2", "Beta"), project("ws", "Workspace")],
};

function change(threadId: string, projectId: string, patch: Parameters<typeof workflow>[1] = {}): Change {
  return { threadId, projectId, workflow: workflow(threadId, patch) };
}
const changes: Change[] = [
  change("only-p1", "p1", { stage: "implementation" }),
  change("only-p2", "p2", {
    stage: "review",
    status: "waiting_user",
    repos: [{ projectId: "p2", role: "primary" }],
  }),
  change("multi", "ws", {
    stage: "checks",
    repos: [
      { projectId: "ws", role: "workspace" },
      { projectId: "p1", role: "primary" },
      { projectId: "p2", role: "repo" },
    ],
  }),
];

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("Пульт: фильтр канбана по проектам", () => {
  test("Сайдбар считает изменения проекта с учётом multi-repo repos[]", async () => {
    // Given
    const Sidebar = panel.experimental_sidebar!;

    // When
    const slot = renderSlot(
      { component: Sidebar },
      { subPath: "" },
      {
        rpc: { listChanges: () => changes },
        sidebarThreads,
      },
    );

    // Then
    const count = (label: string) =>
      slot.getByRole("button", { name: new RegExp("^" + label) }).querySelector("small")!.textContent;
    await waitFor(() => expect(count("Все проекты")).toBe("3"));
    expect(count("Ждут меня")).toBe("1");
    expect(count("Alpha")).toBe("2");
    expect(count("Beta")).toBe("2");
    expect(count("Workspace")).toBe("1");
  });

  test("Выбор проекта в сайдбаре открывает его маршрут Пульта", async () => {
    const slot = renderSlot(
      { component: panel.experimental_sidebar! },
      { subPath: "" },
      {
        rpc: { listChanges: () => changes },
        sidebarThreads,
      },
    );
    fireEvent.click(await slot.findByRole("button", { name: /^Beta/ }));
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "pult",
      options: { subPath: "project/p2" },
    });
  });

  test("Доска проекта запрашивает изменения этого проекта и раскладывает их по колонкам", async () => {
    // Given
    const forProject = (raw: unknown) => {
      const input = raw as { projectId?: string };
      return changes.filter(
        (c) =>
          !input.projectId ||
          c.projectId === input.projectId ||
          c.workflow.repos.some((r) => r.projectId === input.projectId),
      );
    };

    // When
    const slot = renderSlot(
      { component: panel.component as ComponentType<{ subPath: string }> },
      { subPath: "project/p2" },
      {
        rpc: { listChanges: forProject },
        sidebarThreads,
      },
    );

    // Then
    await slot.findByText("only-p2");
    expect(
      slot.inspection.rpcCalls.filter((c) => c.method === "listChanges").map((c) => c.input),
    ).toContainEqual({
      projectId: "p2",
    });
    const column = (name: string) => within(slot.getByRole("heading", { name }).closest("section")!);
    expect(column("Ревью").getByText("only-p2")).toBeTruthy();
    expect(column("Проверки").getByText("multi")).toBeTruthy();
    expect(slot.queryByText("only-p1")).toBeNull();
    expect(slot.getByRole("heading", { level: 1 }).textContent).toBe("Beta");
  });

  test("«Ждут меня» показывает только waiting_user и rework", async () => {
    const slot = renderSlot(
      { component: panel.component as ComponentType<{ subPath: string }> },
      { subPath: "waiting" },
      {
        rpc: {
          listChanges: () => [...changes, change("rw", "p1", { stage: "implementation", status: "rework" })],
        },
        sidebarThreads,
      },
    );
    await slot.findByText("only-p2");
    expect(slot.getByText("rw")).toBeTruthy();
    expect(slot.queryByText("only-p1")).toBeNull();
    expect(slot.queryByText("multi")).toBeNull();
  });
});

describe("Пульт: файлы выбранного этапа", () => {
  const commit = { sha: "aaaa1111bbbb", environmentId: "env-1" };
  const implementationFiles: StageFile[] = [
    {
      path: "src/a.ts",
      status: "added",
      additions: 5,
      deletions: 0,
      revision: "ra",
      viewed: true,
      origin: "commit",
      commit,
    },
    {
      path: "src/b.ts",
      status: "modified",
      additions: 2,
      deletions: 3,
      revision: "rb",
      viewed: false,
      origin: "commit",
      commit,
    },
    { path: "notes.md", status: "artifact", origin: "artifact" },
  ];
  const card = change("card", "p1", { stage: "review" });

  function renderCard() {
    return renderSlot(
      { component: panel.component as ComponentType<{ subPath: string }> },
      { subPath: "change/card" },
      {
        rpc: {
          listChanges: () => [card],
          stageFiles: (input: unknown): StageFile[] =>
            (input as { stage: string }).stage === "implementation"
              ? implementationFiles
              : (input as { stage: string }).stage === "requirements"
                ? [{ path: "changes/x/business-requirements.md", status: "artifact", origin: "artifact" }]
                : [],
          stageFileDiff: () => ({ patch: "@@ -1 +1 @@\n-a\n+b\n", truncated: false }),
          toggleFileViewed: () => ({ ok: true as const }),
        },
        sidebarThreads,
      },
    );
  }

  test("Клик по этапу показывает его файлы со статусом, счётчиками и артефактами", async () => {
    // Given
    const slot = renderCard();
    const stages = within(await slot.findByRole("navigation", { name: "Этапы" }));

    // When
    fireEvent.click(stages.getByRole("button", { name: /^Реализация/ }));

    // Then
    const a = await slot.findByRole("button", { name: /src\/a\.ts/ });
    expect(a.textContent).toContain("Added");
    expect(a.textContent).toContain("aaaa1111");
    expect(a.textContent).toContain("+5 / −0");
    expect(a.textContent).toContain("✓");
    const b = slot.getByRole("button", { name: /src\/b\.ts/ });
    expect(b.textContent).toContain("Modified");
    expect(b.textContent).not.toContain("✓");
    expect(slot.getByRole("button", { name: /notes\.md/ }).textContent).toContain("Артефакт");
    expect(slot.inspection.rpcCalls).toContainEqual(
      expect.objectContaining({ method: "stageFiles", input: { threadId: "card", stage: "implementation" } }),
    );
  });

  test("Ранний этап показывает artifactPaths, пустой этап — подсказку", async () => {
    // Given
    const slot = renderCard();
    const stages = within(await slot.findByRole("navigation", { name: "Этапы" }));

    // When
    fireEvent.click(stages.getByRole("button", { name: /^Требования/ }));

    // Then
    expect(await slot.findByText("changes/x/business-requirements.md")).toBeTruthy();

    // When
    fireEvent.click(stages.getByRole("button", { name: /^Ревью/ }));

    // Then
    expect(await slot.findByText("Файлы этапа пока не зафиксированы.")).toBeTruthy();
  });

  test("Клик по файлу коммита запрашивает его дифф, чекбокс Viewed вызывает toggleFileViewed", async () => {
    // Given
    const slot = renderCard();
    fireEvent.click(
      within(await slot.findByRole("navigation", { name: "Этапы" })).getByRole("button", {
        name: /^Реализация/,
      }),
    );

    // When
    fireEvent.click(await slot.findByRole("button", { name: /src\/b\.ts/ }));
    fireEvent.click(await slot.findByRole("checkbox"));

    // Then
    await waitFor(() =>
      expect(slot.inspection.rpcCalls).toContainEqual(
        expect.objectContaining({
          method: "toggleFileViewed",
          input: {
            environmentId: "env-1",
            sha: "aaaa1111bbbb",
            path: "src/b.ts",
            revision: "rb",
            viewed: true,
          },
        }),
      ),
    );
    expect(slot.inspection.rpcCalls).toContainEqual(
      expect.objectContaining({
        method: "stageFileDiff",
        input: { environmentId: "env-1", sha: "aaaa1111bbbb", path: "src/b.ts", revision: "rb" },
      }),
    );
  });
});

describe("In-thread слоты на обычных тредах", () => {
  const Summary = contextItem.banner!.summary as ComponentType<{ threadId: string }>;
  const useVisible = contextItem.banner!.useVisible as (props: { threadId: string }) => boolean;
  function Visible({ threadId }: { threadId: string }) {
    return <output>{String(useVisible({ threadId }))}</output>;
  }

  test.each([
    ["нет метаданных плагина", () => null],
    [
      "RPC вернул ошибку (повреждённые метаданные)",
      () => {
        throw new Error("invalid metadata");
      },
    ],
  ])("%s: threadHeaderRow и threadContextItem рендерят строго null", async (_name, threadWorkflow) => {
    // Given
    const options = { rpc: { threadWorkflow }, settings: allSurfaces, context: { threadId: "plain" } };

    // When
    const headerSlot = renderSlot(header, headerProps("plain"), options);
    const summarySlot = renderSlot({ component: Summary }, { threadId: "plain" }, options);
    const visibleSlot = renderSlot({ component: Visible }, { threadId: "plain" }, options);
    await waitFor(() => expect(headerSlot.inspection.rpcCalls.length).toBeGreaterThan(0));
    await settle();

    // Then
    expect(headerSlot.container.innerHTML).toBe("");
    expect(summarySlot.container.innerHTML).toBe("");
    expect(visibleSlot.container.textContent).toBe("false");
  });

  test("Отключённые в настройках поверхности не делают запросов и рендерят null даже для изменения", async () => {
    // Given
    const options = {
      rpc: { threadWorkflow: () => workflow("c") },
      settings: { ...allSurfaces, showThreadHeaderRow: false, showThreadContextItem: false },
    };

    // When
    const headerSlot = renderSlot(header, headerProps("root"), options);
    const summarySlot = renderSlot({ component: Summary }, { threadId: "root" }, options);
    await settle();

    // Then
    expect(headerSlot.container.innerHTML).toBe("");
    expect(summarySlot.container.innerHTML).toBe("");
    expect(headerSlot.inspection.rpcCalls).toEqual([]);
    expect(summarySlot.inspection.rpcCalls).toEqual([]);
  });

  test("Для корневого треда изменения показываются полоса этапов и строка статуса с переходом в Пульт", async () => {
    // Given
    const state = workflow("feature-z", { stage: "checks", round: 2 });
    const options = { rpc: { threadWorkflow: () => state }, settings: allSurfaces };

    // When
    const headerSlot = renderSlot(header, headerProps("root"), options);
    const summarySlot = renderSlot({ component: Summary }, { threadId: "root" }, options);

    // Then
    expect((await headerSlot.findByText("Проверки")).getAttribute("aria-current")).toBe("step");
    expect(headerSlot.getByText("↻2")).toBeTruthy();
    fireEvent.click(await summarySlot.findByRole("button", { name: /feature-z · Проверки/ }));
    expect(summarySlot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "pult",
      options: { subPath: "change/root" },
    });
  });
});
