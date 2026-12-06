import { experimental_BbHttpError, type PluginBbSdk } from "@get-bb/plugin-sdk";
import { parse } from "yaml";
import { z } from "zod";
import { configScope, type Config, layer } from "./contract";
import { profiles, type Workflow } from "./workflow";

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
      cross_provider_review: z.boolean().optional(),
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

async function readLayer(
  sdk: PluginBbSdk,
  source: "user" | "workspace" | "project",
  hostId: string,
  rootPath: string,
  relative: string,
) {
  const path = rootPath.replace(/[\\/]$/, "") + "/" + relative;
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
    if (values) result.models[key] = values;
  }
  result.present = true;
  if (parsed.models?.cross_provider_review !== undefined)
    result.cross_provider_review = parsed.models.cross_provider_review;
  result.rules = parsed.rules ?? [];
  return result;
}

export async function resolveConfig(
  sdk: PluginBbSdk,
  scope: z.infer<typeof configScope>,
  workflow?: Workflow,
): Promise<Config> {
  const primary = await projectSource(sdk, scope.projectId);
  const workspaceId =
    scope.workspaceProjectId ?? workflow?.repos.find((repo) => repo.role === "workspace")?.projectId;
  const home = await sdk.hosts.directory({ hostId: primary.hostId });
  const layers: Config["layers"] = [{ source: "default", present: true, models: {}, rules: [] }];
  layers.push(await readLayer(sdk, "user", primary.hostId, home.directory, ".config/fsde/dev-workflow.yaml"));
  if (workspaceId && workspaceId !== scope.projectId) {
    const workspace = await projectSource(sdk, workspaceId);
    layers.push(
      await readLayer(sdk, "workspace", workspace.hostId, workspace.path, ".fsde/dev-workflow.yaml"),
    );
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
