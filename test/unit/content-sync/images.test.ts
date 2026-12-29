import { describe, expect, it } from "vitest";
import {
  imageContentType,
  imageMatchesExtension,
  imagePathFromUrl,
  imageUrl,
} from "../../../src/content-sync/images.js";
import { imageBytes } from "./fixtures.js";

describe("imageContentType", () => {
  it.each([
    ["images/policies/chart.png", "image/png"],
    ["images/guidance/photo.jpg", "image/jpeg"],
    ["images/guidance/photo.JPEG", "image/jpeg"],
    ["images/general/banner.webp", "image/webp"],
    ["images/general/loop.gif", "image/gif"],
  ])("gives the type of %s", (path, type) => {
    expect(imageContentType(path)).toBe(type);
  });

  it.each([
    "images/policies/diagram.svg",
    "images/policies/page.html",
    "policies/leave.md",
    "images/unknown-section/chart.png",
  ])("gives no type for %s, which isn't an image the sync accepts", (path) => {
    expect(imageContentType(path)).toBeUndefined();
  });
});

describe("imageMatchesExtension", () => {
  it.each([
    ["png", "images/policies/a.png"],
    ["jpg", "images/policies/a.jpg"],
    ["jpg", "images/policies/a.jpeg"],
    ["gif", "images/policies/a.gif"],
    ["webp", "images/policies/a.webp"],
  ] as const)("accepts a real %s file for %s", (type, path) => {
    expect(imageMatchesExtension(path, imageBytes(type))).toBe(true);
  });

  it("refuses a file whose bytes are another type", () => {
    expect(imageMatchesExtension("images/policies/a.png", imageBytes("jpg"))).toBe(false);
    expect(imageMatchesExtension("images/policies/a.gif", imageBytes("png"))).toBe(false);
  });

  it("refuses markup or script named as an image", () => {
    const script = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>");
    expect(imageMatchesExtension("images/policies/a.png", script)).toBe(false);
    expect(imageMatchesExtension("images/policies/a.webp", script)).toBe(false);
  });

  it("refuses an empty file and a RIFF file that isn't WebP", () => {
    expect(imageMatchesExtension("images/policies/a.png", Buffer.alloc(0))).toBe(false);
    const wave = Buffer.from("RIFF\0\0\0\0WAVE");
    expect(imageMatchesExtension("images/policies/a.webp", wave)).toBe(false);
  });
});

describe("imageUrl and imagePathFromUrl", () => {
  it("turns an image's path into the address it is served at, and back", () => {
    expect(imageUrl("images/policies/charts/leave.png")).toBe(
      "/content-assets/policies/charts/leave.png",
    );
    expect(imagePathFromUrl("policies/charts/leave.png")).toBe("images/policies/charts/leave.png");
  });

  it.each([
    "../policies/leave.png",
    "policies/../../secret.png",
    "policies/.hidden.png",
    "policies//leave.png",
    "policies/leave.svg",
    "unknown/leave.png",
    "",
  ])("refuses %j, which is no image's path", (rest) => {
    expect(imagePathFromUrl(rest)).toBeUndefined();
  });
});
