import { describe, expect, it } from "vite-plus/test";

import { claudeLaunchArgPathsInFolder } from "./ClaudeLaunchArgPaths.ts";

describe("claudeLaunchArgPathsInFolder", () => {
  it("names every file flag's relative value, each as the CLI is handed it", () => {
    expect(
      claudeLaunchArgPathsInFolder(
        [
          "--settings .claude/team.json",
          "--agents team.json",
          "--mcp-config .mcp.json",
          "--system-prompt-file prompt.md",
          "--append-system-prompt-file=notes/append.md",
          "--debug-file logs/debug.txt",
          "--add-dir docs ../shared",
          "--plugin-dir plugins",
        ].join(" "),
      ),
    ).toEqual([
      { flag: "--settings", value: ".claude/team.json" },
      { flag: "--agents", value: "team.json" },
      { flag: "--mcp-config", value: ".mcp.json" },
      { flag: "--system-prompt-file", value: "prompt.md" },
      { flag: "--append-system-prompt-file", value: "notes/append.md" },
      { flag: "--debug-file", value: "logs/debug.txt" },
      { flag: "--add-dir", value: "docs" },
      { flag: "--add-dir", value: "../shared" },
      { flag: "--plugin-dir", value: "plugins" },
    ]);
  });

  it("parses as the adapter does: a value may start with one dash", () => {
    expect(claudeLaunchArgPathsInFolder("--plugin-dir -plugins --agents -team.json")).toEqual([
      { flag: "--agents", value: "-team.json" },
      { flag: "--plugin-dir", value: "-plugins" },
    ]);
  });

  it("names no absolute path, no JSON text, and a home path only where the CLI gets it as written", () => {
    expect(
      claudeLaunchArgPathsInFolder(
        [
          "--settings '{\"model\":\"opus\"}'",
          "--agents '{\"reviewer\":{\"description\":\"r\",\"prompt\":\"p\"}}'",
          "--mcp-config /Users/sprocket/.mcp.json",
          "--add-dir /srv/sprocket",
          "--plugin-dir=/Users/sprocket/plugins",
          "--append-system-prompt-file ~/notes.md",
          "--model opus",
        ].join(" "),
      ),
    ).toEqual([]);
    // The adapter reads --settings itself, with ~ as home; the CLI reads --agents as written.
    expect(claudeLaunchArgPathsInFolder("--settings ~/team.json --agents ~/team.json")).toEqual([
      { flag: "--agents", value: "~/team.json" },
    ]);
    expect(claudeLaunchArgPathsInFolder(undefined)).toEqual([]);
    expect(claudeLaunchArgPathsInFolder("--settings")).toEqual([]);
  });
});
