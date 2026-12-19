type RepositoryEnablement =
  { allowed: true } | { allowed: false; reason: "repository_disabled" };

export function checkRepositoryEnabled(enabled: boolean): RepositoryEnablement {
  return enabled === true
    ? { allowed: true }
    : { allowed: false, reason: "repository_disabled" };
}
