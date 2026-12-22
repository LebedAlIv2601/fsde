// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot, type RenderedSlot } from "@get-bb/plugin-sdk/testing/app";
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

const choice = (id: string, name: string) => ({
  id,
  projectId: id,
  name,
  hostId: "h1",
  repos: [{ projectId: id, name, role: "primary" as const, hostId: "h1", path: "/repo/" + id }],
});
const projectChoices = [choice("p1", "Alpha"), choice("p2", "Beta"), choice("ws", "Workspace")];
const discovered = { listProjects: () => projectChoices };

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
    stage: "implementation",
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
        rpc: { ...discovered, listChanges: () => changes },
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
        rpc: { ...discovered, listChanges: () => changes },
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
        rpc: { ...discovered, listChanges: forProject },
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
    const board = within(slot.getByRole("heading", { name: "Подготовка" }).closest(".fs-board")!);
    const column = (name: string) => within(board.getByRole("heading", { name }).closest("section")!);
    expect(board.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
      "Подготовка",
      "Реализация",
      "Ревью",
      "Приёмка",
      "Завершено",
    ]);
    expect(column("Ревью").getByText("only-p2")).toBeTruthy();
    expect(column("Реализация").getByText("multi")).toBeTruthy();
    expect(slot.queryByText("only-p1")).toBeNull();
    expect(slot.getByRole("heading", { level: 1 }).textContent).toBe("Beta");
  });

  test("«Ждут меня» показывает только waiting_user и rework", async () => {
    const slot = renderSlot(
      { component: panel.component as ComponentType<{ subPath: string }> },
      { subPath: "waiting" },
      {
        rpc: {
          ...discovered,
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
          ...discovered,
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
    const state = workflow("feature-z", { stage: "implementation", round: 2 });
    const options = { rpc: { threadWorkflow: () => state }, settings: allSurfaces };

    // When
    const headerSlot = renderSlot(header, headerProps("root"), options);
    const summarySlot = renderSlot({ component: Summary }, { threadId: "root" }, options);

    // Then
    expect((await headerSlot.findByText("Реализация")).getAttribute("aria-current")).toBe("step");
    expect(headerSlot.getByText("↻2")).toBeTruthy();
    fireEvent.click(await summarySlot.findByRole("button", { name: /feature-z · Реализация/ }));
    expect(summarySlot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "pult",
      options: { subPath: "change/root" },
    });
  });
});

const Pult = panel.component as ComponentType<{ subPath: string }>;
const config = {
  models: { "implement.standard": ["model-a/high"], "review.standard": ["model-r"] },
  cross_provider_review: true,
  rules: ["user-rule", "project-rule"],
  sources: {
    "implement.standard": "project",
    "implement.complex": "default",
    "review.standard": "user",
    "spike.standard": "default",
    "spike.complex": "default",
    cross_provider_review: "override",
    rules: "project",
  },
  layers: [
    { source: "default", present: true, models: {}, rules: [] },
    {
      source: "user",
      path: "/home/u/.config/fsde/dev-workflow.yaml",
      present: true,
      models: {},
      rules: ["user-rule"],
    },
    {
      source: "project",
      path: "/repo/.fsde/dev-workflow.yaml",
      present: true,
      models: {},
      rules: ["project-rule"],
    },
  ],
};
const thread = (id: string, projectId: string) =>
  ({ status: "ready", thread: { id, projectId, providerId: "prov", status: "idle" } }) as never;
const tabs = (card: HTMLElement) => within(card.querySelector<HTMLElement>(".fs-tabs")!);

describe("Карточка изменения: вкладки", () => {
  const card = change("card", "p1", { stage: "acceptance", status: "waiting_user" });
  card.workflow.stages.implementation = {
    status: "done",
    childThreadId: "child",
    commits: [],
    artifactPaths: [],
    updatedAt: 1,
  };
  function renderCard(state: Change = card) {
    return renderSlot(
      { component: Pult },
      { subPath: "change/card" },
      {
        rpc: {
          ...discovered,
          listChanges: () => [state],
          stageFiles: () => [],
          resolveConfig: () => config,
          recordedModel: () => ({ model: "model-a", reasoningLevel: "high" }),
          submitAcceptance: () => state.workflow,
        },
        sidebarThreads,
        threads: { child: thread("child", "p1") },
      },
    );
  }

  test("«Модели» показывает план из каскада и факт дочернего треда с отметкой «по плану»", async () => {
    // Given
    const slot = renderCard();

    // When
    fireEvent.click(tabs(await slot.findByRole("article")).getByRole("button", { name: "Модели" }));

    // Then
    const row = (await slot.findByRole("cell", { name: "Реализация" })).closest("tr")!;
    expect(row.textContent).toContain("standard · model-a/high");
    await waitFor(() => expect(row.textContent).toContain("prov · model-a/high · по плану"));
    expect(slot.inspection.rpcCalls).toContainEqual(
      expect.objectContaining({ method: "resolveConfig", input: { projectId: "p1", threadId: "card" } }),
    );
  });

  test("«Настройки» показывает инспектор: значение и источник каждого ключа, rules по слоям", async () => {
    // Given
    const slot = renderCard();

    // When
    fireEvent.click(tabs(await slot.findByRole("article")).getByRole("button", { name: "Настройки" }));

    // Then
    const cells = async (key: string) =>
      Array.from(
        (await slot.findByRole("cell", { name: key })).closest("tr")!.querySelectorAll("td"),
        (td) => td.textContent,
      );
    expect(await cells("implement.standard")).toEqual(["implement.standard", "model-a/high", "project"]);
    expect(await cells("review.standard")).toEqual(["review.standard", "model-r", "user"]);
    expect(await cells("cross_provider_review")).toEqual(["cross_provider_review", "Да", "override"]);
    const rules = slot.getAllByRole("cell", { name: "rules" }).map((td) => td.closest("tr")!.textContent);
    expect(rules).toEqual(["rulesuser-ruleuser", "rulesproject-ruleproject"]);
  });

  test("«Приёмка» отправляет решение о доработке с выбранным этапом", async () => {
    // Given
    const slot = renderCard();
    fireEvent.click(tabs(await slot.findByRole("article")).getByRole("button", { name: "Приёмка" }));

    // When
    fireEvent.change(slot.getByRole("combobox", { name: /^Решение/ }), { target: { value: "rework" } });
    fireEvent.change(slot.getByRole("combobox", { name: /^Продолжить с этапа/ }), {
      target: { value: "review" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Передать решение" }));

    // Then
    await waitFor(() =>
      expect(slot.inspection.rpcCalls).toContainEqual(
        expect.objectContaining({
          method: "submitAcceptance",
          input: { threadId: "card", outcome: "rework", targetStage: "review" },
        }),
      ),
    );
  });

  test("«Приёмка» не показывает форму для завершённого изменения", async () => {
    const done = change("card", "p1", { stage: "acceptance", status: "done" });
    const slot = renderCard(done);
    fireEvent.click(tabs(await slot.findByRole("article")).getByRole("button", { name: "Приёмка" }));
    expect(slot.queryByRole("button", { name: "Передать решение" })).toBeNull();
    expect(slot.getByText("Решение можно принять на этапе приёмки.")).toBeTruthy();
  });
});

describe("Карточка вне текущей выборки (LinkedChange)", () => {
  test("Ссылка на тред изменения, которого нет в списке, открывает его карточку", async () => {
    // When
    const slot = renderSlot(
      { component: Pult },
      { subPath: "change/linked" },
      {
        rpc: {
          ...discovered,
          listChanges: () => [],
          threadWorkflow: () => workflow("linked-change"),
          stageFiles: () => [],
        },
        sidebarThreads,
        threads: { linked: thread("linked", "p2") },
      },
    );

    // Then
    expect(await slot.findByRole("heading", { name: "linked-change" })).toBeTruthy();
    expect(slot.inspection.rpcCalls).toContainEqual(
      expect.objectContaining({ method: "threadWorkflow", input: { threadId: "linked" } }),
    );
  });

  test("Неизвестный тред — сообщение о недоступной карточке", async () => {
    const slot = renderSlot(
      { component: Pult },
      { subPath: "change/ghost" },
      {
        rpc: { ...discovered, listChanges: () => [], threadWorkflow: () => null },
        sidebarThreads,
      },
    );
    expect(await slot.findByText("Карточка изменения недоступна.")).toBeTruthy();
  });

  test("В выборке проекта отсутствующая карточка не подгружается отдельно", async () => {
    const slot = renderSlot(
      { component: Pult },
      { subPath: "project/p1/change/ghost" },
      {
        rpc: { ...discovered, listChanges: () => [] },
        sidebarThreads,
      },
    );
    expect(await slot.findByText("Изменение отсутствует в этой выборке.")).toBeTruthy();
    expect(slot.inspection.rpcCalls.map((c) => c.method)).not.toContain("threadWorkflow");
  });
});

describe("Бейдж навигации", () => {
  const useBadge = panel.experimental_useBadge!;
  function Badge() {
    return <output>{JSON.stringify(useBadge())}</output>;
  }

  test("Считает изменения со статусом waiting_user и rework", async () => {
    const slot = renderSlot(
      { component: Badge },
      {},
      {
        rpc: { ...discovered, listChanges: () => [...changes, change("rw", "p1", { status: "rework" })] },
        settings: allSurfaces,
      },
    );
    await waitFor(() =>
      expect(JSON.parse(slot.container.textContent!)).toEqual({ count: 2, label: "Ждут решения: 2" }),
    );
  });

  test("Нет ожидающих — null; выключенный бейдж не делает запросов", async () => {
    const empty = renderSlot(
      { component: Badge },
      {},
      {
        rpc: { ...discovered, listChanges: () => [changes[0]] },
        settings: allSurfaces,
      },
    );
    await waitFor(() => expect(empty.inspection.rpcCalls.length).toBe(1));
    await settle();
    expect(empty.container.textContent).toBe("null");
    cleanup();

    const off = renderSlot(
      { component: Badge },
      {},
      {
        rpc: { ...discovered, listChanges: () => changes },
        settings: { ...allSurfaces, showNavBadge: false },
      },
    );
    await settle();
    expect(off.container.textContent).toBe("null");
    expect(off.inspection.rpcCalls).toEqual([]);
  });
});

describe("Дифф файла: сброс состояния при переключении", () => {
  test("Ошибка Viewed одного файла не переносится на другой файл", async () => {
    // Given
    const commit = { sha: "aaaa1111", environmentId: "env-1" };
    const files: StageFile[] = [
      { path: "a.ts", status: "added", revision: "ra", viewed: false, origin: "commit", commit },
      { path: "b.ts", status: "added", revision: "rb", viewed: false, origin: "commit", commit },
    ];
    const slot = renderSlot(
      { component: Pult },
      { subPath: "change/card" },
      {
        rpc: {
          ...discovered,
          listChanges: () => [change("card", "p1", { stage: "implementation" })],
          stageFiles: () => files,
          stageFileDiff: () => ({ patch: "", truncated: false }),
          toggleFileViewed: () => {
            throw new Error("viewed failed");
          },
        },
        sidebarThreads,
      },
    );
    fireEvent.click(await slot.findByRole("button", { name: /a\.ts/ }));
    fireEvent.click(await slot.findByRole("checkbox"));
    expect(await slot.findByText("viewed failed")).toBeTruthy();

    // When
    fireEvent.click(slot.getByRole("button", { name: /b\.ts/ }));

    // Then
    await slot.findByText("b.ts", { selector: "b" });
    expect(slot.queryByText("viewed failed")).toBeNull();
  });
});

describe("Роутер Пульта", () => {
  test.each(["%E0%A4%A", "project/%", "change/%zz"])(
    "Битая %%-последовательность %s не роняет Пульт",
    async (subPath) => {
      // When
      const slot = renderSlot(
        { component: Pult },
        { subPath },
        { rpc: { ...discovered, listChanges: () => changes }, sidebarThreads },
      );
      const sidebar = renderSlot(
        { component: panel.experimental_sidebar! },
        { subPath },
        {
          rpc: { ...discovered, listChanges: () => changes },
          sidebarThreads,
        },
      );

      // Then
      expect(await slot.findByRole("heading", { level: 1, name: "Изменения" })).toBeTruthy();
      expect(await slot.findByText("only-p1")).toBeTruthy();
      expect(sidebar.getByRole("button", { name: /^Все проекты/ }).getAttribute("aria-pressed")).toBe("true");
    },
  );
});

const catalogChoices = [
  {
    id: "shop",
    catalogProject: "shop",
    name: "Shop",
    projectId: "ws",
    hostId: "h1",
    repos: [
      { role: "primary" as const, path: "/local/app", hostId: "h1" },
      { role: "workspace" as const, projectId: "ws", path: "/repo/ws", hostId: "h1" },
    ],
  },
  {
    id: "local",
    catalogProject: "local",
    name: "Local",
    hostId: "h1",
    repos: [{ role: "primary" as const, path: "/local/only", hostId: "h1" }],
  },
];

describe("Форма «+ Новое»", () => {
  const rpc = {
    ...discovered,
    listChanges: () => [],
    listProjectBranches: () => ({ branches: ["main", "feature"], defaultBranch: "main", truncated: false }),
    resolveConfig: () => config,
    startChange: () => ({ threadId: "new-thread" }),
  };
  const picker = (slot: RenderedSlot, profile: string) => within(slot.getByRole("group", { name: profile }));
  async function choose(slot: RenderedSlot, profile: string, model: string, reasoning: string) {
    const p = picker(slot, profile);
    fireEvent.click(p.getByRole("button", { name: "Переопределить" }));
    fireEvent.change(p.getByRole("textbox", { name: "Model" }), { target: { value: model } });
    fireEvent.change(p.getByRole("textbox", { name: "Reasoning level" }), { target: { value: reasoning } });
    fireEvent.click(p.getByRole("button", { name: "Apply execution selection" }));
  }
  async function submit(slot: RenderedSlot) {
    const button = slot.getByRole("button", { name: "Создать изменение" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(slot.inspection.rpcCalls.map((c) => c.method)).toContain("startChange"));
    return slot.inspection.rpcCalls.find((c) => c.method === "startChange")!.input;
  }

  test("Нет полей «Название изменения» и «Workspace»; ветка по умолчанию не дублируется", async () => {
    // When
    const slot = renderSlot({ component: Pult }, { subPath: "new/p2" }, { rpc, sidebarThreads });

    // Then
    const select = await slot.findByRole("combobox", { name: /^Базовая ветка/ });
    await waitFor(() =>
      expect(
        within(select)
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toEqual(["main", "feature"]),
    );
    expect(slot.queryByRole("textbox", { name: /Название изменения/ })).toBeNull();
    expect(slot.queryByRole("combobox", { name: /^Workspace/ })).toBeNull();
  });

  test("Непереопределённый профиль показывает наследуемую модель с источником или «Модель среды»", async () => {
    // When
    const slot = renderSlot({ component: Pult }, { subPath: "new/p2" }, { rpc, sidebarThreads });

    // Then
    await waitFor(() =>
      expect(picker(slot, "implement.standard").getByText("model-a/high · project")).toBeTruthy(),
    );
    expect(picker(slot, "review.standard").getByText("model-r · user")).toBeTruthy();
    expect(picker(slot, "spike.standard").getByText("Модель среды")).toBeTruthy();
    expect(slot.queryAllByTestId("bb-provider-model-picker")).toEqual([]);
    expect(slot.getAllByRole("button", { name: "Переопределить" })).toHaveLength(5);
  });

  test("«Переопределить» открывает ProviderModelPicker на хосте проекта, «×» возвращает наследование", async () => {
    // Given
    const slot = renderSlot({ component: Pult }, { subPath: "new/p2" }, { rpc, sidebarThreads });
    fireEvent.change(await slot.findByRole("textbox", { name: /Задача оркестратору/ }), {
      target: { value: "Сделай Q" },
    });
    await waitFor(() => expect(picker(slot, "review.standard").getByText("model-r · user")).toBeTruthy());

    // When
    await choose(slot, "implement.standard", "model-x", "high");
    await choose(slot, "review.standard", "model-r2", "low");
    const review = picker(slot, "review.standard");
    expect(review.getByTestId("bb-provider-model-picker").dataset).toMatchObject({
      routingKind: "host",
      routingId: "h1",
    });
    expect(review.queryByText("model-r · user")).toBeNull();
    fireEvent.click(review.getByRole("button", { name: "Сбросить review.standard и наследовать модель" }));
    fireEvent.change(slot.getByRole("combobox", { name: /^Ревью другим провайдером/ }), {
      target: { value: "no" },
    });
    const input = await submit(slot);

    // Then
    expect(review.getByText("model-r · user")).toBeTruthy();
    expect(review.queryByTestId("bb-provider-model-picker")).toBeNull();
    expect(input).toEqual({
      projectId: "p2",
      prompt: "Сделай Q",
      baseBranch: "main",
      overrides: { cross_provider_review: false, models: { "implement.standard": ["model-x/high"] } },
    });
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "pult",
      options: { subPath: "change/new-thread" },
    });
  });

  test("Открытый, но не выбранный picker не создаёт override", async () => {
    const slot = renderSlot({ component: Pult }, { subPath: "new/p1" }, { rpc, sidebarThreads });
    fireEvent.change(await slot.findByRole("textbox", { name: /Задача оркестратору/ }), {
      target: { value: "p" },
    });
    fireEvent.click(picker(slot, "spike.standard").getByRole("button", { name: "Переопределить" }));
    expect(picker(slot, "spike.standard").getByTestId("bb-provider-model-picker")).toBeTruthy();
    expect(await submit(slot)).toEqual({ projectId: "p1", prompt: "p", baseBranch: "main" });
  });

  test("Без выбранных моделей overrides не отправляются, выбранная ветка уходит как есть", async () => {
    const slot = renderSlot({ component: Pult }, { subPath: "new/p1" }, { rpc, sidebarThreads });
    fireEvent.change(await slot.findByRole("textbox", { name: /Задача оркестратору/ }), {
      target: { value: "p" },
    });
    const branch = slot.getByRole("combobox", { name: /^Базовая ветка/ });
    await within(branch).findByRole("option", { name: "feature" });
    fireEvent.change(branch, { target: { value: "feature" } });
    expect(await submit(slot)).toEqual({ projectId: "p1", prompt: "p", baseBranch: "feature" });
  });

  test("Неизвестный проект в маршруте заменяется первым доступным", async () => {
    const slot = renderSlot({ component: Pult }, { subPath: "new/zzz" }, { rpc, sidebarThreads });
    await waitFor(() =>
      expect((slot.getByRole("combobox", { name: /^Проект/ }) as HTMLSelectElement).value).toBe("p1"),
    );
    await waitFor(() =>
      expect(
        slot.inspection.rpcCalls.filter((c) => c.method === "listProjectBranches").map((c) => c.input),
      ).toEqual([{ projectId: "p1", hostId: "h1" }]),
    );
  });

  test("Каталожный проект без BB: нет выбора ветки, без оркестратора запуск заблокирован", async () => {
    // When
    const slot = renderSlot(
      { component: Pult },
      { subPath: "new/local" },
      {
        rpc: { ...rpc, listProjects: () => catalogChoices },
        settings: { orchestratorProjectId: "" },
      },
    );
    fireEvent.change(await slot.findByRole("textbox", { name: /Задача оркестратору/ }), {
      target: { value: "p" },
    });
    await settle();

    // Then
    expect(slot.queryByRole("combobox", { name: /^Базовая ветка/ })).toBeNull();
    expect(slot.getByText(/Выберите проект-оркестратор в настройках/)).toBeTruthy();
    expect((slot.getByRole("button", { name: "Создать изменение" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(slot.inspection.rpcCalls.map((c) => c.method)).not.toContain("listProjectBranches");
    expect(slot.inspection.rpcCalls.find((c) => c.method === "resolveConfig")!.input).toEqual({
      catalogProject: "local",
    });
  });

  test("Каталожный проект без BB с оркестратором отправляет catalogProject", async () => {
    const slot = renderSlot(
      { component: Pult },
      { subPath: "new/local" },
      {
        rpc: { ...rpc, listProjects: () => catalogChoices },
        settings: { orchestratorProjectId: "orch" },
      },
    );
    fireEvent.change(await slot.findByRole("textbox", { name: /Задача оркестратору/ }), {
      target: { value: "p" },
    });
    expect(await submit(slot)).toEqual({ catalogProject: "local", prompt: "p" });
  });
});

describe("Пульт в режиме каталога", () => {
  const catalogChanges: Change[] = [
    { ...change("c-shop", "ws", { catalogProject: "shop" }), title: "Корзина" },
    change("c-other", "p1"),
  ];

  test("Сайдбар показывает проекты каталога и считает изменения по catalogProject", async () => {
    // When
    const slot = renderSlot(
      { component: panel.experimental_sidebar! },
      { subPath: "" },
      {
        rpc: { listProjects: () => catalogChoices, listChanges: () => catalogChanges },
      },
    );

    // Then
    const shop = await slot.findByRole("button", { name: /^Shop/ });
    await waitFor(() => expect(shop.querySelector("small")!.textContent).toBe("1"));
    expect(slot.getByRole("button", { name: /^Local/ }).querySelector("small")!.textContent).toBe("0");
    fireEvent.click(shop);
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "pult",
      options: { subPath: "catalog/shop" },
    });
  });

  test("Доска проекта каталога запрашивает изменения по catalogProject и показывает заголовок треда", async () => {
    // When
    const slot = renderSlot(
      { component: Pult },
      { subPath: "catalog/shop" },
      {
        rpc: { listProjects: () => catalogChoices, listChanges: () => [catalogChanges[0]] },
      },
    );

    // Then
    expect(await slot.findByText("Корзина")).toBeTruthy();
    expect(slot.getByRole("heading", { level: 1 }).textContent).toBe("Shop");
    expect(slot.inspection.rpcCalls.find((c) => c.method === "listChanges")!.input).toEqual({
      catalogProject: "shop",
    });
    expect(slot.getByRole("button", { name: /Корзина/ }).textContent).toContain("Shop");
  });
});

describe("Заголовок изменения", () => {
  const untitled = (): Change => {
    const row = change("t1", "p1");
    delete row.workflow.change;
    return row;
  };

  test("Живой заголовок треда BB важнее сохранённого; без заголовков — «Новое изменение»", async () => {
    const slot = renderSlot(
      { component: Pult },
      { subPath: "" },
      {
        rpc: {
          ...discovered,
          listChanges: () => [
            { ...untitled(), title: "Старый" },
            { ...untitled(), threadId: "t2", title: null },
          ],
        },
        threads: {
          t1: { status: "ready", thread: { id: "t1", projectId: "p1", title: "Авто-заголовок BB" } } as never,
        },
      },
    );
    expect(await slot.findByText("Авто-заголовок BB")).toBeTruthy();
    expect(slot.queryByText("Старый")).toBeNull();
    expect(slot.getByText("Новое изменение")).toBeTruthy();
  });

  test("Строка контекста треда показывает заголовок треда вместо change", async () => {
    const Summary = contextItem.banner!.summary as ComponentType<{ threadId: string }>;
    const slot = renderSlot(
      { component: Summary },
      { threadId: "t1" },
      {
        rpc: { threadWorkflow: () => untitled().workflow },
        settings: allSurfaces,
        threads: { t1: { status: "ready", thread: { id: "t1", projectId: "p1", title: "Авто" } } as never },
      },
    );
    expect((await slot.findByRole("button")).textContent).toContain("Авто · Контекст");
  });
});

describe("Экран настроек Пульта", () => {
  const settingsData = (patch: object = {}) => ({
    orchestratorProjectId: "",
    projectDiscoveryMode: "bb",
    catalogProjectId: "",
    projectWorkspaces: { p1: "ws" },
    showThreadHeaderRow: true,
    showThreadContextItem: true,
    showNavBadge: true,
    projects: [
      { id: "p1", name: "Alpha" },
      { id: "p2", name: "Beta" },
      { id: "ws", name: "Workspace" },
    ],
    ...patch,
  });
  const saves = (slot: RenderedSlot) =>
    slot.inspection.rpcCalls.filter((c) => c.method === "saveSettings").map((c) => c.input);

  test("Раздел в настройках BB — ссылка в Пульт и справка по YAML без дубля полей", async () => {
    // When
    const slot = renderSlot(app.settingsSections[0]!, {} as never, {
      rpc: { getSettings: () => settingsData() },
    });

    // Then
    expect(slot.getByText("~/.config/fsde/dev-workflow.yaml")).toBeTruthy();
    expect(slot.queryAllByRole("combobox")).toEqual([]);
    expect(slot.queryAllByRole("checkbox")).toEqual([]);
    fireEvent.click(slot.getByRole("button", { name: "Открыть настройки в Пульте" }));
    expect(slot.inspection.navigateCalls).toEqual([
      { method: "toPluginPanel", path: "pult", options: { subPath: "settings" } },
    ]);
    await settle();
    expect(slot.inspection.rpcCalls).toEqual([]);
  });

  test("Маршрут settings открывает настройки без запроса проектов и изменений", async () => {
    const slot = renderSlot(
      { component: Pult },
      { subPath: "settings" },
      {
        rpc: { getSettings: () => settingsData() },
      },
    );
    expect(await slot.findByRole("heading", { name: "Настройки Пульта" })).toBeTruthy();
    await slot.findByRole("combobox", { name: /^Проект оркестратора/ });
    expect(slot.inspection.rpcCalls.map((c) => c.method)).toEqual(["getSettings"]);
  });

  test("Кнопка ⚙ на доске ведёт в настройки", async () => {
    const slot = renderSlot(
      { component: Pult },
      { subPath: "" },
      { rpc: { ...discovered, listChanges: () => [] } },
    );
    fireEvent.click(await slot.findByRole("button", { name: "Настройки Пульта" }));
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "pult",
      options: { subPath: "settings" },
    });
  });

  test("Режим bb: оркестратор, workspace проекта и флаги сохраняются точечными патчами", async () => {
    // Given
    const slot = renderSlot(
      { component: Pult },
      { subPath: "settings" },
      {
        rpc: { getSettings: () => settingsData(), saveSettings: () => ({ ok: true }) },
      },
    );
    const orchestrator = await slot.findByRole("combobox", { name: /^Проект оркестратора/ });

    // When
    fireEvent.change(orchestrator, { target: { value: "p2" } });
    await waitFor(() => expect(saves(slot)).toHaveLength(1));
    await waitFor(() => expect(slot.container.querySelector("fieldset")!.disabled).toBe(false));
    const alphaWorkspace = slot.getByRole("combobox", { name: "Workspace для Alpha" }) as HTMLSelectElement;
    expect(alphaWorkspace.value).toBe("ws");
    expect(within(alphaWorkspace).queryByRole("option", { name: "Alpha" })).toBeNull();
    fireEvent.change(alphaWorkspace, { target: { value: "" } });
    await waitFor(() => expect(saves(slot)).toHaveLength(2));
    await waitFor(() => expect(slot.container.querySelector("fieldset")!.disabled).toBe(false));
    fireEvent.click(slot.getByRole("checkbox", { name: /Счётчик «Ждут меня»/ }));
    await waitFor(() => expect(saves(slot)).toHaveLength(3));

    // Then
    expect(saves(slot)).toEqual([
      { orchestratorProjectId: "p2" },
      { workspace: { projectId: "p1", workspaceProjectId: "" } },
      { showNavBadge: false },
    ]);
    expect(slot.queryByRole("combobox", { name: /^Проект каталога/ })).toBeNull();
    expect(slot.inspection.rpcCalls.filter((c) => c.method === "getSettings").length).toBeGreaterThan(1);
  });

  test("Режим каталога: выбор проекта каталога вместо таблицы workspace", async () => {
    // Given
    const slot = renderSlot(
      { component: Pult },
      { subPath: "settings" },
      {
        rpc: {
          getSettings: () => settingsData({ projectDiscoveryMode: "catalog", catalogProjectId: "ws" }),
          saveSettings: () => ({ ok: true }),
        },
      },
    );
    const catalog = (await slot.findByRole("combobox", { name: /^Проект каталога/ })) as HTMLSelectElement;

    // When
    fireEvent.change(catalog, { target: { value: "p1" } });
    await waitFor(() => expect(saves(slot)).toHaveLength(1));
    await waitFor(() => expect(slot.container.querySelector("fieldset")!.disabled).toBe(false));
    await waitFor(() => expect(slot.container.querySelector("fieldset")!.disabled).toBe(false));
    fireEvent.change(slot.getByRole("combobox", { name: /^Источник проектов/ }), { target: { value: "bb" } });

    // Then
    expect(catalog.value).toBe("ws");
    expect(slot.queryByRole("combobox", { name: /^Workspace для/ })).toBeNull();
    await waitFor(() =>
      expect(saves(slot)).toEqual([{ catalogProjectId: "p1" }, { projectDiscoveryMode: "bb" }]),
    );
  });

  test("Ошибка сохранения показывается пользователю", async () => {
    const slot = renderSlot(
      { component: Pult },
      { subPath: "settings" },
      {
        rpc: {
          getSettings: () => settingsData(),
          saveSettings: () => {
            throw new Error("Выберите отдельный workspace.");
          },
        },
      },
    );
    fireEvent.change(await slot.findByRole("combobox", { name: "Workspace для Beta" }), {
      target: { value: "ws" },
    });
    expect(await slot.findByText("Выберите отдельный workspace.")).toBeTruthy();
  });
});

describe("Регрессии ревью: навигация, фильтр оркестратора, модель без reasoning", () => {
  const slug = "Мой проект";
  const encoded = encodeURIComponent(slug);
  const spaced = [{ ...catalogChoices[0], id: slug, catalogProject: slug, name: "Мой проект" }];
  const nav = (subPath: string) => ({ method: "toPluginPanel", path: "pult", options: { subPath } });

  test("Slug каталога с пробелом и кириллицей: переходы отдают сырые сегменты, без двойного кодирования", async () => {
    // Given: BB hands the panel a percent-encoded subPath and encodes toPluginPanel segments itself.
    const card = { ...change("t1", "ws", { catalogProject: slug }), title: "Карточка" };
    const sidebar = renderSlot(
      { component: panel.experimental_sidebar! },
      { subPath: "catalog/" + encoded },
      {
        rpc: { listProjects: () => spaced, listChanges: () => [card] },
      },
    );
    const board = renderSlot(
      { component: Pult },
      { subPath: "catalog/" + encoded },
      {
        rpc: { listProjects: () => spaced, listChanges: () => [card] },
      },
    );

    // When
    const item = await sidebar.findByRole("button", { name: /^Мой проект/ });
    fireEvent.click(item);
    fireEvent.click(await board.findByRole("button", { name: /Карточка/ }));
    fireEvent.click(board.getByRole("button", { name: "+ Новое" }));

    // Then
    expect(item.getAttribute("aria-pressed")).toBe("true");
    expect(sidebar.inspection.navigateCalls).toEqual([nav("catalog/" + slug)]);
    expect(board.inspection.rpcCalls.find((c) => c.method === "listChanges")!.input).toEqual({
      catalogProject: slug,
    });
    expect(board.getByRole("heading", { level: 1 }).textContent).toBe("Мой проект");
    expect(board.inspection.navigateCalls).toEqual([
      nav("catalog/" + slug + "/change/t1"),
      nav("new/" + slug),
    ]);
  });

  test("«+ Новое» по закодированному маршруту выбирает проект со slug из пробелов и кириллицы", async () => {
    const slot = renderSlot(
      { component: Pult },
      { subPath: "new/" + encoded },
      {
        rpc: {
          listProjects: () => [...catalogChoices, ...spaced],
          listChanges: () => [],
          listProjectBranches: () => ({ branches: [], defaultBranch: "main", truncated: false }),
          resolveConfig: () => config,
        },
      },
    );
    await waitFor(() =>
      expect((slot.getByRole("combobox", { name: /^Проект/ }) as HTMLSelectElement).value).toBe(slug),
    );
    await waitFor(() =>
      expect(slot.inspection.rpcCalls.find((c) => c.method === "resolveConfig")!.input).toEqual({
        catalogProject: slug,
      }),
    );
  });

  test("Сайдбар при проекте-оркестраторе считает изменения по целевым repos, а не по проекту треда", async () => {
    // Given: every change thread lives in the orchestrator project.
    const orchestrated: Change[] = [
      change("a", "orch"),
      change("b", "orch", { repos: [{ projectId: "p2", role: "primary" }] }),
      change("legacy", "orch", { repos: [] }),
    ];

    // When
    const slot = renderSlot(
      { component: panel.experimental_sidebar! },
      { subPath: "" },
      {
        rpc: {
          listProjects: () => [...projectChoices, choice("orch", "Orchestrator")],
          listChanges: () => orchestrated,
        },
      },
    );

    // Then
    const count = (label: string) =>
      slot.getByRole("button", { name: new RegExp("^" + label) }).querySelector("small")!.textContent;
    await waitFor(() => expect(count("Все проекты")).toBe("3"));
    expect(count("Alpha")).toBe("1");
    expect(count("Beta")).toBe("1");
    expect(count("Orchestrator")).toBe("1");
  });

  test("Модель без reasoningLevel уходит как «model» без висящего «/»", async () => {
    // Given
    const slot = renderSlot(
      { component: Pult },
      { subPath: "new/p1" },
      {
        rpc: {
          ...discovered,
          listChanges: () => [],
          listProjectBranches: () => ({ branches: [], defaultBranch: "main", truncated: false }),
          resolveConfig: () => config,
          startChange: () => ({ threadId: "n" }),
        },
      },
    );
    fireEvent.change(await slot.findByRole("textbox", { name: /Задача оркестратору/ }), {
      target: { value: "p" },
    });
    const profile = within(slot.getByRole("group", { name: "spike.complex" }));
    fireEvent.click(profile.getByRole("button", { name: "Переопределить" }));
    expect((profile.getByRole("textbox", { name: "Reasoning level" }) as HTMLInputElement).value).toBe("");

    // When
    fireEvent.change(profile.getByRole("textbox", { name: "Model" }), { target: { value: "model-y" } });
    fireEvent.click(profile.getByRole("button", { name: "Apply execution selection" }));
    const button = slot.getByRole("button", { name: "Создать изменение" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);

    // Then
    await waitFor(() =>
      expect(slot.inspection.rpcCalls.find((c) => c.method === "startChange")?.input).toEqual({
        projectId: "p1",
        prompt: "p",
        baseBranch: "main",
        overrides: { models: { "spike.complex": ["model-y"] } },
      }),
    );
  });
});

describe("Сайдбар: системные фильтры отдельно от проектов", () => {
  const sections = (slot: RenderedSlot) => {
    const nav = slot.getByRole("navigation", { name: "Фильтр изменений" });
    const system = nav.querySelector<HTMLElement>(".fs-side-system")!;
    return {
      system: within(system)
        .getAllByRole("button")
        .map((b) => b.firstChild!.textContent),
      heading: within(nav).getByRole("heading", { level: 2 }).textContent,
      projects: within(nav)
        .getAllByRole("button")
        .filter((b) => !system.contains(b))
        .map((b) => b.firstChild!.textContent),
    };
  };

  test("Режим bb: «Все проекты» и «Ждут меня» в системной группе, проекты — под заголовком «Проекты»", async () => {
    const slot = renderSlot(
      { component: panel.experimental_sidebar! },
      { subPath: "" },
      {
        rpc: { ...discovered, listChanges: () => changes },
      },
    );
    await slot.findByRole("button", { name: /^Alpha/ });
    expect(sections(slot)).toEqual({
      system: ["Все проекты", "Ждут меня"],
      heading: "Проекты",
      projects: ["Alpha", "Beta", "Workspace"],
    });
  });

  test("Режим каталога: заголовок «Каталог проектов»", async () => {
    const slot = renderSlot(
      { component: panel.experimental_sidebar! },
      { subPath: "" },
      {
        rpc: { listProjects: () => catalogChoices, listChanges: () => [] },
      },
    );
    await slot.findByRole("button", { name: /^Shop/ });
    expect(sections(slot)).toEqual({
      system: ["Все проекты", "Ждут меня"],
      heading: "Каталог проектов",
      projects: ["Shop", "Local"],
    });
  });

  test("Пока проектов нет, заголовок секции берётся из настройки режима", async () => {
    const slot = renderSlot(
      { component: panel.experimental_sidebar! },
      { subPath: "" },
      {
        rpc: { listProjects: () => [], listChanges: () => [] },
        settings: { projectDiscoveryMode: "catalog" },
      },
    );
    await settle();
    expect(slot.getByRole("heading", { level: 2 }).textContent).toBe("Каталог проектов");
  });
});

describe("Шапка доски проекта: workspace и репозитории", () => {
  const links = async (slot: RenderedSlot) =>
    within(await slot.findByRole("list", { name: "Workspace и репозитории" }));

  test("Проект BB: repo и workspace с bbProjectId открываются в BB", async () => {
    // Given
    const withWorkspace = projectChoices.map((p) =>
      p.id === "p1"
        ? {
            ...p,
            repos: [
              ...p.repos,
              {
                projectId: "ws",
                name: "Workspace",
                role: "workspace" as const,
                hostId: "h1",
                path: "/repo/ws",
              },
            ],
          }
        : p,
    );
    const slot = renderSlot(
      { component: Pult },
      { subPath: "project/p1" },
      {
        rpc: { listProjects: () => withWorkspace, listChanges: () => [] },
      },
    );

    // When
    const list = await links(slot);
    const workspace = list.getByRole("button", { name: "workspace Workspace" });
    fireEvent.click(list.getByRole("button", { name: "repo Alpha" }));
    fireEvent.click(workspace);

    // Then
    expect(workspace.getAttribute("title")).toBe("/repo/ws");
    expect(slot.inspection.navigateCalls).toEqual([
      { method: "toProject", projectId: "p1" },
      { method: "toProject", projectId: "ws" },
    ]);
  });

  test("Каталог: пути без привязки к BB — моноширинные бейджи, не ссылки", async () => {
    // When
    const slot = renderSlot(
      { component: Pult },
      { subPath: "catalog/shop" },
      {
        rpc: { listProjects: () => catalogChoices, listChanges: () => [] },
      },
    );

    // Then
    const list = await links(slot);
    const items = list.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).queryByRole("button")).toBeNull();
    expect(within(items[0]).getByText("/local/app", { selector: "code" })).toBeTruthy();
    expect(within(items[0]).getByText("repo")).toBeTruthy();
    expect(within(items[1]).getByRole("button", { name: "workspace /repo/ws" })).toBeTruthy();
  });

  test("На общей доске и «Ждут меня» блока привязок нет", async () => {
    for (const subPath of ["", "waiting"]) {
      const slot = renderSlot(
        { component: Pult },
        { subPath },
        {
          rpc: { ...discovered, listChanges: () => [] },
        },
      );
      await settle();
      expect(slot.queryByRole("list", { name: "Workspace и репозитории" })).toBeNull();
      cleanup();
    }
  });

  test("Маршрут project/<id> не берёт одноимённый проект каталога", async () => {
    const slot = renderSlot(
      { component: Pult },
      { subPath: "project/shop" },
      {
        rpc: { listProjects: () => catalogChoices, listChanges: () => [] },
      },
    );
    await settle();
    expect(slot.getByRole("heading", { level: 1 }).textContent).toBe("Изменения");
    expect(slot.queryByRole("list", { name: "Workspace и репозитории" })).toBeNull();
  });
});
