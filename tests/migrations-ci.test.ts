import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("committed Drizzle migrations match _journal.json and snapshot files", () => {
  const drizzleDir = path.resolve("drizzle");
  const journalPath = path.join(drizzleDir, "meta", "_journal.json");
  assert.equal(fs.existsSync(journalPath), true, "drizzle/meta/_journal.json should exist");

  const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as {
    dialect: string;
    entries: Array<{ idx: number; tag: string }>;
  };

  assert.equal(journal.dialect, "postgresql");
  assert.ok(journal.entries.length >= 1, "at least one baseline migration should be committed");

  for (const entry of journal.entries) {
    const sqlPath = path.join(drizzleDir, `${entry.tag}.sql`);
    assert.equal(fs.existsSync(sqlPath), true, `missing migration SQL file ${entry.tag}.sql`);
    const sqlText = fs.readFileSync(sqlPath, "utf8").trim();
    assert.ok(sqlText.length > 0, `migration ${entry.tag}.sql should not be empty`);

    const prefix = String(entry.idx).padStart(4, "0");
    const snapshotPath = path.join(drizzleDir, "meta", `${prefix}_snapshot.json`);
    assert.equal(
      fs.existsSync(snapshotPath),
      true,
      `missing Drizzle snapshot ${prefix}_snapshot.json`,
    );
  }
});

test("GitHub Actions CI workflow runs db:check, check, test, and build", () => {
  const ciPath = path.resolve(".github", "workflows", "ci.yml");
  assert.equal(fs.existsSync(ciPath), true, ".github/workflows/ci.yml should exist");
  const workflow = fs.readFileSync(ciPath, "utf8");
  assert.match(workflow, /npm run db:check/);
  assert.match(workflow, /npm run check/);
  assert.match(workflow, /npm test/);
  assert.match(workflow, /npm run build/);
});
