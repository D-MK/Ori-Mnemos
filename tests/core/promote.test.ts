import { describe, it, expect } from "vitest";
import {
  injectFooters,
  computePromotion,
  MAX_FOOTER_LINKS,
} from "../../src/core/promote.js";
import type { VaultIndex } from "../../src/core/linkdetect.js";
import type { ProjectKeywordConfig } from "../../src/core/classify.js";

function countFooterLinks(body: string): number {
  // Count only "Relevant Notes" entries, ignoring the "Areas" section.
  return extractFooterTitles(body).length;
}

function extractFooterTitles(body: string): string[] {
  const start = body.indexOf("Relevant Notes:");
  if (start === -1) return [];
  const after = body.slice(start + "Relevant Notes:".length);
  const titles: string[] = [];
  for (const line of after.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const match = trimmed.match(/^-\s+\[\[([^\]]+)\]\]/);
    if (match) {
      titles.push(match[1]);
      continue;
    }
    if (trimmed.startsWith("- ")) continue;
    break;
  }
  return titles;
}

function makeBloatedFooter(titles: string[]): string {
  const lines = titles.map((t) => `- [[${t}]]`).join("\n");
  return `Some body content.\n\nRelevant Notes:\n${lines}\n\nAreas:\n- [[map-of-things]]\n`;
}

function emptyVaultIndex(titles: string[]): VaultIndex {
  return {
    titles,
    frontmatter: new Map(),
    graph: { outgoing: new Map(), incoming: new Map() },
  };
}

const projectConfig: ProjectKeywordConfig = {
  known_projects: [],
  keywords: {},
};

describe("injectFooters — OML-2 cap + sanitization", () => {
  it("hard-caps footer links to MAX_FOOTER_LINKS (5)", () => {
    const links = Array.from({ length: 12 }, (_, i) => `note-${i}`);
    const result = injectFooters("Body.", [], links, links);
    expect(countFooterLinks(result)).toBe(MAX_FOOTER_LINKS);
    expect(MAX_FOOTER_LINKS).toBe(5);
  });

  it("drops links whose target note is not in validTitles", () => {
    const links = ["real-a", "ghost-b", "real-c", "ghost-d", "real-e"];
    const validTitles = new Set(["real-a", "real-c", "real-e"]);
    const result = injectFooters("Body.", [], links, validTitles);
    const titles = extractFooterTitles(result);
    expect(titles).toEqual(["real-a", "real-c", "real-e"]);
    expect(titles).not.toContain("ghost-b");
    expect(titles).not.toContain("ghost-d");
  });

  it("rebounds a bloated 60-link existing footer down to 5", () => {
    const existingTitles = Array.from({ length: 60 }, (_, i) => `legacy-${i}`);
    const bloated = makeBloatedFooter(existingTitles);
    expect(countFooterLinks(bloated)).toBe(60);
    const result = injectFooters(bloated, [], [], existingTitles);
    expect(countFooterLinks(result)).toBe(MAX_FOOTER_LINKS);
  });

  it("never emits a wiki-link to a non-existent note when validTitles is supplied", () => {
    const existing = ["ghost-1", "ghost-2", "ghost-3"];
    const bloated = makeBloatedFooter(existing);
    const result = injectFooters(bloated, [], ["also-ghost"], new Set<string>());
    expect(extractFooterTitles(result)).toEqual([]);
    expect(result).not.toContain("[[ghost-1]]");
    expect(result).not.toContain("[[also-ghost]]");
  });

  it("orders new links before existing so ranked suggestions survive the cap", () => {
    const existing = ["legacy-a", "legacy-b", "legacy-c", "legacy-d", "legacy-e"];
    const bloated = makeBloatedFooter(existing);
    const fresh = ["fresh-1", "fresh-2"];
    const valid = [...existing, ...fresh];
    const result = injectFooters(bloated, [], fresh, valid);
    const titles = extractFooterTitles(result);
    expect(titles.slice(0, 2)).toEqual(["fresh-1", "fresh-2"]);
    expect(titles).toHaveLength(MAX_FOOTER_LINKS);
  });

  it("dedupes when the same title appears in both new and existing", () => {
    const existing = ["a", "b", "c"];
    const bloated = makeBloatedFooter(existing);
    const result = injectFooters(bloated, [], ["a"], ["a", "b", "c"]);
    const titles = extractFooterTitles(result);
    expect(titles).toEqual(["a", "b", "c"]);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("still caps even when validTitles is omitted (backwards-compat call)", () => {
    const links = Array.from({ length: 20 }, (_, i) => `n${i}`);
    const result = injectFooters("Body.", [], links);
    expect(countFooterLinks(result)).toBe(MAX_FOOTER_LINKS);
  });

  it("produces no footer at all when every link is a placeholder and no areas given", () => {
    const result = injectFooters("Body.", [], ["ghost"], new Set<string>());
    expect(result).not.toContain("Relevant Notes:");
    expect(result).not.toContain("Areas:");
  });
});

describe("computePromotion — footer end-to-end", () => {
  it("yields a promoted body with at most 5 footer links and zero placeholders", () => {
    const existingTitles = Array.from({ length: 30 }, (_, i) => `note-${i}`);
    const vaultIndex = emptyVaultIndex(existingTitles);

    const body = "Some inbox content body text without prior footers.";
    const result = computePromotion({
      inboxPath: "/tmp/inbox/sample-note.md",
      frontmatter: { status: "inbox" },
      body,
      existingTitles,
      vaultIndex,
      overrides: {
        // mix real + placeholder override links; placeholders MUST be dropped
        links: ["note-0", "made-up-ghost", "note-1"],
      },
      projectConfig,
      mapRouting: {},
      defaultArea: "default-map",
    });

    const titles = extractFooterTitles(result.updatedBody);
    expect(titles.length).toBeLessThanOrEqual(MAX_FOOTER_LINKS);
    expect(titles).not.toContain("made-up-ghost");
    for (const title of titles) {
      expect(existingTitles).toContain(title);
    }
  });

  it("shrinks an already-bloated re-promotion footer back to the cap", () => {
    const existingTitles = Array.from({ length: 80 }, (_, i) => `prior-${i}`);
    const vaultIndex = emptyVaultIndex(existingTitles);
    const bloatedBody = makeBloatedFooter(existingTitles.slice(0, 60));

    const result = computePromotion({
      inboxPath: "/tmp/inbox/rerun.md",
      frontmatter: { status: "inbox" },
      body: bloatedBody,
      existingTitles,
      vaultIndex,
      overrides: {},
      projectConfig,
      mapRouting: {},
      defaultArea: "default-map",
    });

    expect(countFooterLinks(result.updatedBody)).toBeLessThanOrEqual(
      MAX_FOOTER_LINKS
    );
  });

  it("drops every footer link when the vault has no matching titles at all", () => {
    const vaultIndex = emptyVaultIndex([]);
    const bloatedBody = makeBloatedFooter([
      "dead-1",
      "dead-2",
      "dead-3",
    ]);

    const result = computePromotion({
      inboxPath: "/tmp/inbox/orphan.md",
      frontmatter: { status: "inbox" },
      body: bloatedBody,
      existingTitles: [],
      vaultIndex,
      overrides: { links: ["also-dead"] },
      projectConfig,
      mapRouting: {},
      defaultArea: "default-map",
    });

    expect(extractFooterTitles(result.updatedBody)).toEqual([]);
    expect(result.updatedBody).not.toContain("[[dead-1]]");
    expect(result.updatedBody).not.toContain("[[also-dead]]");
  });
});
