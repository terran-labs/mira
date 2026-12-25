import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractClosableIssues, shouldCloseIssue } from "./issue-hygiene.mjs";

describe("extractClosableIssues", () => {
  it("parses standard and multi-issue explicit closing keywords", () => {
    const res = extractClosableIssues(
      "Land terrain fix\n\nCloses #190, #209 and #212\nFixes #223 #224\nResolves: #157",
    );
    assert.deepEqual([...res.explicit].sort((a, b) => a - b), [157, 190, 209, 212, 223, 224]);
    assert.deepEqual([...res.shorthand], []);
  });

  it("ends a list of numbers with its line, so an issue named on the next line stays open", () => {
    for (const message of [
      "Release notes\n\nCloses #1023\n#838 stays open",
      "Release notes\r\n\r\nCloses #1023\r\n#838 stays open",
      "Release notes\n\nCloses #1023,\n#838 stays open",
      "Release notes\n\nCloses #1023 and\n#838 stays open",
      "Release notes\n\nCloses #1023\n\nWhat this closes\n#838 stays open",
    ]) {
      assert.deepEqual([...extractClosableIssues(message).explicit], [1023], JSON.stringify(message));
    }
  });

  it("parses Mira batch merge commit parenthetical issue lists as shorthand", () => {
    const res = extractClosableIssues(
      "Merge feat/astra-world-pads-water-springs (#190 #209 #212 #223)",
    );
    assert.deepEqual([...res.explicit], []);
    assert.deepEqual([...res.shorthand].sort((a, b) => a - b), [190, 209, 212, 223]);
  });

  it("parses single-commit trailing parenthetical issue tags as shorthand", () => {
    const res = extractClosableIssues("Gear leaves from cockpit (#87, #86)");
    assert.deepEqual([...res.explicit], []);
    assert.deepEqual([...res.shorthand].sort((a, b) => a - b), [86, 87]);
  });

  it("ignores incidental prose references, WIP commits, Revert commits, and ambiguous ranges", () => {
    assert.deepEqual(
      [...extractClosableIssues("Align ocean haze with #173 skybox fog\n\nBuilds on #202").explicit],
      [],
    );
    assert.deepEqual(
      [...extractClosableIssues("Align ocean haze with #173 skybox fog\n\nBuilds on #202").shorthand],
      [],
    );
    assert.deepEqual(
      [...extractClosableIssues("WIP checkpoint: merge Voice panel (#156)").shorthand],
      [],
    );
    assert.deepEqual(
      [...extractClosableIssues('Revert "Fix minimap (#224)"\n\nCloses #224').explicit],
      [],
    );
    assert.deepEqual(
      [...extractClosableIssues("Fix batch (#102-#107)").shorthand],
      [],
    );
  });
});

describe("shouldCloseIssue", () => {
  it("protects needs-owner and factory:blocked issues from shorthand auto-close", () => {
    assert.equal(
      shouldCloseIssue({ state: "open", labels: [{ name: "needs-owner" }] }, "shorthand"),
      false,
    );
    assert.equal(
      shouldCloseIssue({ state: "open", labels: [{ name: "factory:blocked" }] }, "shorthand"),
      false,
    );
    assert.equal(
      shouldCloseIssue({ state: "open", labels: [{ name: "needs-owner" }] }, "explicit"),
      true,
    );
    assert.equal(
      shouldCloseIssue({ state: "open", labels: [{ name: "built-unshipped" }] }, "shorthand"),
      true,
    );
    assert.equal(
      shouldCloseIssue({ state: "open", pull_request: {}, labels: [] }, "explicit"),
      false,
    );
  });
});
