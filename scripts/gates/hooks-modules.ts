import { join } from "node:path";

interface Catalog {
  plugins: { source: string }[];
}

interface HooksFile {
  modules?: string[];
}

/** The catalog's plugins that carry a hooks module, in catalog order, by directory. */
export async function hooksModulePlugins(repoRoot: string): Promise<string[]> {
  // SAFETY: validate-marketplace holds marketplace.json to the shape `Catalog` names.
  const catalog = (await Bun.file(
    join(repoRoot, ".claude-plugin/marketplace.json"),
  ).json()) as Catalog;

  const directories = catalog.plugins.map((plugin) => plugin.source.replace(/^\.\//u, ""));

  const hasModules = await Promise.all(
    directories.map(async (directory) => {
      const hooks = Bun.file(join(repoRoot, directory, "hooks/hooks.json"));

      if (!(await hooks.exists())) return false;
      // SAFETY: hooks.json is a JSON object whose `modules`, when present, lists strings.
      const parsed = (await hooks.json()) as HooksFile;

      return (parsed.modules ?? []).length > 0;
    }),
  );

  return directories.filter((_, index) => hasModules[index] === true);
}
