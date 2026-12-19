/** Loads application-owned Pi role instructions without project or user discovery. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  createExtensionRuntime,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";

export type EngineeringRole = "investigate" | "implement";

/** Loads the fixed skill for a role and rejects changes to previously pinned guidance. */
export async function roleGuidance(
  role: EngineeringRole,
  scope: "engineering" | "coupon",
  expectedDigest?: string,
) {
  const skill = role === "implement" ? "implement-fix" : "investigate-issue";
  const prefix = scope === "coupon" ? "fixtures/coupon/" : "";
  const text = await readFile(
    new URL(`../../../../skills/${prefix}${skill}/SKILL.md`, import.meta.url),
    "utf8",
  );
  const digest = createHash("sha256").update(text).digest("hex");
  if (expectedDigest !== undefined && expectedDigest !== digest)
    throw new Error("Frozen Pi guidance changed");
  return Object.freeze({ text, digest });
}

/** Supplies mandatory instructions once, with no ambient executable or prompt resources. */
export function isolatedRoleResources(guidance: string): ResourceLoader {
  return {
    getExtensions: () => ({
      extensions: [],
      errors: [],
      runtime: createExtensionRuntime(),
    }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => guidance,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}
