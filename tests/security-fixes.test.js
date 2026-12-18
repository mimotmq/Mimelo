// Regression tests for the December 2026 security audit findings.
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/app.js";
import { register, passwordHash, issueLink, getLink } from "../server/auth.js";
import { validateScore } from "../server/scoring.js";
import { validateStagedLayout } from "../server/staged-pickleball.js";
import { organizer } from "../server/db.js";
import { advanceStagedLeagues } from "../server/competitions.js";
import { assertBadgeScope } from "../server/catalog-images.js";

test("a staged layout with an absurd game quota is refused before any schedule is built", () => {
  const started = Date.now();
  for (const games of [{ division: 0, conference: 1e9, cross: 0 }, { division: 1.5, conference: 0, cross: 0 },
    { division: 0, conference: "8", cross: 0 }, { division: 65, conference: 0, cross: 0 }])
    assert.throws(() => validateStagedLayout({ calendar: { weeks: [] }, conferences: [], games }), /0–64 games/);
  assert(Date.now() - started < 1000);
});

test("scores keep only the fields their game renders", () => {
  const teams = { teamA: 1, teamB: 2 };
  const html = '<a href="//evil.example">x</a>';
  const fc = validateScore("fc", "singles", { a: 1, b: 0, ...teams, games: [{ a: html, b: 1 }] });
  assert.equal(fc.score.games, undefined);
  const madden = validateScore("madden", "singles", { a: 7, b: 3, ...teams, games: [{ a: html, b: 1 }] });
  assert.equal(madden.score.games, undefined);
  const tt = validateScore("tt", "singles", { bestOf: 1, target: 11, games: [{ a: 11, b: 4, tb: [html, 1] }] });
  assert.equal(tt.score.games[0].tb, undefined);
  const pickleball = validateScore("pickleball", "doubles", { bestOf: 1, target: 11, pens: [html, "x"], games: [{ a: 11, b: 4 }] });
  assert.equal(pickleball.score.pens, undefined);
  // Football still records a shootout, and Madden still refuses one.
  assert.deepEqual(validateScore("fc", "singles", { a: 1, b: 1, pens: [4, 3], ...teams }).score.pens, [4, 3]);
  assert.throws(() => validateScore("madden", "singles", { a: 3, b: 3, pens: [1, 0], ...teams }));
});

test("revoked approval or admin role removes organizer power and voids issued links", async (t) => {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  const { db } = app;
  const hash = await passwordHash("SecurityFixes!1");
  const site = register(db, { name: "Site Admin", handle: "fix_site" }, hash, null, true);
  const owner = register(db, { name: "Owner", handle: "fix_owner" }, hash);
  db.prepare("UPDATE accounts SET approved=1 WHERE id=?").run(owner.id);
  const account = (id) => db.prepare("SELECT * FROM accounts WHERE id=?").get(id);
  const competition = { owner: owner.id, game: "tt" };
  assert.equal(organizer(db, account(owner.id), competition), true);
  db.prepare("UPDATE accounts SET approved=0 WHERE id=?").run(owner.id);
  assert.equal(organizer(db, account(owner.id), competition), false, "an unapproved owner is no organizer");
  assert.equal(organizer(db, account(site.id), competition), true);

  // A game admin's claim link dies with the role; an invite dies with approval.
  const gameAdmin = register(db, { name: "Game Admin", handle: "fix_admin" }, hash);
  db.prepare("UPDATE accounts SET approved=1 WHERE id=?").run(gameAdmin.id);
  db.prepare("INSERT INTO game_admins(account_id,game) VALUES(?,?)").run(gameAdmin.id, "tt");
  const fill = Number(db.prepare("INSERT INTO players(name,created) VALUES(?,?)").run("Fill-in", Date.now()).lastInsertRowid);
  const claim = new URL(issueLink(db, "claim", fill, account(gameAdmin.id)).url, "http://x").searchParams.get("claim");
  const invite = new URL(issueLink(db, "invite", 0, account(gameAdmin.id)).url, "http://x").searchParams.get("invite");
  assert(getLink(db, claim, "claim"));
  assert(getLink(db, invite, "invite"));
  db.prepare("DELETE FROM game_admins WHERE account_id=?").run(gameAdmin.id);
  assert.throws(() => getLink(db, claim, "claim"), /no longer valid/);
  assert(getLink(db, invite, "invite"), "an approved account may still invite");
  db.prepare("UPDATE accounts SET approved=0 WHERE id=?").run(gameAdmin.id);
  assert.throws(() => getLink(db, invite, "invite"), /no longer valid/);
});

test("an admin of one game cannot change a crest that another game shares", async (t) => {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  const { db } = app;
  const fcAdmin = register(db, { name: "FC Admin", handle: "fix_fc" }, await passwordHash("SecurityFixes!1"));
  db.prepare("INSERT INTO game_admins(account_id,game) VALUES(?,?)").run(fcAdmin.id, "eafc27");
  const user = db.prepare("SELECT * FROM accounts WHERE id=?").get(fcAdmin.id);
  const madden = db.prepare("SELECT code,gender FROM teams WHERE game='madden27' LIMIT 1").get();
  db.prepare("INSERT INTO teams(game,code,name,gender,updated) VALUES('eafc27',?,?,?,?)")
    .run(madden.code, "Clash", madden.gender, Date.now());
  assert.throws(() => assertBadgeScope(db, user, madden), /madden27/);
  db.prepare("INSERT INTO teams(game,code,name,gender,updated) VALUES('eafc27','OWN','Own club','men',?)").run(Date.now());
  assert.doesNotThrow(() => assertBadgeScope(db, user, { code: "OWN", gender: "men" }));
});

test("pending handle and game requests are capped per account", async (t) => {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  const user = register(app.db, { name: "Requester", handle: "fix_requests" }, await passwordHash("SecurityFixes!1"));
  const login = await app.inject({ method: "POST", url: "/api/login", headers: { "x-mimelo-request": "1" },
    payload: { identity: user.handle, password: "SecurityFixes!1" } });
  const headers = { "x-mimelo-request": "1", "x-csrf-token": login.json().csrf,
    cookie: login.cookies.map((cookie) => cookie.name + "=" + cookie.value).join("; ") };
  const post = (url, payload) => app.inject({ method: "POST", url, headers, payload }).then((r) => r.statusCode);
  for (let i = 0; i < 3; i++) {
    assert.equal(await post("/api/me/game-request", { name: "Game " + i }), 200);
    assert.equal(await post("/api/me/handle-request", { handle: "wanted_" + i }), 200);
  }
  assert.equal(await post("/api/me/game-request", { name: "Game 3" }), 429);
  assert.equal(await post("/api/me/handle-request", { handle: "wanted_3" }), 429);
});

test("one staged league that cannot advance does not stop the others", async (t) => {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  const { db } = app;
  const owner = register(db, { name: "Owner", handle: "fix_leagues" }, await passwordHash("SecurityFixes!1"), null, true);
  // A malformed tie-round list makes progress() throw for the first league only.
  const insert = db.prepare("INSERT INTO competitions(game,owner,name,kind,format,state,enrollment,settings,created) VALUES('pickleball',?,?,'league','doubles','active','closed',?,?)");
  for (const [name, extra] of [["Broken", { tieRounds: 5 }], ["Healthy", {}], ["Broken again", { tieRounds: 5 }]])
    insert.run(owner.id, name, JSON.stringify({ conferenceLayout: { preset: "staged-swiss" }, ...extra }), Date.now());
  const error = console.error;
  console.error = () => {};
  t.after(() => { console.error = error; });
  const failed = advanceStagedLeagues(db);
  assert.deepEqual(failed.map(({ id }) => id), [1, 3], "the league after a broken one is still attempted");
});
