import path from "node:path";

import { placeOf, realPathOf, underCheckout } from "./checkout.ts";
import { hashFile } from "./core/util/hash.ts";
import { isStringArray, recordField } from "./core/util/json.ts";
import type { Input, Verdict } from "./hook.ts";
import { ALLOW } from "./hook.ts";
import { recordWrites } from "./writes.ts";

/**
 * After a Bash command: records the files Claude Code says it changed. The list is there in the permission modes that
 * record it, and best effort: without it nothing is recorded, and every session's Stop checks those files.
 */
export function runPostBash(input: Input): Promise<Verdict> {
  const changed = recordField(input.toolResponse, "bashEditDiff")?.["changedFiles"];

  for (const file of isStringArray(changed) ? changed : []) {
    const absolute = realPathOf(file);
    const place = placeOf(path.dirname(absolute));
    const relativePath = place === null ? null : underCheckout(place.checkout, absolute);

    if (place !== null && relativePath !== null) {
      recordWrites(input.sessionId, place.checkout, "bash", [
        { file: relativePath, hash: hashFile(absolute) },
      ]);
    }
  }

  return Promise.resolve(ALLOW);
}
