import { isUnder } from "../src/platform/pure.ts";

/** Led by `/`, by a drive (`C:\`, `C:/`), or by the `\\` of a share: the module runs with no `node:path`. */
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/u;

/** `path` as it stands when absolute, else under `cwd`. */
export function absoluteOf(cwd: string, path: string): string {
  return ABSOLUTE.test(path) ? path : `${cwd}/${path}`;
}

/** Whether `folder` is `cwd` or lies under it, both as `realPath` spells them: with `\` on Windows, `/` elsewhere. */
export function isWithin(cwd: string, folder: string): boolean {
  return folder === cwd || isUnder(cwd, folder, cwd.startsWith("/") ? "/" : "\\");
}
