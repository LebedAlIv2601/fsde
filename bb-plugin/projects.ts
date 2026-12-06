import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { posix, win32 } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { type ProjectChoice, preferences } from "./contract";
import { id, type RepoRef } from "./workflow";

type BbProject = Awaited<ReturnType<PluginBbSdk["projects"]["list"]>>[number];
const entry = z.object({
  path: id.refine((path) => posix.isAbsolute(path) || win32.isAbsolute(path), "Нужен абсолютный путь"),
  bbProjectId: id.optional(),
  name: id.optional(),
});
const index = z.object({ name: id.optional(), workspace: entry.nullish(), repos: z.array(entry).nullish() });

function pathKey(path: string) {
  return (posix.isAbsolute(path) ? posix.normalize(path) : win32.normalize(path).toLowerCase()).replace(
    /[\\/]$/,
    "",
  );
}

function bbRef(project: BbProject, role: RepoRef["role"]): RepoRef {
  const source = project.sources.find((s) => s.isDefault);
  return {
    projectId: project.id,
    name: project.name,
    role,
    ...(source && { hostId: source.hostId, path: source.path }),
  };
}

function catalogRef(
  ref: z.infer<typeof entry>,
  role: RepoRef["role"],
  projects: BbProject[],
  hostId: string,
): RepoRef {
  const matches = (s: BbProject["sources"][number]) =>
    s.hostId === hostId && pathKey(s.path) === pathKey(ref.path);
  const candidates = projects.filter((p) =>
    ref.bbProjectId ? p.id === ref.bbProjectId : p.sources.some(matches),
  );
  if (candidates.length > 1 || (ref.bbProjectId && !candidates.length))
    throw new Error("Неоднозначная или неизвестная привязка BB для " + ref.path);
  const project = candidates[0];
  const source = project?.sources.find(matches) ?? project?.sources.find((s) => s.isDefault);
  const resolvedHostId = project ? source?.hostId : hostId;
  return {
    role,
    path: source?.path ?? ref.path,
    ...(resolvedHostId ? { hostId: resolvedHostId } : {}),
    ...(project && { projectId: project.id }),
    ...((ref.name || project?.name) && { name: ref.name || project?.name }),
  };
}

export async function listProjects(
  sdk: PluginBbSdk,
  settings: z.infer<typeof preferences>,
): Promise<ProjectChoice[]> {
  const projects = await sdk.projects.list();
  if (settings.projectDiscoveryMode === "bb") {
    return projects.map((project) => {
      const primary = bbRef(project, "primary");
      const repos = [primary];
      const workspace = projects.find((p) => p.id === settings.projectWorkspaces[project.id]);
      if (workspace && workspace.id !== project.id) repos.push(bbRef(workspace, "workspace"));
      return {
        id: project.id,
        projectId: project.id,
        name: project.name,
        ...(primary.hostId && { hostId: primary.hostId }),
        repos,
      };
    });
  }
  const catalog = projects.find((p) => p.id === settings.catalogProjectId);
  const source = catalog?.sources.find((s) => s.isDefault);
  if (!source) throw new Error("Выберите проект каталога с основным каталогом на хосте BB.");
  const root = source.path.replace(/[\\/]$/, "") + "/Projects";
  const { paths, truncated } = await sdk.files.listPaths({
    hostId: source.hostId,
    path: root,
    includeFiles: true,
    includeDirectories: false,
    query: "INDEX.md",
    limit: 1000,
  });
  if (truncated) throw new Error("BB вернул неполный список INDEX.md в Projects.");
  const choices: ProjectChoice[] = [];
  for (const { path } of paths) {
    const match = /^([^/\\]+)\/INDEX\.md$/.exec(path.replaceAll("\\", "/"));
    if (!match || match[1] === ".." || match[1] === ".") continue;
    const slug = match[1];
    const indexPath = root + "/" + slug + "/INDEX.md";
    const file = await sdk.files.read({
      hostId: source.hostId,
      rootPath: root,
      path: indexPath,
    });
    const front = /^\uFEFF?---[^\S\r\n]*\r?\n([\s\S]*?)^---[^\S\r\n]*\r?$/m;
    const block = file.content.match(front);
    if (file.contentEncoding !== "utf8" || !block || block.index !== 0) continue;
    try {
      const fields: unknown = parse(block[1]);
      if (!fields || typeof fields !== "object" || !("workspace" in fields || "repos" in fields)) continue;
      const data = index.parse(fields);
      const repos = (data.repos ?? []).map((r, i) =>
        catalogRef(r, i === 0 ? "primary" : "repo", projects, source.hostId),
      );
      const workspace = data.workspace && catalogRef(data.workspace, "workspace", projects, source.hostId);
      if (workspace) repos.push(workspace);
      if (!repos.length) continue;
      const target = workspace?.projectId ? workspace : repos.find((r) => r.projectId);
      const targetProject = projects.find((project) => project.id === target?.projectId);
      const hasDefaultSource = targetProject?.sources.some((s) => s.isDefault);
      const resolvedHostId = target ? (hasDefaultSource ? target.hostId : undefined) : source.hostId;
      choices.push({
        id: slug,
        catalogProject: slug,
        name: data.name ?? slug,
        repos,
        ...(resolvedHostId ? { hostId: resolvedHostId } : {}),
        ...(target?.projectId && { projectId: target.projectId }),
      });
    } catch (error) {
      throw new Error(indexPath + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return choices;
}
