import { describe, expect, it } from "vitest";
import {
  decideRelease,
  parseReleasePaths,
  RELEASE_PATHS_FILE,
  releasedFiles,
  type Git,
} from "../../../scripts/ci/release-changes.js";

describe("parseReleasePaths", () => {
  it("reads one path per line, skipping comments and blank lines", () => {
    expect(parseReleasePaths("# The image\nsrc\n\n  views  \n# More\nDockerfile\n")).toEqual([
      "src",
      "views",
      "Dockerfile",
    ]);
  });

  it("drops a trailing slash from a folder", () => {
    expect(parseReleasePaths("infrastructure/\n")).toEqual(["infrastructure"]);
  });

  it("fails when there are no paths, rather than matching everything", () => {
    expect(() => parseReleasePaths("# nothing here\n\n")).toThrow(/no paths/);
  });

  it.each(["src/**", "*.ts", "views/?.njk", "[a]rc"])("fails on a wildcard in %s", (path) => {
    expect(() => parseReleasePaths(`${path}\n`)).toThrow(/wildcards/);
  });

  it.each(["/src", "../src", "src/../docs"])(
    "fails on a path outside the repository: %s",
    (path) => {
      expect(() => parseReleasePaths(`${path}\n`)).toThrow(/inside the repository/);
    },
  );
});

describe("releasedFiles", () => {
  const paths = ["src", "Dockerfile", ".github/workflows/deploy.yml"];

  it("keeps a file that is a path", () => {
    expect(releasedFiles(["Dockerfile", "README.md"], paths)).toEqual(["Dockerfile"]);
  });

  it("keeps files inside a folder, however deep", () => {
    expect(releasedFiles(["src/server.ts", "src/lib/deep/er.ts"], paths)).toEqual([
      "src/server.ts",
      "src/lib/deep/er.ts",
    ]);
  });

  it("doesn't match a name that only starts like a path", () => {
    expect(releasedFiles(["src-old/server.ts", "Dockerfile.dev", "srcs"], paths)).toEqual([]);
  });

  it("matches a path in a folder that isn't listed whole", () => {
    expect(
      releasedFiles([".github/workflows/deploy.yml", ".github/workflows/test.yml"], paths),
    ).toEqual([".github/workflows/deploy.yml"]);
  });
});

describe("decideRelease", () => {
  const LIST = "# image\nsrc\ninfrastructure\n.github/release-paths\n";

  interface FakeGit extends Git {
    readonly read: string[];
  }

  /** A git that knows one list at the base commit and one set of changes. */
  function fakeGit(options: {
    list?: string | undefined;
    changed?: string[];
    known?: boolean;
  }): FakeGit {
    const read: string[] = [];
    return {
      read,
      commitExists: () => Promise.resolve(options.known ?? true),
      fileAt: (sha, path) => {
        read.push(`${sha}:${path}`);
        return Promise.resolve("list" in options ? options.list : LIST);
      },
      changedFiles: () => Promise.resolve(options.changed ?? []),
    };
  }

  const push = { eventName: "push", baseSha: "before", headSha: "after" };

  it("doesn't release a change to documentation, tests and Claude configuration", async () => {
    const decision = await decideRelease(
      push,
      fakeGit({
        changed: ["docs/backlog.md", "README.md", "test/unit/a.test.ts", ".claude/skills/x.md"],
      }),
    );
    expect(decision.release).toBe(false);
  });

  it("releases a change to the image's source, and says which files", async () => {
    const decision = await decideRelease(
      { ...push, eventName: "pull_request" },
      fakeGit({ changed: ["docs/backlog.md", "src/server.ts"] }),
    );
    expect(decision).toMatchObject({ release: true, files: ["src/server.ts"] });
  });

  it("releases a change to the infrastructure", async () => {
    const decision = await decideRelease(
      push,
      fakeGit({ changed: ["infrastructure/terraform/modules/cdn/main.tf"] }),
    );
    expect(decision.release).toBe(true);
  });

  it("releases a change to the list itself", async () => {
    const decision = await decideRelease(push, fakeGit({ changed: [RELEASE_PATHS_FILE] }));
    expect(decision.release).toBe(true);
  });

  it("reads the list from the commit before the change", async () => {
    const git = fakeGit({ changed: ["src/server.ts"] });
    await decideRelease(push, git);
    expect(git.read).toEqual([`before:${RELEASE_PATHS_FILE}`]);
  });

  it.each(["workflow_dispatch", "schedule", "workflow_call"])(
    "always releases a %s run, without comparing",
    async (eventName) => {
      const git = fakeGit({});
      const decision = await decideRelease({ ...push, eventName }, git);
      expect(decision.release).toBe(true);
      expect(git.read).toEqual([]);
    },
  );

  it("releases when the previous commit isn't available", async () => {
    const decision = await decideRelease(push, fakeGit({ known: false, changed: ["docs/a.md"] }));
    expect(decision.release).toBe(true);
  });

  it("releases when the previous commit has no list yet", async () => {
    const decision = await decideRelease(
      push,
      fakeGit({ list: undefined, changed: ["docs/a.md"] }),
    );
    expect(decision.release).toBe(true);
  });

  it("fails rather than guess when the list has no paths", async () => {
    await expect(
      decideRelease(push, fakeGit({ list: "# empty\n", changed: ["docs/a.md"] })),
    ).rejects.toThrow(/no paths/);
  });
});
