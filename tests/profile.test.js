import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { createApp } from "../server/app.js";
import { register, passwordHash } from "../server/auth.js";
import { upgradeRatings } from "../server/matches.js";

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "mimelo-profile-"));
  const app = await createApp({ database: ":memory:", uploads: dir });
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const hash = await passwordHash("ProfileTestPassword!");
  const users = [0, 1, 2, 3].map((i) =>
    register(
      app.db,
      { name: "Profile Player " + i, handle: "profiletest" + i },
      hash,
      null,
      i === 0,
    ),
  );
  const sessions = [];
  for (const user of users) {
    const login = await app.inject({
      method: "POST",
      url: "/api/login",
      headers: { "x-mimelo-request": "1" },
      payload: { identity: user.handle, password: "ProfileTestPassword!" },
    });
    sessions.push({
      cookie: login.cookies.map((c) => c.name + "=" + c.value).join("; "),
      "x-csrf-token": login.json().csrf,
      "x-mimelo-request": "1",
    });
  }
  async function call(index, method, url, payload, status = 200) {
    const response = await app.inject({
      method,
      url,
      headers: index == null ? {} : sessions[index],
      ...(payload === undefined ? {} : { payload }),
    });
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  }
  const match = () => ({
    format: "singles",
    sides: [[users[1].player_id], [users[2].player_id]],
    score: { bestOf: 1, games: [{ a: 6, b: 2 }] },
  });
  return { app, users, sessions, call, match };
}

test("player summaries contain actual activity and remove voided-only game records", async (t) => {
  const { users, call, match } = await setup(t);
  const path = "/api/players/" + users[1].player_id;
  assert.deepEqual((await call(null, "GET", path)).records, []);
  const m = await call(1, "POST", "/api/games/tennis/matches", {
    ...match(),
    elo_enabled: false,
  });
  let profile = await call(null, "GET", path);
  assert.deepEqual(profile.ratings, []);
  assert.equal(profile.records.length, 1);
  assert.equal(profile.records[0].game, "tennis");
  assert.equal(profile.records[0].pending, 1);
  await call(0, "POST", `/api/matches/${m.id}/accept`, { revision: 1 });
  profile = await call(null, "GET", path);
  assert.equal(profile.records[0].accepted, 1);
  assert.equal(profile.records[0].w, 1);
  assert.deepEqual(profile.ratings, []);
  assert.deepEqual(
    (await call(null, "GET", "/api/players?game=tennis")).rows
      .map((p) => p.id)
      .sort(),
    [users[1].player_id, users[2].player_id].sort(),
  );
  assert.equal(
    (await call(null, "GET", "/api/players?game=pickleball")).total,
    0,
  );
  const directory = await call(null, "GET", "/api/players");
  assert.deepEqual(
    directory.rows.find((p) => p.id === users[1].player_id).records,
    profile.records,
  );
  await call(0, "DELETE", `/api/matches/${m.id}`, { revision: 1 });
  assert.deepEqual((await call(null, "GET", path)).records, []);
});

test("ranking markers are admin-managed and compose with provisional visibility", async (t) => {
  const { app, users, call, match } = await setup(t);
  const [, a, b] = users.map((user) => user.player_id);
  const path = (player) => `/api/admin/players/${player}/markers`;
  await call(1, "PATCH", path(a), { markers: ["UVA"] }, 403);
  await call(0, "PATCH", path(a), { markers: ["Other"] }, 400);
  app.db.prepare("INSERT INTO game_admins(account_id,game) VALUES(?,'tennis')").run(users[3].id);
  await call(3, "PATCH", path(a), { markers: ["UVA", "DC"] });
  await call(1, "PATCH", "/api/me", { profile: { bio: "Player bio", markers: [] } });
  const m = await call(1, "POST", "/api/games/tennis/matches", match());
  await call(0, "POST", `/api/matches/${m.id}/accept`, { revision: 1 });
  await call(0, "POST", `/api/matches/${m.id}/elo`, { revision: 1 });
  const ranks = async (groups, provisional = 1) => (await call(null, "GET",
    `/api/games/tennis/rankings?groups=${groups}&provisional=${provisional}`)).rows;
  assert.deepEqual((await ranks("UVA,DC")).map((row) => row.player_id), [a]);
  const tagged = await call(null, "GET", "/api/players?groups=UVA,DC&limit=1");
  assert.equal(tagged.total, 1);
  assert.deepEqual(tagged.rows.map((row) => row.id), [a]);
  assert.equal((await call(null, "GET", "/api/players?groups=Other&limit=1&offset=1")).total, 3);
  assert.deepEqual((await call(null, "GET", "/api/players?groups=UVA&q=profiletest2")).rows, []);
  await call(null, "GET", "/api/players?groups=unknown", undefined, 400);
  assert.deepEqual((await ranks("Other")).map((row) => row.player_id), [b]);
  assert.deepEqual(await ranks("UVA,DC,Other", 0), []);
  assert.deepEqual(await ranks(""), []);
  await call(0, "PATCH", path(a), { markers: [] });
  assert.equal((await ranks("Other")).length, 2);
  const bulk = "/api/admin/players/markers";
  await call(3, "PATCH", bulk, { marker: "UVA", players: [a, b], enabled: true }, 403);
  await call(0, "PATCH", path(a), { markers: ["DC"] });
  await call(0, "PATCH", bulk, { marker: "UVA", players: [a, b, 999999], enabled: true }, 404);
  assert.deepEqual(await ranks("UVA"), []);
  assert.deepEqual(await call(0, "PATCH", bulk, { marker: "UVA", players: [a, b, a], enabled: true }), { changed: 2 });
  assert.equal((await ranks("UVA")).length, 2);
  assert.deepEqual(await call(0, "PATCH", bulk, { marker: "UVA", players: [a, b], enabled: false }), { changed: 2 });
  const saved = await call(null, "GET", `/api/players/${a}`);
  assert.deepEqual(saved.profile.markers, ["DC"]);
  assert.equal(saved.profile.bio, "Player bio");
});

test("Elo rankings renumber after filtering provisional players, including on later pages", async (t) => {
  const { users, call } = await setup(t);
  const [, leader, established, provisional] = users.map((user) => user.player_id);
  for (const opponent of [...Array(8).fill(established), provisional]) {
    const match = await call(0, "POST", "/api/games/tennis/matches", {
      sides: [[leader], [opponent]],
      score: { bestOf: 1, games: [{ a: 6, b: 2 }] },
    });
    await call(0, "POST", `/api/matches/${match.id}/accept`, { revision: 1 });
    await call(0, "POST", `/api/matches/${match.id}/elo`, { revision: 1 });
  }
  const ranks = async (query) => (await call(null, "GET", `/api/games/tennis/rankings?${query}`)).rows
    .map((row) => [row.player_id, row.rank]);
  assert.deepEqual(await ranks("provisional=0"), [[leader, 1], [established, 2]]);
  assert.deepEqual(await ranks("provisional=0&limit=1&offset=1"), [[established, 2]]);
  assert.deepEqual(await ranks("provisional=1"), [[leader, 1], [provisional, 2], [established, 3]]);
});

test("public player names follow the profile photo permission across record views", async (t) => {
  const { app, users, call, match } = await setup(t);
  const [owner, a, b, spectator] = users.map((user) => user.player_id);
  const rename = app.db.prepare("UPDATE players SET name=? WHERE id=?");
  rename.run("Mimo", owner);
  rename.run("Mohammad Alcheikh Ali", a);
  rename.run("Béatrice Émond", b);
  app.db.prepare("UPDATE accounts SET approved=0 WHERE player_id=?").run(spectator);
  for (let i = 0; i < 2; i++) {
    const m = await call(0, "POST", "/api/games/tennis/matches", match());
    await call(0, "POST", `/api/matches/${m.id}/accept`, { revision: 1 });
    await call(0, "POST", `/api/matches/${m.id}/elo`, { revision: 1 });
  }
  const league = await call(0, "POST", "/api/competitions", {
    game: "tennis",
    name: "Summer Tennis League",
    kind: "league",
    entries: [[a], [b]],
    settings: { bestOf: 1 },
  });
  const draw = await call(0, "POST", `/api/competitions/${league.id}/draw`, {});
  const result = await call(0, "POST", "/api/games/tennis/matches", {
    fixture: draw.fixtures[0].id,
    score: match().score,
  });
  await call(0, "POST", `/api/matches/${result.id}/accept`, { revision: 1 });
  const headToHead = `/api/players/${a}/head-to-head?game=tennis&opponent=${b}`;
  for (const viewer of [null, 3]) {
    const get = (url) => call(viewer, "GET", url);
    assert.equal((await get(`/api/players/${a}`)).name, "Mohammad A");
    assert.equal((await get(`/api/players/${owner}`)).name, "Mimo");
    assert.equal((await get("/api/players?q=Alcheikh")).total, 0);
    assert.equal((await get("/api/players?q=Mohammad%20A")).rows[0].id, a);
    assert.equal((await get("/api/matches?game=tennis&q=Alcheikh")).total, 0);
    assert.equal((await get("/api/matches?game=tennis&q=Mohammad%20A")).total, 3);
    assert.deepEqual((await get(headToHead)).sides.map((p) => p.name), ["Mohammad A", "Béatrice É"]);
    for (const url of [
      "/api/recent-results",
      "/api/games/tennis/rankings",
      `/api/competitions/${league.id}`,
      `/api/matches/${result.id}`,
    ]) {
      const payload = JSON.stringify(await get(url));
      assert.match(payload, /Mohammad A/);
      assert.doesNotMatch(payload, /Alcheikh Ali|Émond/);
    }
    assert.equal((await get(`/api/competitions/${league.id}`)).name, "Summer Tennis League");
  }
  assert.equal((await call(1, "GET", `/api/players/${a}`)).name, "Mohammad Alcheikh Ali");
  assert.equal((await call(1, "GET", "/api/players?q=Alcheikh")).total, 1);
  assert.equal((await call(1, "GET", headToHead)).sides[1].name, "Béatrice Émond");
});

test("football, Smash and doubles profiles use accepted scores for sport-specific stats", async (t) => {
  const { users, call } = await setup(t);
  const [a, b, c, d] = users.map((user) => user.player_id);
  const record = (game, format = "singles") =>
    call(null, "GET", `/api/players/${b}/record?game=${game}&format=${format}`);
  const submit = (game, score, sides, format = "singles") =>
    call(0, "POST", `/api/games/${game}/matches`, { score, sides, format });
  const accept = (match) =>
    call(0, "POST", `/api/matches/${match.id}/accept`, { revision: 1 });

  const club = async (name, code) => {
    await call(0, "POST", "/api/teams/eafc27", { name, code, overall: 80 });
    return (await call(null, "GET", `/api/teams/eafc27?q=${code}`)).rows[0].id;
  };
  const home = await club("Cobalt", "CBT"),
    visitor = await club("Scarlet", "SCL");
  await accept(await submit("eafc27", { a: 4, b: 2, teamA: home, teamB: visitor }, [[b], [c]]));
  await accept(await submit("eafc27", { a: 2, b: 2, teamA: visitor, teamB: home, pens: [7, 6] }, [[c], [b]]));
  await submit("eafc27", { a: 9, b: 0, teamA: visitor, teamB: home }, [[b], [c]]);
  const football = await record("eafc27");
  assert.deepEqual(
    [football.goals_for, football.goals_against, football.goal_difference],
    [6, 4, 2],
  );
  assert.deepEqual(football.teams.map(({ id, appearances }) => [id, appearances]), [[home, 2]]);

  const game = (a, b, fighters, extra) => ({ a, b, fighters, stage: "Battlefield", ...extra });
  await accept(await submit("smash", { bestOf: 3, games: [
    game(3, 1, ["Mario", "Link"]),
    game(2, 3, ["Samus", "Link"]),
    game(2, 2, ["1", "Link"], { suddenDeath: true, winner: 0 }),
  ] }, [[b], [c]]));
  await accept(await submit("smash", { bestOf: 1, games: [
    game(6, 1, ["Mario", "Link", "Zelda", "Samus"]),
  ] }, [[a, c], [d, b]], "doubles"));
  const smash = await record("smash");
  assert.deepEqual(smash.games, { played: 3, w: 2, l: 1 });
  assert.deepEqual(smash.fighters.map(({ name, appearances, w, l }) => [name, appearances, w, l]), [
    ["Mario", 2, 2, 0], ["Samus", 1, 0, 1],
  ]);
  assert.deepEqual((await record("smash", "doubles")).fighters.map(({ name }) => name), ["Samus"]);

  for (const sport of ["tennis", "pickleball"]) {
    const score = sport === "tennis"
      ? { bestOf: 1, games: [{ a: 6, b: 3 }] }
      : { bestOf: 1, target: 11, games: [{ a: 11, b: 7 }] };
    await accept(await submit(sport, score, [[b, c], [a, d]], "doubles"));
    await accept(await submit(sport, score, [[a, d], [c, b]], "doubles"));
    await accept(await submit(sport, score, [[b, a], [c, d]], "doubles"));
    await submit(sport, score, [[b, d], [a, c]], "doubles");
    const { partners } = await record(sport, "doubles");
    assert.deepEqual(partners.map(({ id, appearances }) => [id, appearances]), [[c, 2], [a, 1]]);
    assert.equal((await record(sport)).partners, undefined);
  }
});

test("established peaks begin at match eight, exclude earlier highs, and migrate without changing Elo", async (t) => {
  const { app, users, call, match } = await setup(t);
  const matches = [];
  const profile = async () =>
    call(null, "GET", "/api/players/" + users[1].player_id);
  for (let i = 0; i < 9; i++) {
    const input = match();
    if (i >= 7) input.score.games = [{ a: 2, b: 6 }];
    const m = await call(1, "POST", "/api/games/tennis/matches", input);
    matches.push(m);
    await call(0, "POST", `/api/matches/${m.id}/accept`, { revision: 1 });
    await call(0, "POST", `/api/matches/${m.id}/elo`, { revision: 1 });
    const rating = (await profile()).ratings[0];
    if (i < 7) assert.equal(rating.peak, null);
    else if (i === 7) assert.equal(rating.peak, rating.elo);
  }
  const history = app.db
    .prepare("SELECT * FROM ledger WHERE player_id=? ORDER BY match_id")
    .all(users[1].player_id);
  const expected = history[7].after;
  assert(
    history[6].after > expected,
    "The provisional high must exceed the established peak in this scenario.",
  );
  assert.equal((await profile()).ratings[0].peak, expected);
  const ledger = app.db
    .prepare("SELECT * FROM ledger ORDER BY match_id,player_id")
    .all();
  app.db.prepare("UPDATE ratings SET peak=9999").run();
  app.db.prepare("DELETE FROM migrations WHERE version=4").run();
  upgradeRatings(app.db);
  assert.deepEqual(
    app.db.prepare("SELECT * FROM ledger ORDER BY match_id,player_id").all(),
    ledger,
  );
  assert.equal((await profile()).ratings[0].peak, expected);
  await call(0, "DELETE", `/api/matches/${matches[0].id}`, { revision: 1 });
  assert.equal((await profile()).ratings[0].provisional, false);
  await call(0, "DELETE", `/api/matches/${matches[1].id}`, { revision: 1 });
  assert.equal((await profile()).ratings[0].peak, null);
});

test("nationalities are optional, limited to two different countries, and included with match participants", async (t) => {
  const { users, call, match } = await setup(t);
  const saved = await call(1, "PATCH", "/api/me", {
    profile: { nationalities: ["Lebanon", "Syria"] },
  });
  assert.deepEqual(saved.profile.nationalities, ["Lebanon", "Syria"]);
  assert.equal(saved.profile.nationality, "Lebanon");
  for (const nationalities of [
    ["Lebanon", "Syria", "France"],
    ["Lebanon", "Lebanon"],
    ["Not a country"],
  ])
    await call(1, "PATCH", "/api/me", { profile: { nationalities } }, 400);
  const m = await call(1, "POST", "/api/games/tennis/matches", match());
  assert.deepEqual(
    m.participants.find((p) => p.id === users[1].player_id).nationalities,
    ["Lebanon", "Syria"],
  );
  const cleared = await call(1, "PATCH", "/api/me", {
    profile: { nationalities: [] },
  });
  assert.equal(cleared.profile.nationality, "");
  assert.deepEqual(cleared.profile.nationalities, []);
});

test("site admins can grant and revoke access to profile pictures and match recording", async (t) => {
  const { app, users, sessions, call, match } = await setup(t);
  const fill = await call(0, "POST", "/api/players", { name: "Photo Fill-in" });
  const png = await sharp({
    create: { width: 12, height: 12, channels: 4, background: "#5daaff" },
  })
    .png()
    .toBuffer();
  async function upload(index, id, data = png) {
    const boundary = "profile-photo-test";
    return app.inject({
      method: "POST",
      url: `/api/admin/players/${id}/photo`,
      headers: {
        ...sessions[index],
        "content-type": "multipart/form-data; boundary=" + boundary,
      },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="photo.png"\r\nContent-Type: image/png\r\n\r\n`,
        ),
        data,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
  }
  assert.equal((await upload(1, fill.id)).statusCode, 403);
  const response = await upload(0, fill.id);
  assert.equal(response.statusCode, 200, response.body);
  const { photo } = response.json();
  const profile = "/api/players/" + fill.id;
  const photoRequest = (index, method = "GET") =>
    app.inject({ method, url: photo, headers: sessions[index] });
  assert.equal((await call(null, "GET", profile)).photo, null);
  assert.equal((await photoRequest()).statusCode, 404);
  assert.equal((await call(1, "GET", profile)).photo, photo);
  const image = await photoRequest(1);
  assert.equal(image.statusCode, 200);
  assert.equal(image.headers["cache-control"], "private, no-store");
  assert.equal((await sharp(image.rawPayload).metadata()).format, "webp");
  const approval = `/api/admin/accounts/${users[1].id}/approval`;
  const record = "/api/games/tennis/matches";
  await call(1, "PATCH", approval, { approved: false }, 403);
  await call(0, "PATCH", approval, { approved: "false" }, 400);
  await call(0, "PATCH", approval, { approved: false });
  assert.equal((await call(1, "GET", "/api/me")).user.approved, false);
  assert.equal((await call(1, "GET", profile)).photo, null);
  assert.equal((await photoRequest(1)).statusCode, 404);
  assert.equal((await photoRequest(1, "HEAD")).statusCode, 404);
  await call(1, "POST", record, match(), 403);
  await call(0, "PATCH", approval, { approved: true });
  assert.equal((await call(1, "GET", profile)).photo, photo);
  assert.equal((await photoRequest(1)).statusCode, 200);
  await call(1, "POST", record, match());

  const adminApproval = `/api/admin/accounts/${users[0].id}/approval`;
  await call(0, "PATCH", adminApproval, { approved: false });
  assert.equal((await call(0, "GET", profile)).photo, null);
  assert.equal((await photoRequest(0)).statusCode, 404);
  await call(0, "POST", record, match(), 403);
  await call(0, "PATCH", adminApproval, { approved: true });

  assert.equal(
    (await upload(0, fill.id, Buffer.from("not an image"))).statusCode,
    400,
  );
  assert.equal((await call(1, "GET", profile)).photo, photo);
  await call(
    1,
    "DELETE",
    `/api/admin/players/${fill.id}/photo`,
    undefined,
    403,
  );
  await call(0, "DELETE", `/api/admin/players/${fill.id}/photo`);
  assert.equal((await call(1, "GET", profile)).photo, null);
  assert.equal((await photoRequest(1)).statusCode, 404);
  await call(0, "POST", "/api/admin/roles", {
    account: users[3].id,
    game: "tennis",
    enabled: true,
  });
  assert.equal((await upload(3, users[1].player_id)).statusCode, 200);
});

test("site admins can change a username without moving the profile or ending the session", async (t) => {
  const { app, users, call } = await setup(t);
  const [, player] = users;
  const path = `/api/admin/accounts/${player.id}/handle`;
  await call(0, "POST", "/api/admin/roles", { account: users[3].id, game: "tennis", enabled: true });
  await call(3, "PATCH", path, { handle: "new_username" }, 403);
  await call(0, "PATCH", path, { handle: "with spaces" }, 400);
  await call(0, "PATCH", path, { handle: users[2].handle.toUpperCase() }, 409);
  await call(1, "POST", "/api/me/handle-request", { handle: "earlier_request" });
  await call(1, "POST", "/api/me/handle-request", { handle: "new_username" });
  assert.equal((await call(0, "PATCH", path, { handle: "@New_Username" })).handle, "New_Username");
  const { user } = await call(1, "GET", "/api/me");
  assert.equal(user.player_id, player.player_id);
  assert.equal(user.handle, "New_Username");
  assert.deepEqual(app.db.prepare("SELECT state FROM requests WHERE account_id=? ORDER BY id")
    .all(player.id).map(({ state }) => state), ["rejected", "approved"]);
  for (const [identity, expected] of [[player.handle, 401], ["new_username", 200]]) {
    const login = await app.inject({
      method: "POST", url: "/api/login",
      headers: { "x-mimelo-request": "1" },
      payload: { identity, password: "ProfileTestPassword!" },
    });
    assert.equal(login.statusCode, expected);
  }
});

test("removing an account revokes access and preserves the player's recorded results", async (t) => {
  const { app, users, call, match } = await setup(t);
  const [, removed] = users;
  const account = `/api/admin/accounts/${removed.id}`;
  const player = `/api/players/${removed.player_id}`;
  const result = await call(1, "POST", "/api/games/tennis/matches", match());
  await call(0, "POST", `/api/matches/${result.id}/accept`, { revision: 1 });
  await call(0, "POST", `/api/matches/${result.id}/elo`, { revision: 1 });
  await call(0, "POST", "/api/admin/roles", { account: removed.id, game: "tennis", enabled: true });
  const reset = await call(0, "POST", "/api/admin/links", { kind: "reset", target: removed.id });
  const profile = await call(0, "GET", player);
  await call(1, "DELETE", account, undefined, 403);
  await call(0, "DELETE", `/api/admin/accounts/${users[0].id}`, undefined, 409);
  await call(0, "DELETE", account);
  await call(0, "DELETE", account, undefined, 404);
  await call(0, "PATCH", account + "/handle", { handle: "removedplayer" }, 404);
  const login = await app.inject({
    method: "POST", url: "/api/login",
    headers: { "x-mimelo-request": "1" },
    payload: { identity: removed.handle, password: "ProfileTestPassword!" },
  });
  assert.equal(login.statusCode, 401);
  assert.equal((await call(1, "GET", "/api/me")).user, null);
  assert.equal((await call(0, "GET", "/api/admin/roles?game=tennis")).members.length, 0);
  const resetToken = new URL(reset.url, "http://test").searchParams.get("reset");
  await call(null, "GET", "/api/link?kind=reset&token=" + resetToken, undefined, 410);
  const updated = await call(0, "GET", player);
  assert.equal(updated.handle, null);
  assert.deepEqual(updated.records, profile.records);
  assert.deepEqual(updated.ratings, profile.ratings);
  const people = await call(0, "GET", "/api/admin/people");
  assert.equal(people.rows.find((row) => row.id === removed.player_id).account_removed, true);
  assert.deepEqual(app.db.pragma("foreign_key_check"), []);
  assert.doesNotThrow(() => register(app.db, {
    name: "Another Player", handle: removed.handle,
  }, removed.password));
});
