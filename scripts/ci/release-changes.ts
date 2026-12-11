/**
 * Decides whether a pull request or push changes anything that is released,
 * from the paths in .github/release-paths. plan.yml and deploy.yml skip their
 * jobs when it doesn't.
 */

/** Where the list is kept, in the repository. */
export const RELEASE_PATHS_FILE = ".github/release-paths";

/** What the decision needs from git, so tests can stand in for it. */
export interface Git {
  commitExists(sha: string): Promise<boolean>;
  /** The file's content at that commit, or undefined if it isn't there. */
  fileAt(sha: string, path: string): Promise<string | undefined>;
  /** The paths changed between the merge base of the two commits and the second. */
  changedFiles(base: string, head: string): Promise<string[]>;
}

export interface ReleaseInput {
  /** The GitHub event that started the run, such as "pull_request" or "push". */
  readonly eventName: string;
  /** The commit before the change: a pull request's target, or a push's previous head. */
  readonly baseSha: string;
  readonly headSha: string;
}

export interface ReleaseDecision {
  readonly release: boolean;
  /** Says why, for the log. */
  readonly reason: string;
  /** The changed files that are released, when that is why. */
  readonly files: readonly string[];
}

/**
 * Reads the list: one path per line, blank lines and lines starting with # are
 * ignored. A path is a file or a folder and everything in it, and has no
 * wildcards, so a path written as one fails instead of silently matching nothing.
 */
export function parseReleasePaths(content: string): string[] {
  const paths = content
    .split("\n")
    .map((line) => line.trim().replace(/\/+$/, ""))
    .filter((line) => line !== "" && !line.startsWith("#"));

  if (paths.length === 0) throw new Error(`${RELEASE_PATHS_FILE} has no paths`);
  for (const path of paths) {
    if (/[*?[\\]/.test(path)) throw new Error(`${RELEASE_PATHS_FILE} can't use wildcards: ${path}`);
    if (path.startsWith("/") || path.split("/").includes("..")) {
      throw new Error(`${RELEASE_PATHS_FILE} paths must be inside the repository: ${path}`);
    }
  }
  return paths;
}

/** The changed files that are one of the paths, or inside one. */
export function releasedFiles(changed: readonly string[], paths: readonly string[]): string[] {
  return changed.filter((file) =>
    paths.some((path) => file === path || file.startsWith(`${path}/`)),
  );
}

/**
 * Whether anything released changed. Says yes whenever it can't be sure: a run
 * that isn't a pull request or push, a previous commit that isn't there, or no
 * list in it. The list is read as it was before the change, so a change can't
 * narrow the list that judges it, and a change to the list releases because the
 * list names itself.
 */
export async function decideRelease(input: ReleaseInput, git: Git): Promise<ReleaseDecision> {
  if (input.eventName !== "pull_request" && input.eventName !== "push") {
    return { release: true, reason: `a ${input.eventName} run always releases`, files: [] };
  }
  if (!(await git.commitExists(input.baseSha))) {
    return { release: true, reason: "the previous commit isn't available", files: [] };
  }
  const list = await git.fileAt(input.baseSha, RELEASE_PATHS_FILE);
  if (list === undefined) {
    return { release: true, reason: `the previous commit has no ${RELEASE_PATHS_FILE}`, files: [] };
  }

  const changed = await git.changedFiles(input.baseSha, input.headSha);
  const files = releasedFiles(changed, parseReleasePaths(list));
  return files.length > 0
    ? { release: true, reason: "files that are released changed", files }
    : { release: false, reason: `nothing changed in ${RELEASE_PATHS_FILE}`, files: [] };
}
