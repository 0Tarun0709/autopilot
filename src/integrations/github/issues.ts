/** Narrow GitHub port for current issue facts and a bot-owned acknowledgment. */
export type RepositoryScope = { installationId: number; repositoryId: number };
export type IssueScope = RepositoryScope & { issueNumber: number };
export type IssueFacts = {
  open: boolean;
  pullRequest: boolean;
  authorId: number;
  revision: string;
  labels: string[];
};
export type IssueComment = { id: number; authorId: number; body: string };

export interface GitHubIssues {
  readIssue(scope: IssueScope): Promise<IssueFacts | null>;
  canMaintain(scope: RepositoryScope, actorId: number): Promise<boolean>;
  readComment(
    scope: IssueScope,
    commentId: number,
  ): Promise<IssueComment | null>;
  findStatus(scope: IssueScope, marker: string): Promise<IssueComment | null>;
  createStatus(scope: IssueScope, body: string): Promise<number>;
  updateStatus(
    scope: IssueScope,
    commentId: number,
    body: string,
  ): Promise<void>;
}
