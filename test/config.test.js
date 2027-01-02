import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// wrangler.jsonc: ganze Kommentarzeilen weg, der Rest ist JSON
const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, ""));

test("Production und Vorschau haben je ihre eigene Datenbank", () => {
  assert.deepEqual(config.d1_databases, [{ binding: "DB", database_name: "nashcalc-db", database_id: "69c793cf-8229-4deb-8fd2-bf382f83c5e0" }]);
  assert.deepEqual(config.previews.d1_databases, [{ binding: "DB", database_name: "nashcalc-preview-db", database_id: "3ab16cea-1b43-4742-b9fb-7da9eac66a2c" }]);
});

test("Jede Anfrage geht zuerst an den Worker", () => {
  assert.equal(config.assets.run_worker_first, true);
});
