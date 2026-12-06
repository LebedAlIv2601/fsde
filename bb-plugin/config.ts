import { experimental_BbHttpError, type PluginBbSdk } from "@get-bb/plugin-sdk";
import { parse } from "yaml";
import { z } from "zod";
import { configScope, type Config, layer } from "./contract";
import { profiles, type RepoRef, type Workflow } from "./workflow";

const entries = z
  .array(z.string().trim())
  .transform((values) => values.filter(Boolean))
  .nullish();
const variants = z.object({ standard: entries, complex: entries });
const document = z.object({
  models: z
    .object({
      implement: variants.nullish(),
      checks: variants.nullish(),
      review: variants.pick({ standard: true }).nullish(),
      spike: variants.nullish(),
      cross_provider_review: z.boolean().nullish(),
    })
    .nullish(),
  rules: entries,
});

export async function projectSource(sdk: PluginBbSdk, projectId: string) {
  const project = await sdk.projects.get({ projectId });
  const primary = project.sources.find((source) => source.isDefault);
  if (!primary) throw new Error("У проекта нет основного каталога на хосте BB.");
  return primary;
}

function withoutTrailingSlash(path: string) {
  return path.replace(/[\\/]+$/, "");
}

async function readLayer(
  sdk: PluginBbSdk,
  source: "user" | "workspace" | "project",
  hostId: string,
  rootPath: string,
  relative: string,
) {
  const path = withoutTrailingSlash(rootPath) + "/" + relative;
  const result: z.infer<typeof layer> = { source, path, present: false, models: {}, rules: [] };
  let content;
  try {
    content = await sdk.files.read({ hostId, rootPath, path });
  } catch (error) {
    if (error instanceof experimental_BbHttpError && error.code === "ENOENT") return result;
    throw error;
  }
  if (content.contentEncoding !== "utf8") throw new Error("Ожидался текстовый YAML: " + path);
  const parsed = document.parse(parse(content.content) ?? {});
  for (const key of profiles) {
    const [role, size] = key.split(".") as [
      "implement" | "checks" | "review" | "spike",
      "standard" | "complex",
    ];
    const values = role === "review" ? parsed.models?.review?.standard : parsed.models?.[role]?.[size];
    if (values?.length) result.models[key] = values;
  }
  result.present = true;
  if (parsed.models?.cross_provider_review != null)
    result.cross_provider_review = parsed.models.cross_provider_review;
  result.rules = parsed.rules ?? [];
  return result;
}

async function location(sdk: PluginBbSdk, ref?: Partial<RepoRef>) {
  if (ref?.path && ref.hostId) return { path: ref.path, hostId: ref.hostId };
  if (ref?.projectId) return projectSource(sdk, ref.projectId);
  throw new Error("Не удалось определить каталог и хост проекта.");
}

export async function resolveConfig(
  sdk: PluginBbSdk,
  scope: z.infer<typeof configScope>,
  workflow?: Pick<Workflow, "repos" | "overrides">,
): Promise<Config> {
  const repos = workflow?.repos ?? [];
  const selected =
    scope.repoIndex !== undefined
      ? repos[scope.repoIndex]
      : scope.projectId
        ? (repos.find((r) => r.projectId === scope.projectId) ?? { projectId: scope.projectId })
        : (repos.find((r) => r.role === "primary") ?? repos[0]);
  const primary = await location(sdk, selected);
  const workspace = scope.workspaceProjectId
    ? { projectId: scope.workspaceProjectId }
    : repos.find((repo) => repo.role === "workspace");
  const home = await sdk.hosts.directory({ hostId: primary.hostId });
  const layers: Config["layers"] = [{ source: "default", present: true, models: {}, rules: [] }];
  layers.push(await readLayer(sdk, "user", primary.hostId, home.directory, ".config/fsde/dev-workflow.yaml"));
  if (workspace) {
    const source = await location(sdk, workspace);
    if (
      source.hostId !== primary.hostId ||
      withoutTrailingSlash(source.path) !== withoutTrailingSlash(primary.path)
    )
      layers.push(await readLayer(sdk, "workspace", source.hostId, source.path, ".fsde/dev-workflow.yaml"));
  }
  layers.push(await readLayer(sdk, "project", primary.hostId, primary.path, ".fsde/dev-workflow.yaml"));
  if (workflow?.overrides) {
    layers.push({
      source: "override",
      present: true,
      ...workflow.overrides,
      models: workflow.overrides.models ?? {},
      rules: [],
    });
  }
  const sources: Config["sources"] = { cross_provider_review: "default", rules: "default" };
  const effective: Config = { models: {}, cross_provider_review: null, rules: [], sources, layers };
  for (const key of profiles) sources[key] = "default";
  for (const item of layers) {
    for (const key of profiles) {
      if (item.models[key] !== undefined) {
        effective.models[key] = item.models[key];
        sources[key] = item.source;
      }
    }
    if (item.cross_provider_review !== undefined) {
      effective.cross_provider_review = item.cross_provider_review;
      sources.cross_provider_review = item.source;
    }
    if (item.rules.length) {
      effective.rules.push(...item.rules);
      sources.rules = item.source;
    }
  }
  return effective;
}
