import { describe, expect, it } from "vite-plus/test";

import { claudeLaunchArgPathsInFolder } from "./ClaudeLaunchArgPaths.ts";

/** One flag with one value, quoted as the host writes a record's arguments (single quotes). */
const named = (flag: string, value: string) =>
  claudeLaunchArgPathsInFolder(`${flag} '${value}'`).map((path) => path.value);

/** The flags that also take a JSON object as text, and the ones that take a path alone. */
const JSON_FLAGS = ["--settings", "--agents", "--mcp-config"];
const PATH_FLAGS = [
  "--system-prompt-file",
  "--append-system-prompt-file",
  "--debug-file",
  "--add-dir",
  "--plugin-dir",
];

describe("claudeLaunchArgPathsInFolder", () => {
  // CON-234's review: the gate's idea of JSON must be every reader's, or a value it skips as JSON
  // is read as a file of the folder. It keeps only what no reader takes for a folder's file.
  describe.each(JSON_FLAGS)("%s, which takes a file or a JSON object", (flag) => {
    it.each([
      ["[x.json", "an array's opening that does not parse"],
      ["{not json", "an object's opening that does not parse"],
      ['["reviewer"]', "a JSON array, where its reader wants an object"],
      ["team.json", "a relative path"],
      ["", "an empty value"],
    ])("names %j (%s)", (value) => {
      expect(named(flag, value)).toEqual([value]);
    });

    it.each([
      ['{"reviewer":{"description":"r","prompt":"p"}}', "a JSON object"],
      ['  {"model":"opus"}', "a JSON object after spaces"],
      ["/Users/sprocket/team.json", "an absolute path"],
    ])("keeps %j (%s)", (value) => {
      expect(named(flag, value)).toEqual([]);
    });
  });

  describe.each(PATH_FLAGS)("%s, which takes a path alone", (flag) => {
    it.each([
      ["[x.json", "a relative name"],
      ["{not json", "a relative name"],
      ['{"model":"opus"}', "JSON text, which it reads as a file name"],
      ['["reviewer"]', "JSON text, which it reads as a file name"],
      ["notes/append.md", "a relative path"],
    ])("names %j (%s)", (value) => {
      expect(named(flag, value)).toEqual([value]);
    });

    it("keeps an absolute path", () => {
      expect(named(flag, "/Users/sprocket/notes")).toEqual([]);
    });
  });

  it("parses as the adapter does: a value may start with one dash, --add-dir takes several", () => {
    expect(claudeLaunchArgPathsInFolder("--plugin-dir -plugins --agents -team.json")).toEqual([
      { flag: "--agents", value: "-team.json" },
      { flag: "--plugin-dir", value: "-plugins" },
    ]);
    expect(claudeLaunchArgPathsInFolder("--add-dir /srv/sprocket docs ../shared")).toEqual([
      { flag: "--add-dir", value: "docs" },
      { flag: "--add-dir", value: "../shared" },
    ]);
    expect(claudeLaunchArgPathsInFolder("--append-system-prompt-file=notes.md")).toEqual([
      { flag: "--append-system-prompt-file", value: "notes.md" },
    ]);
  });

  it("keeps ~/ only where the adapter reads the file itself, with ~ as the home folder", () => {
    expect(named("--settings", "~/team.json")).toEqual([]);
    expect(named("--append-system-prompt-file", "~/notes.md")).toEqual([]);
    expect(named("--agents", "~/team.json")).toEqual(["~/team.json"]);
    expect(named("--system-prompt-file", "~/prompt.md")).toEqual(["~/prompt.md"]);
  });

  it("names a file flag given with no value, which would reach the CLI bare", () => {
    expect(claudeLaunchArgPathsInFolder("--settings")).toEqual([{ flag: "--settings", value: "" }]);
    expect(claudeLaunchArgPathsInFolder("--plugin-dir")).toEqual([
      { flag: "--plugin-dir", value: "" },
    ]);
    expect(claudeLaunchArgPathsInFolder("--model opus --chrome")).toEqual([]);
    expect(claudeLaunchArgPathsInFolder(undefined)).toEqual([]);
  });
});
