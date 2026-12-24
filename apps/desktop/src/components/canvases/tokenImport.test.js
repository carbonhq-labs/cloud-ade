import { afterEach, expect, it } from "vitest";
import { execute } from "./documentCommands.js";

afterEach(() => { delete globalThis.parseCanvasYaml; });

it("imports a token file with the host's YAML parser, and its tokens already read without one", () => {
  const add = (raw, input) => JSON.parse(execute(raw, '{"group":"token","args":{"op":"import"}}', input));
  const empty = '{"version":1,"elements":[]}';
  globalThis.parseCanvasYaml = () => '{"colors":{"primary":"#667788"}}';
  const { tokens } = JSON.parse(add(empty, "---\ncolors:\n  primary: '#667788'\n---\n").content);
  expect(tokens).toMatchObject([{ kind: "Color", value: "#667788" }]);

  delete globalThis.parseCanvasYaml;
  const read = JSON.stringify(tokens);
  const { data, content } = add(empty, read);
  expect(data.ids).toEqual([tokens[0].id]);
  expect(add(content, read).data.ids).toEqual([]);
});
