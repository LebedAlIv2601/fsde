import { useEffect, useState } from "react";
import {
  experimental_Diff as Diff,
  experimental_useThread,
  useBbNavigate,
  useRpc,
  experimental_useSidebarThreads,
} from "@get-bb/plugin-sdk/app";
import { rpcContract, type Change, type Config, type StageFile } from "./contract";
import { profiles, stages, type Stage } from "./workflow";
import { ChangeTitle, Inspector, names, Notice, statusNames, useAction, useQuery } from "./ui";

function CommitDiff({ file }: { file: StageFile }) {
  const rpc = useRpc<typeof rpcContract>();
  const action = useAction();
  const addr = {
    environmentId: file.commit!.environmentId,
    sha: file.commit!.sha,
    path: file.path,
    revision: file.revision!,
  };
  const diff = useQuery("stageFileDiff", addr);
  return (
    <section className="fs-patch">
      <header>
        <b>{file.path}</b>
        <label>
          <input
            type="checkbox"
            checked={file.viewed === true}
            disabled={action.busy}
            onChange={(event) => {
              const viewed = event.target.checked;
              void action.run(async () => {
                await rpc.call("toggleFileViewed", { ...addr, viewed });
              });
            }}
          />{" "}
          Viewed
        </label>
      </header>
      <Notice error={action.error || diff.error} loading={diff.isLoading} />
      {diff.data && (
        <>
          {diff.data.truncated && <p>Git сократил дифф.</p>}
          {diff.data.patch ? <Diff patch={diff.data.patch} path={file.path} /> : <p>Текстовый дифф пуст.</p>}
        </>
      )}
    </section>
  );
}

const kind: Record<string, string> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  renamed: "Renamed",
  copied: "Copied",
  artifact: "Артефакт",
};
function fileKey(file: StageFile, index: number) {
  return JSON.stringify([file.origin, file.commit?.environmentId, file.commit?.sha, file.path, index]);
}
function Files({ change, stage }: { change: Change; stage: Stage }) {
  const files = useQuery("stageFiles", { threadId: change.threadId, stage });
  const [selection, select] = useState("");
  const selected = files.data?.find((f, index) => fileKey(f, index) === selection);
  return (
    <div className="fs-files">
      <div>
        <Notice error={files.error} loading={files.isLoading} />
        {(files.data?.some((file) => file.truncated) ||
          change.workflow.archivedFilesSnapshot?.find((row) => row.stage === stage)?.truncated) && (
          <p>Git вернул часть списка файлов этапа.</p>
        )}
        {files.data?.length === 0 && <p>Файлы этапа пока не зафиксированы.</p>}
        {files.data?.map((file, i) => (
          <button
            key={fileKey(file, i)}
            className="fs-file"
            aria-pressed={file === selected}
            onClick={() => select(fileKey(file, i))}
          >
            <small>
              {kind[file.status] ?? file.status} ·{" "}
              {file.commit?.sha.slice(0, 8) ?? (file.origin === "snapshot" ? "Снимок" : "Путь")}
              {file.environmentId && " · " + file.environmentId}
            </small>
            <span>
              {file.viewed && "✓ "}
              {file.path}
            </span>
            {(file.additions !== undefined || file.deletions !== undefined) && (
              <small>
                {[
                  file.additions !== undefined && "+" + file.additions,
                  file.deletions !== undefined && "−" + file.deletions,
                ]
                  .filter(Boolean)
                  .join(" / ")}
              </small>
            )}
          </button>
        ))}
      </div>
      {selected &&
        (selected.commit ? (
          <CommitDiff key={selection} file={selected} />
        ) : (
          <p>
            {selected.path} ·{" "}
            {selected.origin === "snapshot"
              ? "В архивном снимке сохранён список файлов."
              : "Артефакт записан до коммита."}
          </p>
        ))}
    </div>
  );
}

function StageDetails({ change }: { change: Change }) {
  const [stage, select] = useState(change.workflow.stage);
  const record = change.workflow.stages[stage];
  const navigate = useBbNavigate();
  return (
    <div className="fs-stages">
      <nav aria-label="Этапы">
        {stages
          .filter((s) => s !== "spike" || change.workflow.stages.spike)
          .map((s) => (
            <button key={s} aria-pressed={s === stage} onClick={() => select(s)}>
              {names[s]} <small>{change.workflow.stages[s]?.status}</small>
            </button>
          ))}
      </nav>
      <section>
        <header>
          <b>{names[stage]}</b>
          {record?.childThreadId && (
            <button onClick={() => navigate.toThread(record.childThreadId!)}>Тред этапа ↗</button>
          )}
        </header>
        {record?.note && <p>{record.note}</p>}
        <Files key={stage} change={change} stage={stage} />
      </section>
    </div>
  );
}

function ActualModel({ childId, planned }: { childId: string; planned: string[] }) {
  const { thread, status } = experimental_useThread(childId);
  const rpc = useRpc<typeof rpcContract>();
  const [actual, setActual] = useState<{ value?: string; error?: string } | null>(null);
  const runStatus = thread?.status;
  useEffect(() => {
    let current = true;
    if (status === "ready") {
      rpc.call("recordedModel", { threadId: childId }).then(
        (options) => {
          if (current)
            setActual({
              value: options ? [options.model, options.reasoningLevel].filter(Boolean).join("/") : undefined,
            });
        },
        (e) => {
          if (current) setActual({ error: String(e) });
        },
      );
    }
    return () => {
      current = false;
    };
  }, [rpc, childId, status, runStatus]);
  if (!thread) return <>{status === "loading" ? "Загрузка…" : "Тред недоступен"}</>;
  return (
    <>
      {thread.providerId} · {actual ? actual.error || actual.value || "Модель не зафиксирована" : "Загрузка…"}
      {actual?.value && planned.length > 0 && (
        <small>{planned.includes(actual.value) ? " · по плану" : " · вне плана"}</small>
      )}
    </>
  );
}
function Models({ change, config }: { change: Change; config: Config }) {
  return (
    <table>
      <thead>
        <tr>
          <th>Этап</th>
          <th>Профили плана</th>
          <th>Факт в дочернем треде</th>
        </tr>
      </thead>
      <tbody>
        {stages
          .filter(
            (s) =>
              ["implementation", "checks", "review", "spike"].includes(s) ||
              change.workflow.stages[s]?.childThreadId,
          )
          .map((s) => {
            const role = s === "implementation" ? "implement" : s;
            const keys = profiles.filter((key) => key.startsWith(role + "."));
            const childId = change.workflow.stages[s]?.childThreadId;
            return (
              <tr key={s}>
                <td>{names[s]}</td>
                <td>
                  {keys.map((key) => (
                    <div key={key}>
                      {key.split(".")[1]} · {config.models[key]?.join(" → ") || "Модель среды"}
                    </div>
                  ))}
                </td>
                <td>
                  {childId ? (
                    <ActualModel
                      key={childId}
                      childId={childId}
                      planned={keys.flatMap((key) => config.models[key] ?? [])}
                    />
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            );
          })}
      </tbody>
    </table>
  );
}

function Acceptance({ change }: { change: Change }) {
  const rpc = useRpc<typeof rpcContract>();
  const action = useAction();
  const [outcome, setOutcome] = useState<"full" | "partial" | "rework">("full");
  const [targetStage, setStage] = useState<Stage>("implementation");
  const [note, setNote] = useState("");
  const last = change.workflow.acceptance;
  const canAccept = change.workflow.stage === "acceptance" && change.workflow.status !== "done";
  return (
    <section>
      {last && (
        <p>
          Решение · {outcomeNames[last.outcome]} · {new Date(last.decidedAt).toLocaleString()} {last.note}
        </p>
      )}
      {canAccept && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(async () => {
              await rpc.call("submitAcceptance", {
                threadId: change.threadId,
                outcome,
                ...(outcome !== "full" && { targetStage }),
                ...(note.trim() && { note: note.trim() }),
              });
            });
          }}
        >
          <label>
            Решение
            <select value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}>
              {Object.entries(outcomeNames).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {outcome !== "full" && (
            <label>
              Продолжить с этапа
              <select value={targetStage} onChange={(e) => setStage(e.target.value as Stage)}>
                {stages
                  .filter((s) => s !== "archive" && s !== "acceptance")
                  .map((s) => (
                    <option key={s} value={s}>
                      {names[s]}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <label>
            Комментарий
            <textarea value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <Notice error={action.error} />
          <button className="fs-primary" disabled={action.busy}>
            Передать решение
          </button>
        </form>
      )}
      {!last && !canAccept && <p>Решение можно принять на этапе приёмки.</p>}
    </section>
  );
}
const outcomeNames = { full: "Полная приёмка", partial: "Частичная приёмка", rework: "Доработка" };

export function Details({ change }: { change: Change }) {
  const [tab, select] = useState("Этапы");
  const refs = change.workflow.repos;
  const [repoIndex, setRepo] = useState(
    Math.max(
      0,
      refs.findIndex((ref) => ref.role === "primary"),
    ),
  );
  const nav = useBbNavigate();
  const { projects } = experimental_useSidebarThreads();
  const selectedIndex = refs[repoIndex] ? repoIndex : 0;
  const ref = refs[selectedIndex];
  const scope = ref?.path ? { repoIndex: selectedIndex } : { projectId: ref?.projectId ?? change.projectId };
  const config = useQuery(
    "resolveConfig",
    { ...scope, threadId: change.threadId },
    tab === "Модели" || tab === "Настройки",
  );
  return (
    <article className="fs-detail">
      <header>
        <div>
          <h2>
            <ChangeTitle threadId={change.threadId} title={change.title} change={change.workflow.change} />
          </h2>
          <small>
            {statusNames[change.workflow.status]} · раунд {change.workflow.round}
          </small>
        </div>
        <button onClick={() => nav.toThread(change.threadId)}>Открыть тред ↗</button>
      </header>
      <nav className="fs-tabs">
        {["Этапы", "Модели", "Настройки", "Приёмка"].map((t) => (
          <button key={t} aria-pressed={t === tab} onClick={() => select(t)}>
            {t}
          </button>
        ))}
      </nav>
      {tab === "Этапы" && <StageDetails change={change} />}
      {(tab === "Модели" || tab === "Настройки") && (
        <>
          <label>
            Проект конфигурации
            <select value={selectedIndex} onChange={(e) => setRepo(Number(e.target.value))}>
              {refs.map((ref, i) => (
                <option key={i} value={i}>
                  {ref.name ||
                    projects.find((p) => p.id === ref.projectId)?.name ||
                    ref.path ||
                    ref.projectId}
                </option>
              ))}
              {!refs.length && (
                <option value={0}>
                  {projects.find((p) => p.id === change.projectId)?.name ?? change.projectId}
                </option>
              )}
            </select>
          </label>
          <Notice error={config.error} loading={config.isLoading} />
          {config.data &&
            (tab === "Модели" ? (
              <Models change={change} config={config.data} />
            ) : (
              <Inspector config={config.data} />
            ))}
        </>
      )}
      {tab === "Приёмка" && <Acceptance change={change} />}
    </article>
  );
}
