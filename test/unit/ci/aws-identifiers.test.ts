import { describe, expect, it } from "vitest";
import { findAwsIdentifierProblems } from "../../../scripts/ci/aws-identifiers.js";

// Built from parts so this file doesn't hold what it tests for.
const arn = (account: string) => ["arn:aws:iam", "", account, "role/example"].join(":");
const registry = (account: string) =>
  `${account}.${["dkr", "ecr"].join(".")}.eu-west-2.amazonaws.com`;

const check = (content: string) => findAwsIdentifierProblems([{ path: "example.md", content }]);

describe("findAwsIdentifierProblems", () => {
  it("passes text with no account IDs", () => {
    expect(check("Nothing to see here.\n12 digits: 123456789\n")).toEqual([]);
  });

  it("allows AWS's example account ID", () => {
    expect(check(`${arn("123456789012")}\n${registry("123456789012")}`)).toEqual([]);
  });

  it("reports the file and line of an ARN with another account ID", () => {
    expect(check(`first line\nrole = "${arn("999999999999")}"\n`)).toEqual([
      { path: "example.md", line: 2 },
    ]);
  });

  it("reports an ECR registry address", () => {
    expect(check(`docker push ${registry("999999999999")}/app`)).toEqual([
      { path: "example.md", line: 1 },
    ]);
  });

  it("reports a real account ID after an example one on the same line", () => {
    expect(check(`${arn("123456789012")} ${arn("999999999999")}`)).toHaveLength(1);
  });
});
