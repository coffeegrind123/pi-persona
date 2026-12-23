// Persona settings, persisted next to the library.
//
// A JSON file rather than pi's settings.json: this package is loaded by absolute
// path from a checkout, and writing into pi's own settings would put a key there
// that survives the checkout being deleted. Everything here is also settable per
// launch from the environment, which is how the rest of this stack is driven.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { type ImmersionMode, isImmersionMode } from "./immersion.ts"
import { isPromptMode, type PromptMode } from "./prompt.ts"

export interface PersonaSettings {
  immersionMode: ImmersionMode
  promptMode: PromptMode
}

export const DEFAULT_SETTINGS: PersonaSettings = {
  // ON. The marker is ~120 tokens appended once, to the first user message, and
  // what it fixes — the model deliberating about the character from outside it
  // instead of thinking as them — was watched happening on this stack. It no
  // longer gates on the model; see immersion.ts's header.
  immersionMode: "immersion",
  // The faithful port. `lean` is ~1,270 tokens cheaper per turn; FORK.md has
  // both measurements and what lean gives up.
  promptMode: "full",
}

export function settingsPath(root: string): string {
  return join(root, "persona-settings.json")
}

/**
 * Read settings. First valid value wins: PERSONA_* (set for this launch), the
 * file (picked with /persona), PERSONA_*_DEFAULT (what a launcher passes from
 * its own config), then DEFAULT_SETTINGS. A launcher that exported its config as
 * PERSONA_* would undo a /persona choice at every session start.
 * An unparseable or partial file degrades to defaults rather than throwing —
 * a corrupt settings file must not be the reason a session has no persona.
 */
export function loadSettings(root: string, env: NodeJS.ProcessEnv = process.env): PersonaSettings {
  const saved = readFile(root)
  return {
    immersionMode:
      [env.PERSONA_IMMERSION, saved.immersionMode, env.PERSONA_IMMERSION_DEFAULT].find(
        (v): v is ImmersionMode => typeof v === "string" && isImmersionMode(v),
      ) ?? DEFAULT_SETTINGS.immersionMode,
    promptMode:
      [env.PERSONA_PROMPT_MODE, saved.promptMode, env.PERSONA_PROMPT_MODE_DEFAULT].find(
        (v): v is PromptMode => typeof v === "string" && isPromptMode(v),
      ) ?? DEFAULT_SETTINGS.promptMode,
  }
}

function readFile(root: string): Partial<Record<keyof PersonaSettings, unknown>> {
  const path = settingsPath(root)
  if (!existsSync(path)) {
    return {}
  }
  try {
    return JSON.parse(readFileSync(path, "utf8")) ?? {}
  } catch {
    return {}
  }
}

/** Save only what was chosen: the other value in memory may be a one-launch override. */
export function saveSettings(root: string, chosen: Partial<PersonaSettings>): void {
  const path = settingsPath(root)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify({ ...readFile(root), ...chosen }, null, 2)}\n`, "utf8")
}
