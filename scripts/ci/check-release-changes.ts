import { execFile } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { promisify } from "node:util";
import { createJsonLogger } from "../../src/lib/logger.js";
import { decideRelease, type Git } from "./release-changes.js";

// npm run ci:release-changes
// Run by .github/workflows/changes.yml, which passes EVENT_NAME, BASE_SHA and
// HEAD_SHA, and GitHub's GITHUB_OUTPUT, where it writes release=true or release=false.
// Run it from the repository root, with the whole history checked out.

const run = promisify(execFile);
const logger = createJsonLogger({ level: "info", base: { script: "ci:release-changes" } });

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} isn't set`);
  return value;
}

const git: Git = {
  async commitExists(sha) {
    return run("git", ["cat-file", "-e", `${sha}^{commit}`]).then(
      () => true,
      () => false,
    );
  },
  async fileAt(sha, path) {
    return run("git", ["show", `${sha}:${path}`]).then(
      ({ stdout }) => stdout,
      () => undefined,
    );
  },
  async changedFiles(base, head) {
    const { stdout } = await run(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", `${base}...${head}`],
      {
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    return stdout.split("\0").filter((file) => file !== "");
  },
};

try {
  const decision = await decideRelease(
    {
      eventName: required("EVENT_NAME"),
      baseSha: process.env.BASE_SHA ?? "",
      headSha: process.env.HEAD_SHA ?? "",
    },
    git,
  );
  logger.info(decision.release ? "this releases" : "nothing to release", {
    reason: decision.reason,
    files: decision.files,
  });
  await appendFile(required("GITHUB_OUTPUT"), `release=${decision.release}\n`);
} catch (error) {
  logger.error("ci:release-changes failed", { err: error });
  process.exitCode = 1;
}
