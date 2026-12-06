import { useState } from "react";
import { experimental_useRpcQuery, experimental_useThread, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { rpcContract, type Change, type Config } from "./contract";
import { profiles, type Stage } from "./workflow";
import type { z } from "zod";

export const names: Record<Stage, string> = {
  context: "Контекст",
  intent: "Интент",
  requirements: "Требования",
  architecture: "Архитектура",
  implementation: "Реализация",
  checks: "Проверки",
  review: "Ревью",
  acceptance: "Приёмка",
  archive: "Архив",
  spike: "Спайк",
};
export const statusNames = {
  active: "В работе",
  waiting_user: "Ждёт решения",
  rework: "Доработка",
  done: "Завершено",
};
type TitleProps = Pick<Change, "threadId" | "title" | "archivedAt"> & { change?: string };

function LiveTitle({ threadId, title, fallback }: Pick<Change, "threadId" | "title"> & { fallback: string }) {
  const { thread } = experimental_useThread(threadId);
  return (thread ? thread.title : title) || fallback;
}

export function ChangeTitle({ threadId, title, archivedAt, change }: TitleProps) {
  const fallback = change || "Новое изменение";
  return archivedAt != null ? (
    title || fallback
  ) : (
    <LiveTitle threadId={threadId} title={title} fallback={fallback} />
  );
}
export function waiting({ workflow }: Change) {
  return workflow.status === "waiting_user" || workflow.status === "rework";
}
export const columns: { name: string; stages: Stage[] }[] = [
  { name: "Подготовка", stages: ["context", "intent", "requirements", "architecture"] },
  { name: "Реализация", stages: ["implementation", "spike"] },
  { name: "Проверки", stages: ["checks"] },
  { name: "Ревью", stages: ["review"] },
  { name: "Приёмка", stages: ["acceptance"] },
  { name: "Завершено", stages: ["archive"] },
];
type Contract = typeof rpcContract;
export function useQuery<M extends keyof Contract>(
  method: M,
  input: z.input<Contract[M]["input"]>,
  enabled = true,
) {
  return experimental_useRpcQuery<Contract, M>({ contract: rpcContract, method, input, enabled });
}
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}
export function usePanel() {
  const nav = useBbNavigate();
  return (subPath: string) => nav.toPluginPanel("pult", { subPath });
}
export function Notice({
  error,
  loading,
}: {
  error?: { message: string } | string | null;
  loading?: boolean;
}) {
  if (error)
    return (
      <p role="alert" className="text-destructive">
        {typeof error === "string" ? error : error.message}
      </p>
    );
  return loading ? (
    <p role="status" className="text-muted-foreground">
      Загрузка…
    </p>
  ) : null;
}
export function Inspector({ config }: { config: Config }) {
  return (
    <section className="fs-inspector">
      <table>
        <thead>
          <tr>
            <th>Ключ</th>
            <th>Эффективное значение</th>
            <th>Источник</th>
          </tr>
        </thead>
        <tbody>
          {profiles.map((key) => (
            <tr key={key}>
              <td>{key}</td>
              <td>{config.models[key]?.join(" → ") || "Модель среды"}</td>
              <td>{config.sources[key]}</td>
            </tr>
          ))}
          <tr>
            <td>cross_provider_review</td>
            <td>
              {config.cross_provider_review === null
                ? "По доступности провайдеров"
                : config.cross_provider_review
                  ? "Да"
                  : "Нет"}
            </td>
            <td>{config.sources.cross_provider_review}</td>
          </tr>
          {config.layers.flatMap((layer) =>
            layer.rules.map((rule, i) => (
              <tr key={layer.source + i}>
                <td>rules</td>
                <td>{rule}</td>
                <td>{layer.source}</td>
              </tr>
            )),
          )}
        </tbody>
      </table>
      {config.layers.map((layer) => (
        <details key={layer.source}>
          <summary>
            {layer.source} ·{" "}
            {layer.path ?? (layer.source === "default" ? "Дефолты скилла" : "Переопределения изменения")}
            {!layer.present && " · файл отсутствует"}
          </summary>
          {layer.present && (
            <pre>
              {JSON.stringify(
                {
                  models: layer.models,
                  cross_provider_review: layer.cross_provider_review,
                  rules: layer.rules,
                },
                null,
                2,
              )}
            </pre>
          )}
        </details>
      ))}
    </section>
  );
}
