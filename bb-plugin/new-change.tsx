import { useState } from "react";
import { useRpc, type PluginSidebarProject } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./contract";
import { profiles, type Workflow } from "./workflow";
import { Inspector, Notice, useAction, usePanel, useQuery } from "./ui";

export function NewChange({
  projects,
  initialProject,
}: {
  projects: readonly PluginSidebarProject[];
  initialProject?: string;
}) {
  const [selection, setProject] = useState(initialProject);
  const projectId = projects.find((project) => project.id === selection)?.id ?? projects[0]?.id ?? "";
  return (
    <section>
      <h2>Новое изменение</h2>
      <label>
        Проект
        <select value={projectId} onChange={(e) => setProject(e.target.value)}>
          <option value="" disabled>
            Выберите проект
          </option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {projectId && <ChangeForm key={projectId} projectId={projectId} projects={projects} />}
    </section>
  );
}
function ChangeForm({
  projectId,
  projects,
}: {
  projectId: string;
  projects: readonly PluginSidebarProject[];
}) {
  const rpc = useRpc<typeof rpcContract>();
  const open = usePanel();
  const action = useAction();
  const [workspace, setWorkspace] = useState("");
  const [baseBranch, setBranch] = useState("");
  const [search, setSearch] = useState("");
  const [change, setChange] = useState("");
  const [prompt, setPrompt] = useState("");
  const [review, setReview] = useState("");
  const [modelText, setModels] = useState<Partial<Record<(typeof profiles)[number], string>>>({});
  const branches = useQuery("listProjectBranches", { projectId, ...(search && { query: search }) });
  const config = useQuery("resolveConfig", {
    projectId,
    ...(workspace && { workspaceProjectId: workspace }),
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          const overrides: NonNullable<Workflow["overrides"]> = {};
          if (review) overrides.cross_provider_review = review === "yes";
          for (const key of profiles) {
            const text = modelText[key]?.trim();
            if (text)
              (overrides.models ??= {})[key] = text
                .split("\n")
                .map((v) => v.trim())
                .filter(Boolean);
          }
          const result = await rpc.call("startChange", {
            projectId,
            change,
            prompt,
            ...(baseBranch && { baseBranch }),
            ...(workspace && { workspaceProjectId: workspace }),
            ...(Object.keys(overrides).length && { overrides }),
          });
          open("change/" + result.threadId);
        });
      }}
    >
      <label>
        Workspace
        <select value={workspace} onChange={(e) => setWorkspace(e.target.value)}>
          <option value="">Один проект</option>
          {projects
            .filter((p) => p.id !== projectId)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
      </label>
      {(branches.data?.truncated || search) && (
        <label>
          Поиск ветки
          <input value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      )}
      <label>
        Базовая ветка
        <select value={baseBranch} onChange={(e) => setBranch(e.target.value)}>
          <option value="">{branches.data?.defaultBranch ?? "Ветка по умолчанию"}</option>
          {[...new Set([...(baseBranch ? [baseBranch] : []), ...(branches.data?.branches ?? [])])]
            .filter((branch) => branch !== branches.data?.defaultBranch)
            .map((b) => (
              <option key={b}>{b}</option>
            ))}
        </select>
      </label>
      <Notice error={branches.error} loading={branches.isLoading} />
      <label>
        Название изменения
        <input required value={change} onChange={(e) => setChange(e.target.value)} />
      </label>
      <label>
        Задача оркестратору
        <textarea required rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </label>
      <details>
        <summary>Конфигурация и источники</summary>
        {config.data && <Inspector config={config.data} />}
      </details>
      <Notice error={config.error} loading={config.isLoading} />
      <details>
        <summary>Переопределения для изменения</summary>
        <label>
          Ревью другим провайдером
          <select value={review} onChange={(e) => setReview(e.target.value)}>
            <option value="">Наследовать</option>
            <option value="yes">Да</option>
            <option value="no">Нет</option>
          </select>
        </label>
        <p>Пары модель/reasoning в порядке приоритета, по одной на строку. Пустое поле наследует профиль.</p>
        {profiles.map((key) => (
          <label key={key}>
            {key}
            <textarea
              value={modelText[key] ?? ""}
              rows={2}
              onChange={(e) => setModels({ ...modelText, [key]: e.target.value })}
            />
          </label>
        ))}
      </details>
      <Notice error={action.error} />
      <button
        className="fs-primary"
        disabled={action.busy || !branches.data || !config.data || !change.trim() || !prompt.trim()}
      >
        Создать изменение
      </button>
    </form>
  );
}
