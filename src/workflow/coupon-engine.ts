/** Deterministic coupon engine with separate synthetic review and verification. */
import { seal, type Task } from "./offline-fixture.js";

type Work = {
  task: Task;
  base: string;
  checks: string;
  patch?: string;
  tree?: string;
  feedback?: string[];
};

/** Produces one fixture result without any network, repository, or model access. */
export function couponResult(work: Work, exhaust = false): unknown {
  const {
    task: { stage, attempt },
    base,
    checks,
    tree,
  } = work;
  const evidence = { base, checks, tree };
  switch (stage) {
    case "triage":
      return { disposition: "actionable" };
    case "investigate":
      return {
        expected: 90,
        actual: 80,
        evidence: "Refreshing the cart applies the same discount twice.",
      };
    case "implement": {
      if (attempt > 1 && !work.feedback?.length)
        throw new Error("Repair needs prior gate evidence");
      return {
        patch: [
          "deduplicate on refresh only",
          "deduplicate by cart instead of coupon",
          "deduplicate by coupon identity",
        ][attempt - 1],
      };
    }
    case "validate": {
      if (!work.patch) throw new Error("Missing fixture patch");
      return seal(base, work.patch);
    }
    case "review":
      return {
        ...evidence,
        blocker:
          attempt === 1 ? "Retries can still apply the coupon twice." : null,
      };
    case "verify":
      return {
        ...evidence,
        passed: attempt === 1 || (attempt === 3 && !exhaust),
      };
    case "publish":
      return evidence;
  }
}
