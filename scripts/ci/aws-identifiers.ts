/**
 * Spots AWS account IDs in tracked files: in an ARN, or in an ECR registry
 * address. This repository is public, so they must never be committed. Reasons
 * never quote the match.
 */

export interface RepoTextFile {
  /** The path relative to the repository root, with "/" separators. */
  readonly path: string;
  readonly content: string;
}

export interface AwsIdentifierProblem {
  readonly path: string;
  readonly line: number;
}

/** AWS's documentation example account ID, allowed in docs and example files. */
const EXAMPLE_ACCOUNT_ID = "123456789012";

const ACCOUNT_ID_PATTERNS = [
  /arn:aws[a-z-]*:[a-z0-9-]*:[a-z0-9-]*:(\d{12}):/g,
  /(?<!\d)(\d{12})\.dkr\.ecr\./g,
];

export function findAwsIdentifierProblems(files: readonly RepoTextFile[]): AwsIdentifierProblem[] {
  const problems: AwsIdentifierProblem[] = [];
  for (const file of files) {
    file.content.split("\n").forEach((text, index) => {
      const found = ACCOUNT_ID_PATTERNS.some((pattern) =>
        [...text.matchAll(pattern)].some((match) => match[1] !== EXAMPLE_ACCOUNT_ID),
      );
      if (found) problems.push({ path: file.path, line: index + 1 });
    });
  }
  return problems;
}
