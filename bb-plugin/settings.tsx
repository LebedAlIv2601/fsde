import { useRpc } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import { rpcContract } from "./contract";
import { Notice, useAction, usePanel, useQuery } from "./ui";

function YamlPaths() {
  return (
    <p>
      Пользовательские настройки — <code>~/.config/fsde/dev-workflow.yaml</code>. Workspace и проект —{" "}
      <code>.fsde/dev-workflow.yaml</code> в корне каждого.
    </p>
  );
}

export function SettingsSection() {
  const open = usePanel();
  return (
    <section className="fs fs-settings">
      <button onClick={() => open("settings")}>Открыть настройки в Пульте</button>
      <YamlPaths />
    </section>
  );
}

export function Settings() {
  const result = useQuery("getSettings", {});
  const rpc = useRpc<typeof rpcContract>();
  const action = useAction();
  const data = result.data;
  if (!data) return <Notice error={result.error} loading={result.isLoading} />;
  function save(patch: z.input<typeof rpcContract.saveSettings.input>) {
    void action.run(async () => {
      await rpc.call("saveSettings", patch);
      await result.refetch();
    });
  }
  const options = data.projects.map((p) => (
    <option key={p.id} value={p.id}>
      {p.name}
    </option>
  ));
  return (
    <section className="fs fs-settings">
      <fieldset disabled={action.busy}>
        <label>
          Проект оркестратора
          <select
            value={data.orchestratorProjectId}
            onChange={(e) => save({ orchestratorProjectId: e.target.value })}
          >
            <option value="">Целевой проект · новый worktree</option>
            {options}
          </select>
        </label>
        <label>
          Источник проектов
          <select
            value={data.projectDiscoveryMode}
            onChange={(e) => save({ projectDiscoveryMode: e.target.value === "catalog" ? "catalog" : "bb" })}
          >
            <option value="bb">Проекты BB</option>
            <option value="catalog">Каталог проектов</option>
          </select>
        </label>
        {data.projectDiscoveryMode === "catalog" ? (
          <label>
            Проект каталога
            <select
              value={data.catalogProjectId}
              onChange={(e) => save({ catalogProjectId: e.target.value })}
            >
              <option value="">Выберите проект</option>
              {options}
            </select>
          </label>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Проект BB</th>
                <th>Workspace</th>
              </tr>
            </thead>
            <tbody>
              {data.projects.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>
                    <select
                      aria-label={"Workspace для " + p.name}
                      value={data.projectWorkspaces[p.id] ?? ""}
                      onChange={(e) =>
                        save({ workspace: { projectId: p.id, workspaceProjectId: e.target.value } })
                      }
                    >
                      <option value="">Без workspace</option>
                      {data.projects
                        .filter((w) => w.id !== p.id)
                        .map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {(
          [
            ["showThreadHeaderRow", "Полоса этапов в треде"],
            ["showThreadContextItem", "Строка состояния в треде"],
            ["showNavBadge", "Счётчик «Ждут меня»"],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            <span>
              <input
                type="checkbox"
                checked={data[key]}
                onChange={(e) => save({ [key]: e.target.checked })}
              />{" "}
              {label}
            </span>
          </label>
        ))}
      </fieldset>
      <Notice error={action.error || result.error} />
      <YamlPaths />
    </section>
  );
}
