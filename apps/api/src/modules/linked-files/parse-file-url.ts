import { BadRequestException } from "@nestjs/common";

export type Provider = "google_drive" | "dropbox" | "link";

export interface Parsed { provider: Provider; externalId: string | null; url: string }

/** Recognise Drive / Dropbox links; anything else is kept as a plain link. */
export function parseFileUrl(raw: string): Parsed {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new BadRequestException("That doesn't look like a link");
  }
  // Row 124: only web links - a javascript: / data: URL would run when the anchor is clicked.
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new BadRequestException("Only http(s) links can be attached");
  const host = u.hostname.toLowerCase();
  if (host === "drive.google.com" || host === "docs.google.com") {
    const m = u.pathname.match(/\/(?:file|document|spreadsheets|presentation|forms|drawings)\/d\/([^/]+)/) ?? u.pathname.match(/\/folders\/([^/?]+)/);
    const id = m?.[1] ?? u.searchParams.get("id");
    return { provider: "google_drive", externalId: id, url: u.toString() };
  }
  if (host.endsWith("dropbox.com") || host.endsWith("dropboxusercontent.com")) {
    return { provider: "dropbox", externalId: null, url: u.toString() };
  }
  return { provider: "link", externalId: null, url: u.toString() };
}
