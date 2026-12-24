import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { describeImport, savedLoginValue, siteName } from "./passwords";

describe("saved passwords", () => {
  it("spells the saved-login marker as Rust does", () => {
    const rust = readFileSync(new URL("../../src-tauri/src/browser/automation.rs", import.meta.url), "utf8");
    const prefix = /const SAVED_LOGIN: &str = "([^"]+)"/.exec(rust)?.[1];
    expect(savedLoginValue("x")).toBe(`${prefix}x`);
  });

  it("names a site without its scheme and keeps a port", () => {
    expect(siteName("https://example.com")).toBe("example.com");
    expect(siteName("http://localhost:3000")).toBe("localhost:3000");
  });

  it("says what an import did", () => {
    expect(describeImport({ passwords: 0, known: 0, cookies: 0, skipped: 0 })).toBe("There was nothing to import.");
    expect(describeImport({ passwords: 1, known: 0, cookies: 1200, skipped: 0 })).toBe(
      "Imported 1 password and 1,200 sign-in cookies.",
    );
    expect(describeImport({ passwords: 3, known: 1, cookies: 2, skipped: 4 })).toBe(
      "Imported 3 passwords and 2 sign-in cookies. 1 password already saved here was left as is. 4 couldn’t be read.",
    );
  });
});
