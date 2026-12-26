import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";
import assert from "node:assert/strict";

const root = mkdtempSync(join(tmpdir(), "grid-package-"));
const name = "multi-exchange-grid-planner";
const exec = (file, args, cwd = root) =>
  execFileSync(file, args, { cwd, encoding: "utf8", timeout: 120000 });
try {
  const [pack] = JSON.parse(
    exec(
      "npm",
      ["pack", "--ignore-scripts", "--json", "--pack-destination", root],
      process.cwd(),
    ),
  );
  const tarball = join(root, pack.filename);
  exec("tar", ["-xzf", tarball]);
  for (const { path } of pack.files) {
    assert.match(
      path,
      /^(LICENSE|README\.md|package\.json|dist\/[\w/-]+\.(js|d\.ts))$/,
    );
    const content = readFileSync(join(root, "package", path), "utf8");
    for (const local of [homedir(), process.cwd(), root])
      assert.ok(!content.includes(local), "Local path in " + path);
    assert.doesNotMatch(
      content,
      /-----BEGIN [\w ]*PRIVATE KEY-----|(?:api[_-]?(?:secret|key)|passphrase|password|token)\s*[:=]\s*["'][^"'\n]{8,}["']|(?:ghp_|github_pat_|npm_)[a-zA-Z0-9_]{20,}|\/(?:home|Users|workspace)\/[^/\s]+\//i,
    );
  }
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "grid-smoke", private: true }),
  );
  exec("npm", [
    "install",
    "--ignore-scripts",
    "--no-fund",
    "--no-audit",
    tarball,
  ]);
  const help = exec(join(root, "node_modules", ".bin", name), ["--help"]);
  assert.match(help, /Dry-run by default/);
  exec(process.execPath, [
    "--input-type=module",
    "-e",
    `import {grid,plan,markets,exchanges} from '${name}'; if(exchanges.length!==10||![grid,plan,markets].every(f=>typeof f==='function'))process.exit(1)`,
  ]);
  console.log(
    pack.filename,
    pack.files.length,
    "files inspected. Install, CLI help and ESM import passed.",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
