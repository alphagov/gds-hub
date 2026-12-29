import { describe, expect, it } from "vitest";
import { rewriteImageLinks } from "../../../src/content-sync/image-links.js";

const IMAGES = new Set([
  "images/policies/chart.png",
  "images/policies/charts/leave.jpg",
  "images/guidance/photo.webp",
]);
const PAGE = "policies/annual-leave.md";

function rewrite(markdown: string, page = PAGE) {
  return rewriteImageLinks(markdown, page, IMAGES);
}

describe("rewriteImageLinks", () => {
  it("points a link to an image in the manifest at its served address", () => {
    expect(rewrite("Look: ![A chart.](../images/policies/chart.png) done.")).toEqual({
      ok: true,
      markdown: "Look: ![A chart.](/content-assets/policies/chart.png) done.",
    });
  });

  it("keeps the alt text and title, and rewrites each image in a page", () => {
    const result = rewrite(
      [
        '![One.](../images/policies/chart.png "A title")',
        "",
        "- ![Two.](../images/policies/charts/leave.jpg)",
        "",
        "> ![Three.](../images/policies/chart.png)",
      ].join("\n"),
    );
    expect(result).toEqual({
      ok: true,
      markdown: [
        '![One.](/content-assets/policies/chart.png "A title")',
        "",
        "- ![Two.](/content-assets/policies/charts/leave.jpg)",
        "",
        "> ![Three.](/content-assets/policies/chart.png)",
      ].join("\n"),
    });
  });

  it("resolves a link from the page's own folder", () => {
    expect(rewrite("![P.](../images/guidance/photo.webp)", "guidance/getting-started.md")).toEqual({
      ok: true,
      markdown: "![P.](/content-assets/guidance/photo.webp)",
    });
  });

  it("leaves other sites, absolute paths and already-served images alone", () => {
    const markdown = [
      "![A.](https://example.com/a.png)",
      "![B.](/hub-assets/b.png)",
      "![C.](/content-assets/policies/chart.png)",
    ].join("\n");
    expect(rewrite(markdown)).toEqual({ ok: true, markdown });
  });

  it("leaves a page with no images as it is", () => {
    const markdown = "Just [a link](../policies/other.md) and text.\n";
    expect(rewrite(markdown)).toEqual({ ok: true, markdown });
  });

  it("leaves an image written in a code sample as it is", () => {
    const markdown =
      "```\n![x](../images/policies/chart.png)\n```\n\n![Real.](../images/policies/chart.png)\n";
    expect(rewrite(markdown)).toEqual({
      ok: true,
      markdown:
        "```\n![x](../images/policies/chart.png)\n```\n\n![Real.](/content-assets/policies/chart.png)\n",
    });
  });

  it("refuses a page where a code sample shows the same image text as a real image, rather than change the sample", () => {
    const image = "![Same.](../images/policies/chart.png)";
    expect(rewrite(`\`\`\`\n${image}\n\`\`\`\n\n${image}\n`)).toEqual({
      ok: false,
      issues: ["an image link could not be rewritten"],
    });
  });

  it.each([
    ["an image that isn't in the manifest", "![x](../images/policies/missing.png)"],
    ["a link outside the images folder", "![x](../policies/chart.png)"],
    ["a link that climbs out of the repository", "![x](../../images/policies/chart.png)"],
    ["a query", "![x](../images/policies/chart.png?size=large)"],
    ["a fragment", "![x](../images/policies/chart.png#top)"],
    ["an encoded character", "![x](../images/policies/ch%61rt.png)"],
  ])("refuses %s, naming the image and not the link", (_name, markdown) => {
    const result = rewrite(markdown);
    expect(result).toEqual({
      ok: false,
      issues: [expect.stringMatching(/^image 1: /)],
    });
    expect(JSON.stringify(result)).not.toContain("missing.png");
  });

  it("numbers the images in the page when more than one is wrong", () => {
    const result = rewrite(
      "![a](../images/policies/chart.png)\n![b](../images/x.png)\n![c](../nope.png)",
    );
    expect(result).toEqual({
      ok: false,
      issues: [expect.stringMatching(/^image 2: /), expect.stringMatching(/^image 3: /)],
    });
  });

  it("refuses an image written as a reference, which has no link to rewrite in place", () => {
    const result = rewrite("![x][chart]\n\n[chart]: ../images/policies/chart.png\n");
    expect(result).toEqual({ ok: false, issues: [expect.stringContaining("not as a reference")] });
  });
});
