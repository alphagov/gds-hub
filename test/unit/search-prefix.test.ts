import { describe, expect, it } from "vitest";
import { plainWords, prefixQuery } from "../../src/repositories/search-repository.js";

describe("prefixQuery", () => {
  it("makes every word match the start of longer words", () => {
    expect(prefixQuery("cha")).toBe("cha:*");
    expect(prefixQuery("build pipe")).toBe("build:* & pipe:*");
  });

  it("keeps only letters and digits, so it is safe for to_tsquery", () => {
    expect(prefixQuery("a'b & c | !d (e) <-> f:g")).toBe("a:* & b:* & c:* & d:* & e:* & f:* & g:*");
    expect(prefixQuery("café 2fa")).toBe("café:* & 2fa:*");
  });

  it("leaves web search forms to the web search parser", () => {
    expect(prefixQuery('"build pipeline"')).toBeUndefined();
    expect(prefixQuery("build OR deploy")).toBeUndefined();
    expect(prefixQuery("build -deploy")).toBeUndefined();
  });

  it("has nothing to match when there are no words", () => {
    expect(prefixQuery("!!!")).toBeUndefined();
  });

  it("uses only the first few words", () => {
    const words = Array.from({ length: 20 }, (_, index) => `w${index}`).join(" ");

    expect(prefixQuery(words)?.split(" & ")).toHaveLength(8);
  });
});

describe("plainWords", () => {
  it("gives the words, or nothing for web search forms and symbols", () => {
    expect(plainWords("cha  pipe")).toEqual(["cha", "pipe"]);
    expect(plainWords("a OR b")).toBeUndefined();
    expect(plainWords("%_")).toBeUndefined();
  });
});
