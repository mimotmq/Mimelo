import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/app.js";
import { register, passwordHash } from "../server/auth.js";

test("the site competitions page lists ongoing competitions from every game", async (t) => {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  const owner = register(app.db, { name: "Organizer", handle: "directory_owner" }, await passwordHash("Directory!1"), null, true);
  const login = await app.inject({ method: "POST", url: "/api/login", headers: { "x-mimelo-request": "1" },
    payload: { identity: owner.handle, password: "Directory!1" } });
  const headers = { "x-mimelo-request": "1", "x-csrf-token": login.json().csrf,
    cookie: login.cookies.map((cookie) => cookie.name + "=" + cookie.value).join("; ") };
  const fill = app.db.prepare("INSERT INTO players(name,created) VALUES(?,?)");
  const players = Array.from({ length: 4 }, (_, i) => Number(fill.run("Player " + i, Date.now()).lastInsertRowid));
  for (const game of ["tt", "smash"]) {
    const created = await app.inject({ method: "POST", url: "/api/competitions", headers,
      payload: { game, name: game + " cup", kind: "knockout", format: "singles", entries: players.map((id) => [id]) } });
    assert.equal(created.statusCode, 200, created.body);
  }
  app.db.prepare("UPDATE competitions SET state='completed' WHERE game='smash'").run();
  const list = (query) => app.inject({ url: "/api/competitions?" + query, headers }).then((r) => r.json());
  const ongoing = await list("game=all&state=ongoing");
  assert.deepEqual(ongoing.rows.map((c) => c.game), ["tt"]);
  assert.equal(ongoing.total, 1);
  assert.equal((await list("game=all")).total, 2);
  assert.equal((await list("game=smash")).total, 1);
  const page = await app.inject({ url: "/competitions.html" });
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /js\/competitions\.js/);
});
