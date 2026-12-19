/** GitHub App adapter for scoped issue reads and bot-owned comments. */
import { createAppAuth } from "@octokit/auth-app";
import { Octokit } from "@octokit/rest";
import type { GitHubIssues, IssueScope, RepositoryScope } from "./issues.js";

/** Identifies a missing or inaccessible resource without swallowing transient failures. */
function notFound(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 404
  );
}

/** Builds an adapter that uses installation tokens; no credentials reach the inbox API. */
export function createGitHubIssues(
  appId: string,
  privateKey: string,
  botId: number,
): GitHubIssues {
  const request = {
    /** Bounds GitHub calls and refuses redirects instead of following renamed routes. */
    fetch: (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      fetch(input, {
        ...init,
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      }),
  };
  const auth = createAppAuth({
    appId,
    privateKey,
    request: new Octokit({ request }).request,
  });

  /** Resolves a repository by stable ID with the corresponding installation token. */
  async function target(scope: RepositoryScope) {
    const { token } = await auth({
      type: "installation",
      installationId: scope.installationId,
      repositoryIds: [scope.repositoryId],
      permissions: { metadata: "read", issues: "write" },
    });
    const octokit = new Octokit({ auth: token, request });
    // Public repository metadata alone does not prove current installation access.
    const { data: access } =
      await octokit.apps.listReposAccessibleToInstallation({ per_page: 2 });
    if (!access.repositories.some(({ id }) => id === scope.repositoryId)) {
      throw new Error(
        "GitHub installation no longer has access to the repository",
      );
    }
    const { data } = await octokit.request(
      "GET /repositories/{repository_id}",
      { repository_id: scope.repositoryId },
    );
    if (data.id !== scope.repositoryId)
      throw new Error("GitHub repository identity changed");
    return { octokit, owner: data.owner.login, repo: data.name };
  }

  /** Resolves the current owner/name for an issue operation. */
  async function issueTarget(scope: IssueScope) {
    const { octokit, ...repo } = await target(scope);
    return { octokit, params: { ...repo, issue_number: scope.issueNumber } };
  }

  return {
    async readIssue(scope) {
      try {
        const { octokit, params } = await issueTarget(scope);
        const { data } = await octokit.issues.get(params);
        return {
          open: data.state === "open",
          pullRequest: data.pull_request !== undefined,
          authorId: data.user?.id ?? 0,
          revision: data.updated_at,
          labels: data.labels.flatMap((label) =>
            typeof label === "string"
              ? [label]
              : label.name
                ? [label.name]
                : [],
          ),
        };
      } catch (error) {
        if (notFound(error)) return null;
        throw error;
      }
    },
    async canMaintain(scope, actorId) {
      if (actorId === botId) return false;
      try {
        const { octokit, owner, repo } = await target(scope);
        const { data: user } = await octokit.request("GET /user/{account_id}", {
          account_id: actorId,
        });
        if (user.id !== actorId || user.type !== "User") return false;
        const { data } = await octokit.repos.getCollaboratorPermissionLevel({
          owner,
          repo,
          username: user.login,
        });
        return (
          data.user?.id === actorId &&
          ["write", "admin"].includes(data.permission)
        );
      } catch (error) {
        if (notFound(error)) return false;
        throw error;
      }
    },
    async readComment(scope, commentId) {
      try {
        const {
          octokit,
          params: { owner, repo },
        } = await issueTarget(scope);
        const { data } = await octokit.issues.getComment({
          owner,
          repo,
          comment_id: commentId,
        });
        if (
          !data.user ||
          data.issue_url !==
            `https://api.github.com/repos/${owner}/${repo}/issues/${scope.issueNumber}`
        )
          return null;
        return { id: data.id, authorId: data.user.id, body: data.body ?? "" };
      } catch (error) {
        if (notFound(error)) return null;
        throw error;
      }
    },
    async findStatus(scope, marker) {
      const { octokit, params } = await issueTarget(scope);
      let found = null;
      let pages = 0;
      for await (const { data } of octokit.paginate.iterator(
        octokit.issues.listComments,
        { ...params, per_page: 100 },
      )) {
        if (++pages > 10)
          throw new Error("Status comment lookup exceeded its page limit");
        for (const comment of data) {
          if (
            comment.user?.id !== botId ||
            !comment.body?.startsWith(marker + "\n")
          )
            continue;
          if (found)
            throw new Error(
              "Multiple bot-owned status comments require reconciliation",
            );
          found = { id: comment.id, authorId: botId, body: comment.body };
        }
      }
      return found;
    },
    async createStatus(scope, body) {
      const { octokit, params } = await issueTarget(scope);
      const { data } = await octokit.issues.createComment({ ...params, body });
      return data.id;
    },
    async updateStatus(scope, commentId, body) {
      const {
        octokit,
        params: { owner, repo },
      } = await issueTarget(scope);
      await octokit.issues.updateComment({
        owner,
        repo,
        comment_id: commentId,
        body,
      });
    },
  };
}
