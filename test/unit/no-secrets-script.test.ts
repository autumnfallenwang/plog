import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { check, tgzEntries } from "../../scripts/check-no-secrets";

/** A minimal ustar archive: enough for the reader, which ignores checksums and modes. */
function tgz(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text, "utf8");
    const header = Buffer.alloc(512);
    header.write(name, 0, "utf8");
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124, "utf8");
    header.write("0", 156, "utf8");
    header.write("ustar\0", 257, "utf8");
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const dir = mkdtempSync(join(tmpdir(), "plog-no-secrets-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const leaked = ["by jane", "@", "acme-corp.com"].join("");

describe("check-no-secrets", () => {
  it("reads the files of a .tgz", () => {
    const entries = tgzEntries(tgz({ "package/a.txt": "hello", "package/b.md": "world" }));
    expect(entries).toEqual([
      { name: "package/a.txt", text: "hello" },
      { name: "package/b.md", text: "world" },
    ]);
  });

  it("reports a problem inside a packed file, with its path", () => {
    const file = join(dir, "pkg.tgz");
    writeFileSync(file, tgz({ "package/dist/cli.js": `// ${leaked}` }));
    const report = check([], [file]);
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]).toMatch(/pkg\.tgz!package\/dist\/cli\.js:1: email/);
  });

  it("passes clean folders", () => {
    writeFileSync(join(dir, "ok.md"), "https://openam-<tenant>.id.forgerock.io");
    expect(check([join(dir, "ok.md")], []).problems).toEqual([]);
  });
});
