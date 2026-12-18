import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { competitionForecast } from "../server/competition-forecast.js";

// An anonymised league snapshot: two single-division conferences, published
// overall seeds that differ from the table (21 replaced by 19), and a first
// playoff round where seed 7 (entry 28) has already lost.
const league = () => JSON.parse(readFileSync(new URL("./fixtures/published-seed-league.json", import.meta.url)));

test("published playoff seeds drive conference, division and round chances", () => {
  const c = league();
  const rows = new Map(competitionForecast(c, { football: false, drawRate: 0 }).rows.map((row) => [row.entry, row]));
  const seeds = c.settings.conferenceLayout.playoffSeeds;
  // Conference winners are the table leaders, even with fixed seeds.
  assert.equal(rows.get(17).division, 1);
  assert.equal(rows.get(32).division, 1);
  for (const [id, row] of rows) if (![17, 32].includes(id)) assert.equal(row.division, 0);
  // The replacement qualifier can win his conference; the replaced team cannot.
  assert(rows.get(19).conference > 0);
  assert.equal(rows.get(21).conference, 0);
  assert.equal(rows.get(28).status, "eliminated");
  const title = [...rows.values()].reduce((sum, row) => sum + row.title, 0);
  assert(Math.abs(title - 1) < 1e-9);
  for (const [id, row] of rows) {
    assert.equal(row.reach.length, 4);
    assert.equal(row.reach.at(-1), row.title);
    for (let k = 1; k < row.reach.length; k++) assert(row.reach[k] <= row.reach[k - 1]);
    if (!seeds.includes(id) || id === 28) assert(row.reach.every((v) => v === 0));
  }
  // Byes and the completed first-round win are certain.
  for (const id of [17, 18, 29, 32, 27, 25, 19]) assert.equal(rows.get(id).reach[0], 1);
  assert(rows.get(20).reach[0] > 0 && rows.get(20).reach[0] < 1);
  // Each conference has exactly one winner per simulation.
  const sum = (ids) => ids.reduce((n, id) => n + (rows.get(id)?.conference ?? 0), 0);
  const members = c.settings.conferenceLayout.conferences.map((conf) => conf.divisions[0].entries);
  for (const ids of members) assert(Math.abs(sum(ids) - 1) < 1e-9);
});
