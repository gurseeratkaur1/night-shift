import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { spawnCommand } from "../src/index.ts";

const ARGUMENTS = [
  "plain", "two words", "", 'say "hi"', "tests/*.test.js", "a&b|c>d<e", "100%PATH%", "^caret!", "(x)", "back\\slash\\",
  'end\\"',
];
const PRINT = "console.log(JSON.stringify(process.argv.slice(2)))";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "gp-command-"));
  const bin = path.join(folder, "a bin");
  await mkdir(bin);
  await writeFile(path.join(folder, "print.js"), PRINT);
  await writeFile(path.join(bin, "print.js"), PRINT);
  // The two launchers that npm writes for a package's command.
  await writeFile(path.join(bin, "shim.cmd"), `@"${process.execPath}" "%~dp0\\print.js" %*\r\n`);
  await writeFile(path.join(bin, "shim"), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/print.js" "$@"\n`);
  await chmod(path.join(bin, "shim"), 0o755);
});
afterAll(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

async function output(command: [string, ...string[]], env = process.env): Promise<unknown> {
  const child = spawnCommand(command, { cwd: folder, env, stdio: ["ignore", "pipe", "inherit"] });
  const [printed] = await Promise.all([text(child.stdout!), once(child, "close")]);
  expect(child.exitCode).toBe(0);
  return JSON.parse(printed);
}

describe("spawnCommand passes arguments unchanged", () => {
  test("to a program", async () => {
    expect(await output(["node", "print.js", ...ARGUMENTS])).toEqual(ARGUMENTS);
  });

  test("to a launcher found through PATH", async () => {
    const env = { ...process.env };
    const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    env[key] = [path.join(folder, "a bin"), env[key]].join(path.delimiter);
    expect(await output(["shim", ...ARGUMENTS], env)).toEqual(ARGUMENTS);
  });

  test("to a launcher named by its path", async () => {
    expect(await output(["./a bin/shim", ...ARGUMENTS])).toEqual(ARGUMENTS);
  });
});

test("a program that does not exist is an error event", async () => {
  const child = spawnCommand(["gp-no-such-program"], { cwd: folder });
  const [error] = await once(child, "error") as [NodeJS.ErrnoException];
  expect(error.code).toBe("ENOENT");
});

test.runIf(process.platform === "win32")("refuses a line break for a launcher", () => {
  expect(() => spawnCommand(["./a bin/shim", "a\nb"], { cwd: folder })).toThrow("line break");
});
