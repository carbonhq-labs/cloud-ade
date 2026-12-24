import { expect, test } from "vitest";

import { badgeColor, nextPress, storeExtension } from "@/lib/extensions";

const ID = "nngceckbapebfimnlniiiahkandclblb";

test("a store page names its extension", () => {
  for (const path of [`bitwarden-password-manage/${ID}`, ID, `bitwarden/${ID}/reviews`, `bitwarden/${ID}?hl=fr#x`]) {
    expect(storeExtension(`https://chromewebstore.google.com/detail/${path}`)).toBe(ID);
  }
});

test("nothing else does", () => {
  for (const url of [
    "https://chromewebstore.google.com/", "https://chromewebstore.google.com/category/extensions", "", "about:blank",
    `https://chromewebstore.google.com.evil.test/detail/x/${ID}`, `http://chromewebstore.google.com/detail/x/${ID}`,
    `https://chromewebstore.google.com/detail/x/${ID}a`, `https://chromewebstore.google.com/search/${ID}`,
  ]) expect(storeExtension(url)).toBeNull();
});

test("a badge with no colour of its own takes Chromium's", () => {
  expect(badgeColor([0, 0, 0, 0])).toBe("#1a73e8");
  expect(badgeColor([41, 78, 95, 255])).toBe("rgb(41 78 95)");
});

test("each press is numbered above the last, and above those before a reload", () => {
  const before = Date.now();
  const first = nextPress();
  expect(first).toBeGreaterThanOrEqual(before);
  expect(nextPress()).toBeGreaterThan(first);
});
