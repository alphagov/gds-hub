import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { createJsonLogger } from "../../src/lib/logger.js";
import { findAwsIdentifierProblems, type RepoTextFile } from "./aws-identifiers.js";

// npm run check:no-aws-identifiers
// Checks every file git tracks or would add (tracked, staged, and untracked
// but not ignored) for AWS account IDs. Runs in CI. Run it from the repository root.

const run = promisify(execFile);
const logger = createJsonLogger({ level: "info", base: { script: "check:no-aws-identifiers" } });

/** Larger files are treated as binary and skipped. */
const MAX_TEXT_BYTES = 2 * 1024 * 1024;

async function repoFiles(): Promise<RepoTextFile[]> {
  const { stdout } = await run(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const paths = [...new Set(stdout.split("\0").filter((file) => file !== ""))];

  const files: RepoTextFile[] = [];
  for (const path of paths) {
    const bytes = await readFile(path).catch(() => undefined);
    if (bytes === undefined || bytes.length > MAX_TEXT_BYTES || bytes.includes(0)) continue;
    files.push({ path, content: bytes.toString("utf8") });
  }
  return files;
}

try {
  const files = await repoFiles();
  const problems = findAwsIdentifierProblems(files);
  for (const problem of problems) {
    logger.error("this file holds what looks like an AWS account ID", {
      path: problem.path,
      line: problem.line,
    });
  }
  if (problems.length > 0) {
    logger.error("AWS identifier check failed", { problems: problems.length });
    process.exitCode = 1;
  } else {
    logger.info("no AWS account IDs found", { files: files.length });
  }
} catch (error) {
  logger.error("check:no-aws-identifiers failed", { err: error });
  process.exitCode = 1;
}
