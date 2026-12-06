import type { SessionEndInput } from "claude-code";

import { SESSION_ID } from "./session-id.ts";

/** `session.end` for this session, with the reason the engine gives: `unload` as the plugin is turned off. */
export function ended(reason: SessionEndInput["reason"]): SessionEndInput {
  return { reason, sessionId: SESSION_ID, resume: { id: SESSION_ID } };
}
