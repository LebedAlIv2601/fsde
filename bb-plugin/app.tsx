import {
  definePluginApp,
  experimental_useThread,
  useSettings,
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Details } from "./details";
import { NewChange } from "./new-change";
import { ChangeTitle, columns, names, Notice, statusNames, usePanel, useQuery, waiting } from "./ui";
import { stages } from "./workflow";
import { inProject, type ProjectChoice } from "./contract";
import { Settings, SettingsSection } from "./settings";
import "./style.css";

function route(subPath: string) {
  let segments: string[];
  try {
    segments = subPath.split("/").map(decodeURIComponent);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    segments = [];
  }
  const [view, id] = segments;
  const project = ["catalog", "project"].includes(view) ? id : undefined;
  const waiting = view === "waiting";
  const scope = project ? view + "/" + project : waiting ? "waiting" : "";
  const card = segments.slice(project ? 2 : waiting ? 1 : 0);
  return {
    scope,
    project,
    waiting,
    catalog: view === "catalog",
    settings: view === "settings",
    newForm: view === "new",
    initialProject: view === "new" ? id : undefined,
    selected: card[0] === "change" ? card[1] : undefined,
  };
}
function Sidebar({ subPath }: PluginNavPanelProps) {
  const discovery = useQuery("listProjects", {});
  const projects = discovery.data ?? [];
  const open = usePanel();
  const query = useQuery("listChanges", {});
  const changes = query.data ?? [];
  const { scope } = route(subPath);
  const settings = useSettings();
  const catalog = projects.length
    ? !!projects[0].catalogProject
    : settings.values?.projectDiscoveryMode === "catalog";
  const filterButton = (path: string, label: string, count: number) => (
    <button key={path} aria-pressed={scope === path} onClick={() => open(path)}>
      {label}
      <small>{count}</small>
    </button>
  );
  return (
    <nav className="fs fs-side" aria-label="Фильтр изменений">
      <div className="fs-side-system">
        {filterButton("", "Все проекты", changes.length)}
        {filterButton("waiting", "Ждут меня", changes.filter(waiting).length)}
      </div>
      <h2>{catalog ? "Каталог проектов" : "Проекты"}</h2>
      {projects.map((p) =>
        filterButton(
          (p.catalogProject ? "catalog/" : "project/") + p.id,
          p.name,
          changes.filter((c) =>
            p.catalogProject ? c.workflow.catalogProject === p.catalogProject : inProject(c, p.id),
          ).length,
        ),
      )}
      <Notice error={discovery.error || query.error} />
    </nav>
  );
}

function ProjectLinks({ repos }: Pick<ProjectChoice, "repos">) {
  const navigate = useBbNavigate();
  if (!repos.length) return null;
  return (
    <ul className="fs-project-links" aria-label="Workspace и репозитории">
      {repos.map(({ role, projectId, name, path }, index) => {
        const label = <small>{role === "workspace" ? "workspace" : "repo"}</small>;
        return (
          <li key={index}>
            {projectId ? (
              <button onClick={() => navigate.toProject(projectId)} title={path}>
                {label} {name || path || projectId}
              </button>
            ) : (
              <span>
                {label} {name} <code>{path}</code>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function LinkedChange({ threadId }: { threadId: string }) {
  const { thread, status } = experimental_useThread(threadId);
  const state = useQuery("threadWorkflow", { threadId });
  if (state.error || status === "error") return <Notice error={state.error ?? "Не удалось открыть тред."} />;
  if (state.isLoading || status === "loading") return <Notice loading />;
  if (!thread || !state.data) return <p>Карточка изменения недоступна.</p>;
  return (
    <Details
      change={{
        threadId,
        projectId: thread.projectId,
        title: thread.title,
        archivedAt: thread.archivedAt,
        workflow: state.data,
      }}
    />
  );
}

function Pult({ subPath }: PluginNavPanelProps) {
  const filter = route(subPath);
  const discovery = useQuery("listProjects", {}, !filter.settings);
  const projects = discovery.data ?? [];
  const open = usePanel();
  const query = useQuery(
    "listChanges",
    filter.catalog ? { catalogProject: filter.project } : filter.project ? { projectId: filter.project } : {},
    !filter.newForm && !filter.settings,
  );
  const changes = (query.data ?? []).filter((c) => !filter.waiting || waiting(c));
  const project = projects.find((p) => p.id === filter.project && !!p.catalogProject === filter.catalog);
  const selected = changes.find((c) => c.threadId === filter.selected);
  if (filter.settings)
    return (
      <main className="fs fs-main">
        <button onClick={() => open("")}>← К доске</button>
        <h1>Настройки Пульта</h1>
        <Settings />
      </main>
    );
  return (
    <main className="fs fs-main">
      <Notice error={discovery.error} loading={discovery.isLoading} />
      {filter.newForm ? (
        <>
          <button onClick={() => open("")}>← К доске</button>
          <NewChange
            key={filter.initialProject ?? ""}
            projects={projects}
            initialProject={filter.initialProject}
          />
        </>
      ) : (
        <>
          <header>
            <div>
              <h1>{filter.waiting ? "Ждут меня" : (project?.name ?? "Изменения")}</h1>
              {project && <ProjectLinks repos={project.repos} />}
            </div>
            <div>
              <button aria-label="Настройки Пульта" onClick={() => open("settings")}>
                ⚙
              </button>
              <button
                className="fs-primary"
                onClick={() => open(filter.project ? "new/" + filter.project : "new")}
              >
                + Новое
              </button>
            </div>
          </header>
          <Notice error={query.error} loading={query.isLoading} />
          <div className="fs-board">
            {columns.map((col) => {
              const cards = changes.filter((c) => col.stages.includes(c.workflow.stage));
              return (
                <section key={col.name}>
                  <header>
                    <h2>{col.name}</h2>
                    <small>{cards.length}</small>
                  </header>
                  {cards.map((c) => (
                    <button
                      className="fs-card"
                      key={c.threadId}
                      aria-pressed={selected === c}
                      onClick={() => open([filter.scope, "change", c.threadId].filter(Boolean).join("/"))}
                    >
                      <small>
                        {projects.find((p) =>
                          c.workflow.catalogProject
                            ? p.catalogProject === c.workflow.catalogProject
                            : p.id ===
                              (c.workflow.repos.find((r) => r.role === "primary")?.projectId ?? c.projectId),
                        )?.name ??
                          c.workflow.catalogProject ??
                          c.workflow.repos.find((r) => r.role === "primary")?.name ??
                          c.projectId}
                      </small>
                      <b>
                        <ChangeTitle {...c} change={c.workflow.change} />
                      </b>
                      <span>
                        {names[c.workflow.stage]} · ↻{c.workflow.round}
                      </span>
                      <small className={waiting(c) ? "fs-attention" : ""}>
                        {statusNames[c.workflow.status]}
                      </small>
                    </button>
                  ))}
                </section>
              );
            })}
          </div>
          {selected && <Details key={selected.threadId} change={selected} />}
          {filter.selected &&
            !selected &&
            query.data &&
            (filter.scope ? (
              <p>Изменение отсутствует в этой выборке.</p>
            ) : (
              <LinkedChange key={filter.selected} threadId={filter.selected} />
            ))}
        </>
      )}
    </main>
  );
}

function useBadge() {
  const enabled = useSettings().values?.showNavBadge === true;
  const changes = useQuery("listChanges", {}, enabled);
  const count = changes.data?.filter(waiting).length ?? 0;
  return enabled && count ? { count, label: "Ждут решения: " + count } : null;
}
function useThreadWorkflow(threadId: string, setting: string) {
  const enabled = useSettings().values?.[setting] === true;
  const query = useQuery("threadWorkflow", { threadId }, enabled);
  return enabled && !query.error ? query.data : null;
}
function ThreadHeader({ threadId }: { threadId: string }) {
  const state = useThreadWorkflow(threadId, "showThreadHeaderRow");
  const open = usePanel();
  if (!state) return null;
  return (
    <div className="fs fs-stepper" aria-label="Этапы изменения">
      {stages
        .filter((s) => s !== "spike" || state.stages.spike)
        .map((s) => (
          <span key={s} aria-current={state.stage === s ? "step" : undefined}>
            {state.stages[s]?.status === "done" && "✓ "}
            {names[s]}
          </span>
        ))}
      <b>↻{state.round}</b>
      <button onClick={() => open("change/" + threadId)}>Пульт ↗</button>
    </div>
  );
}
function ThreadContext({ threadId }: { threadId: string }) {
  const state = useThreadWorkflow(threadId, "showThreadContextItem");
  const open = usePanel();
  if (!state) return null;
  return (
    <button className="fs-context" onClick={() => open("change/" + threadId)}>
      <ChangeTitle threadId={threadId} change={state.change} /> · {names[state.stage]} ·{" "}
      {statusNames[state.status]} ↗
    </button>
  );
}
function useContextVisible({ threadId }: { threadId: string }) {
  return Boolean(useThreadWorkflow(threadId, "showThreadContextItem"));
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "pult",
    path: "pult",
    title: "Пульт FSDE",
    icon: "ListTodo",
    component: Pult,
    experimental_sidebar: Sidebar,
    experimental_useBadge: useBadge,
  });
  app.slots.experimental_threadHeaderRow({ id: "stages", component: ThreadHeader });
  app.slots.experimental_threadContextItem({
    id: "change",
    group: "workflow",
    title: "Изменение FSDE",
    banner: { useVisible: useContextVisible, summary: ThreadContext },
  });
  app.slots.settingsSection({ id: "config", title: "Настройки Пульта", component: SettingsSection });
});
