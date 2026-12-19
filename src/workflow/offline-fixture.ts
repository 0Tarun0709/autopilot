/** Deterministic coupon workflow inputs; never executes repository code. */
import { createHash } from "node:crypto";
import { z } from "zod";

export const stages = z.enum([
  "triage",
  "investigate",
  "implement",
  "validate",
  "review",
  "verify",
  "publish",
]);
export type Stage = z.infer<typeof stages>;
export type Task = { stage: Stage; attempt: number };
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const binding = {
  tree: digest,
  base: z.string().regex(/^[a-f0-9]{40}$/),
  checks: digest,
};
export const outputs = {
  triage: z.strictObject({
    disposition: z.enum([
      "actionable",
      "ignored",
      "needs_information",
      "needs_approval",
    ]),
  }),
  investigate: z.strictObject({
    expected: z.number(),
    actual: z.number(),
    evidence: z.string().max(256),
  }),
  implement: z.strictObject({ patch: z.string().min(1).max(1024) }),
  validate: z.strictObject({ tree: digest, patchDigest: digest }),
  review: z.strictObject({
    ...binding,
    blocker: z.string().max(256).nullable(),
  }),
  verify: z.strictObject({ ...binding, passed: z.boolean() }),
  publish: z.strictObject(binding),
};

/** Hashes fixture evidence and candidate identities, not cryptographic secrets. */
export function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

/** Seals a normalized fixture patch against the frozen base. */
export function seal(base: string, patch: string) {
  return {
    patchDigest: hash(patch),
    tree: hash(JSON.stringify([base, patch])),
  };
}
