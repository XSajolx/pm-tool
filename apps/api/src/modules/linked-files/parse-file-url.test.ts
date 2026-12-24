import { describe, expect, it } from "vitest";
import { parseFileUrl } from "./parse-file-url.js";

describe("parseFileUrl", () => {
  it("accepts http(s) links and recognises providers", () => {
    expect(parseFileUrl("https://example.com/spec").provider).toBe("link");
    expect(parseFileUrl("http://example.com/a").provider).toBe("link");
    expect(parseFileUrl("https://drive.google.com/file/d/abc123/view")).toMatchObject({ provider: "google_drive", externalId: "abc123" });
    expect(parseFileUrl("https://www.dropbox.com/s/x/file.pdf").provider).toBe("dropbox");
  });

  it("rejects script-capable and other non-web schemes (row 124)", () => {
    for (const url of ["javascript:alert(document.cookie)", "data:text/html,<script>alert(1)</script>", "JavaScript:alert(1)", "vbscript:msgbox(1)", "file:///etc/passwd"]) {
      expect(() => parseFileUrl(url), url).toThrow("Only http(s) links can be attached");
    }
  });

  it("rejects text that isn't a URL", () => {
    expect(() => parseFileUrl("not a link")).toThrow("That doesn't look like a link");
  });
});
