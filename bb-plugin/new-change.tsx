import { useState } from "react";
import {
  useRpc,
  useSettings,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useProviders,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import { rpcContract, type ProjectChoice } from "./contract";
import { profiles, type Workflow } from "./workflow";
import { Inspector, Notice, useAction, usePanel, useQuery } from "./ui";

export function NewChange({
  projects,
  initialProject,
}: {
  projects: readonly ProjectChoice[];
  initialProject?: string;
}) {
  const [selection, setProject] = useState(initialProject);
  const target = projects.find((p) => p.id === selection) ?? projects[0];
  return (
    <section>
      <h2>Новое изменение</h2>
      <label>
        Проект
        <select value={target?.id ?? ""} onChange={(e) => setProject(e.target.value)}>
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
      {target && <ChangeForm key={target.id} target={target} />}
    </section>
  );
}
function ChangeForm({ target }: { target: ProjectChoice }) {
  const { projectId, catalogProject, hostId } = target;
  const settings = useSettings();
  const canLaunch = !!projectId || !!settings.values?.orchestratorProjectId;
  const providers = experimental_useProviders();
  const providerId = providers.providers.find((p) => p.available)?.id ?? "";
  const rpc = useRpc<typeof rpcContract>();
  const open = usePanel();
  const action = useAction();
  const [baseBranch, setBranch] = useState("");
  const [search, setSearch] = useState("");
  const [prompt, setPrompt] = useState("");
  const [review, setReview] = useState("");
  const [selections, setModels] = useState<
    Partial<Record<(typeof profiles)[number], ExperimentalProviderModelPickerValue>>
  >({});
  const branches = useQuery(
    "listProjectBranches",
    { projectId: projectId ?? "", ...(hostId && { hostId }), ...(search && { query: search }) },
    !!projectId,
  );
  const scope = catalogProject ? { catalogProject } : { projectId };
  const config = useQuery("resolveConfig", scope);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          const overrides: NonNullable<Workflow["overrides"]> = {};
          if (review) overrides.cross_provider_review = review === "yes";
          for (const key of profiles) {
            const choice = selections[key];
            if (choice?.model)
              (overrides.models ??= {})[key] = [
                choice.reasoningLevel ? choice.model + "/" + choice.reasoningLevel : choice.model,
              ];
          }
          const branch = baseBranch || branches.data?.defaultBranch;
          const result = await rpc.call("startChange", {
            ...scope,
            prompt,
            ...(branch && { baseBranch: branch }),
            ...(Object.keys(overrides).length && { overrides }),
          });
          open("change/" + result.threadId);
        });
      }}
    >
      {projectId && (
        <>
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
        </>
      )}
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
        {profiles.map((key) => {
          const choice = selections[key];
          const inherited = config.data?.models[key]?.[0];
          const select = (value?: ExperimentalProviderModelPickerValue) =>
            setModels((previous) => ({ ...previous, [key]: value }));
          return (
            <div key={key} className="fs-model-profile" role="group" aria-label={key}>
              <strong>{key}</strong>
              {choice ? (
                <>
                  <ProviderModelPicker
                    value={choice}
                    routing={hostId ? { kind: "host", hostId } : undefined}
                    onChange={select}
                  />
                  <button
                    type="button"
                    aria-label={`Сбросить ${key} и наследовать модель`}
                    onClick={() => select()}
                  >
                    ×
                  </button>
                </>
              ) : (
                <>
                  {config.data && (
                    <span>{inherited ? `${inherited} · ${config.data.sources[key]}` : "Модель среды"}</span>
                  )}
                  <button type="button" onClick={() => select({ providerId, model: "", reasoningLevel: "" })}>
                    Переопределить
                  </button>
                </>
              )}
            </div>
          );
        })}
      </details>
      <Notice error={action.error} />
      {!canLaunch && !settings.isLoading && (
        <p>Выберите проект-оркестратор в настройках или зарегистрируйте проект в BB.</p>
      )}
      <button
        className="fs-primary"
        disabled={
          action.busy || !canLaunch || (!!projectId && !branches.data) || !config.data || !prompt.trim()
        }
      >
        Создать изменение
      </button>
    </form>
  );
}
