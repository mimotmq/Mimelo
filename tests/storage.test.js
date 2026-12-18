import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import sharp from "sharp";
import { createApp } from "../server/app.js";
import { passwordHash, register } from "../server/auth.js";

test("retiring EA FC 26 moves missing clubs, backs up history, and removes only the old edition", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mimelo-retire-fc26-"));
  const options = { database: join(dir, "book.sqlite"), uploads: join(dir, "uploads") };
  let app = await createApp(options);
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const password = "RetirePassword!";
  const hashed = await passwordHash(password);
  const owner = register(app.db, { name: "Edition Admin", handle: "editionadmin" }, hashed, null, true);
  const player = register(app.db, { name: "Edition Player", handle: "editionplayer" }, hashed);
  const login = await app.inject({
    method: "POST", url: "/api/login", headers: { "x-mimelo-request": "1" },
    payload: { identity: owner.handle, password },
  });
  assert.equal(login.statusCode, 200);
  const headers = {
    cookie: login.cookies.map((cookie) => cookie.name + "=" + cookie.value).join("; "),
    "x-csrf-token": login.json().csrf,
    "x-mimelo-request": "1",
  };
  const post = async (path, payload) => {
    const response = await app.inject({ method: "POST", url: "/api/" + path, headers, payload });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  app.db.prepare("INSERT INTO games SELECT 'eafc26','EA FC 26',kind,logo,weights FROM games WHERE slug='eafc27'").run();
  app.db.prepare("INSERT INTO game_admins VALUES (?,'eafc26'),(?,'eafc27')").run(player.id, player.id);
  for (const [game, code, name, overall] of [
    ["eafc27", "DUP", "Current Club", 89],
    ["eafc27", "NEW", "New Club", 82],
    ["eafc26", "dup", "Previous Club", 71],
    ["eafc26", "OLD", "Transferred Club", 77],
  ])
    await post("teams/" + game, { code, name, overall, nation: "England", league: "League One" });
  const club = (game, code) => app.db.prepare("SELECT * FROM teams WHERE game=? AND code=?").get(game, code);
  const keepClub = club("eafc27", "DUP"), transfer = club("eafc26", "OLD");
  const badge = app.db.prepare("INSERT INTO team_badges(name,image,updated) VALUES('Retired Club','/uploads/old-crest.webp',1)").run();
  app.db.prepare("INSERT INTO team_badge_links VALUES('OLD','men',?)").run(badge.lastInsertRowid);
  const entries = [[owner.player_id], [player.player_id]];
  async function rated(game, codes, fixture) {
    const match = await post("games/" + game + "/matches", {
      sides: entries, ...(fixture && { fixture }),
      score: { a: 2, b: 0, teamA: club(game, codes[0]).id, teamB: club(game, codes[1]).id },
    });
    await post(`matches/${match.id}/accept`, { revision: 1 });
    await post(`matches/${match.id}/elo`, { revision: 1 });
    return match;
  }
  const keep = await rated("eafc27", ["DUP", "NEW"]);
  const cup = await post("competitions", { name: "Retired Cup", game: "eafc26", kind: "knockout", entries });
  const draw = await post(`competitions/${cup.id}/draw`, {});
  const gone = await rated("eafc26", ["OLD", "dup"], draw.fixtures[0].id);
  const ledger = app.db.prepare("SELECT * FROM ledger WHERE match_id=? ORDER BY player_id");
  const previousLedger = ledger.all(keep.id);
  await app.close();
  app = await createApp(options);

  const response = await app.inject("/api/games");
  assert.deepEqual(response.json().map(({ slug }) => slug), ["eafc27", "madden27", "tennis", "tt", "smash", "pickleball"]);
  for (const path of ["/api/games/eafc26", "/api/teams/eafc26", `/api/matches/${gone.id}`, `/api/competitions/${cup.id}`])
    assert.equal((await app.inject(path)).statusCode, 404);
  for (const [path, query] of [
    ["/game.html", `match=${gone.id}`],
    ["/competition.html", `id=${cup.id}`],
    ["/player.html", `player=${player.player_id}`],
  ]) {
    const retired = await app.inject(`${path}?game=eafc26&${query}`);
    const unknown = await app.inject(`${path}?game=unknown-game&${query}`);
    assert.equal(retired.statusCode, 404);
    assert.equal(retired.body, unknown.body);
  }
  const profile = (await app.inject(`/api/players/${player.player_id}`)).json();
  for (const key of ["records", "ratings", "history"])
    assert.deepEqual(profile[key].map(({ game }) => game), ["eafc27"]);
  assert.deepEqual((await app.inject(`/api/players/${player.player_id}/placements`)).json(), []);
  const newClub = await app.inject("/api/teams/eafc27/" + transfer.id);
  assert.deepEqual(newClub.json(), { ...transfer, game: "eafc27", image: "/uploads/old-crest.webp" });
  assert.deepEqual(club("eafc27", "DUP"), keepClub);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM teams WHERE game='eafc27'").get().n, 3);
  assert.deepEqual(app.db.prepare("SELECT * FROM ledger WHERE match_id=? ORDER BY player_id").all(keep.id), previousLedger);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM audit WHERE subject=? AND action GLOB 'match.*'").get(String(gone.id)).n, 0);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM notifications WHERE href LIKE '%eafc26%'").get().n, 0);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM game_admins WHERE game='eafc27'").get().n, 1);
  assert.deepEqual(app.db.pragma("foreign_key_check"), []);
  const backups = () => readdirSync(dir).filter((name) => name.startsWith(".before-eafc26-retirement-"));
  assert.equal(backups().length, 1);
  const backup = new Database(join(dir, backups()[0], "book.sqlite"), { readonly: true });
  try {
    assert.equal(backup.prepare("SELECT game FROM matches WHERE id=?").get(gone.id).game, "eafc26");
  } finally {
    backup.close();
  }
  await app.close();
  app = await createApp(options);
  assert.equal(backups().length, 1);
});

test("uploaded PNG profile photos are served as decodable WebP images", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mimelo-photo-"));
  const app = await createApp({ database: ":memory:", uploads: dir });
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  register(
    app.db,
    { handle: "photoplayer", name: "Photo Player" },
    await passwordHash("PhotoPassword!"),
  );
  const login = await app.inject({
    method: "POST",
    url: "/api/login",
    headers: { "x-mimelo-request": "1" },
    payload: { identity: "photoplayer", password: "PhotoPassword!" },
  });
  assert.equal(login.statusCode, 200, login.body);
  const cookie = login.cookies.map((c) => c.name + "=" + c.value).join("; ");
  const png = await sharp({
    create: { width: 32, height: 32, channels: 4, background: "#ff6600" },
  })
    .png()
    .toBuffer();
  const boundary = "mimelo-photo-boundary";
  const upload = await app.inject({
    method: "POST",
    url: "/api/me/photo",
    headers: {
      cookie,
      "x-mimelo-request": "1",
      "x-csrf-token": login.json().csrf,
      "content-type": "multipart/form-data; boundary=" + boundary,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="profile.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  assert.equal(upload.statusCode, 200, upload.body);
  const { photo } = upload.json();
  assert.equal(app.db.prepare("SELECT photo FROM players").get().photo, photo);
  assert.equal((await app.inject(photo)).statusCode, 404);
  const image = await app.inject({ url: photo, headers: { cookie } });
  assert.equal(image.statusCode, 200, image.body);
  assert.equal(image.headers["content-type"], "image/webp");
  assert.equal(image.headers["cache-control"], "private, no-store");
  assert.deepEqual(
    image.rawPayload,
    readFileSync(join(dir, photo.split("/").pop())),
  );
  const decoded = await sharp(image.rawPayload)
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.equal(decoded.info.width, 512);
  assert.equal(decoded.info.height, 512);
});

test("tournament banners are resized, compressed and replaced media is removed", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mimelo-tournament-media-"));
  const app = await createApp({ database: ":memory:", uploads: dir });
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const owner = register(
    app.db,
    { handle: "bannerowner", name: "Banner Owner" },
    await passwordHash("BannerPassword!"),
    null,
    true,
  );
  app.db
    .prepare(
      "INSERT INTO competitions(game,owner,name,kind,format,enrollment,settings,created) VALUES('tt',?,'Banner Cup','league','singles','selected','{}',1)",
    )
    .run(owner.id);
  const login = await app.inject({
    method: "POST",
    url: "/api/login",
    headers: { "x-mimelo-request": "1" },
    payload: { identity: owner.handle, password: "BannerPassword!" },
  });
  const headers = {
    cookie: login.cookies.map((c) => c.name + "=" + c.value).join("; "),
    "x-mimelo-request": "1",
    "x-csrf-token": login.json().csrf,
  };
  const png = await sharp({
    create: { width: 3200, height: 1000, channels: 3, background: "#15718b" },
  })
    .png()
    .toBuffer();
  async function upload(bytes) {
    const boundary = "mimelo-banner-boundary";
    return app.inject({
      method: "POST",
      url: "/api/competitions/1/media/banner",
      headers: {
        ...headers,
        "content-type": "multipart/form-data; boundary=" + boundary,
      },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="banner.png"\r\nContent-Type: image/png\r\n\r\n`,
        ),
        bytes,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
  }
  const first = await upload(png);
  assert.equal(first.statusCode, 200, first.body);
  const firstPath = join(dir, first.json().banner.split("/").pop());
  const firstImage = await app.inject(first.json().banner);
  assert.equal(firstImage.headers["content-type"], "image/webp");
  assert.ok(firstImage.rawPayload.length < png.length);
  const metadata = await sharp(firstImage.rawPayload).metadata();
  assert.ok(metadata.width <= 1800);
  assert.ok(metadata.height <= 520);
  const second = await upload(png);
  assert.equal(second.statusCode, 200, second.body);
  assert.equal(existsSync(firstPath), false);
  const emptyDescription = await app.inject({
    method: "PATCH",
    url: "/api/competitions/1",
    headers,
    payload: { description: "" },
  });
  assert.equal(emptyDescription.statusCode, 200, emptyDescription.body);
  assert.equal(
    app.db.prepare("SELECT description FROM competitions").get().description,
    "",
  );
  const secondPath = join(dir, second.json().banner.split("/").pop());
  const removed = await app.inject({
    method: "DELETE",
    url: "/api/competitions/1/media/banner",
    headers,
  });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal(existsSync(secondPath), false);
  assert.equal(
    app.db.prepare("SELECT banner FROM competitions").get().banner,
    null,
  );
});

test("fresh persistent book, atomic CSV/XLSX imports, restart and online backup", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mimelo-storage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, "book.sqlite");
  let app = await createApp({ database, uploads: join(dir, "photos") });
  t.after(async () => {
    if (app) await app.close();
  });
  for (const table of [
    "players",
    "accounts",
    "competitions",
    "matches",
    "ratings",
  ])
    assert.equal(app.db.prepare("SELECT COUNT(*) n FROM " + table).get().n, 0);
  // Only the bundled Madden catalog ships with a fresh book.
  assert.deepEqual(app.db.prepare("SELECT game,COUNT(*) n FROM teams GROUP BY game").all(),
    [{ game: "madden27", n: 66 }]);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM games").get().n, 6);
  register(
    app.db,
    { handle: "storageadmin", name: "Storage Admin" },
    await passwordHash("StoragePassword!"),
    null,
    true,
  );
  const login = await app.inject({
    method: "POST",
    url: "/api/login",
    headers: { "x-mimelo-request": "1" },
    payload: { identity: "storageadmin", password: "StoragePassword!" },
  });
  assert.equal(login.statusCode, 200);
  const headers = {
    cookie: login.cookies.map((c) => c.name + "=" + c.value).join("; "),
    "x-mimelo-request": "1",
    "x-csrf-token": login.json().csrf,
  };
  async function upload(filename, data, status = 200) {
    const boundary = "mimelo-test-boundary",
      body = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        ),
        Buffer.from(data),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
    const res = await app.inject({
      method: "POST",
      url: "/api/teams/eafc27/import",
      headers: {
        ...headers,
        "content-type": "multipart/form-data; boundary=" + boundary,
      },
      payload: body,
    });
    assert.equal(res.statusCode, status, res.body);
    return res.json();
  }
  await upload(
    "teams.csv",
    "code,name,overall,nation,league,gender\nA,Alpha,82,England,League,Men\nB,Beta,,France,League,women\n",
  );
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM teams WHERE game='eafc27'").get().n, 2);
  await upload(
    "bad.csv",
    "code,name,overall\nC,Gamma,88\nD,Invalid,500\n",
    400,
  );
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM teams WHERE game='eafc27'").get().n, 2);
  await upload("teams.xlsx", readFileSync(new URL("./fixtures/team-import.xlsx", import.meta.url)));
  await upload("invalid.xlsx", "not a spreadsheet", 400);
  const filtered = await app.inject(
    "/api/teams/eafc27?gender=women&nation=France",
  );
  assert.equal(filtered.json().total, 1);
  assert.equal(filtered.json().rows[0].overall, 86);
  const men = (await app.inject("/api/teams/eafc27?gender=men")).json();
  assert.equal(men.total, 2, "Category filters include capitalized imports");
  assert.deepEqual(
    men.rows.map((team) => team.code),
    ["A", "C"],
  );
  const gamma = men.rows.find((team) => team.code === "C");
  assert.equal(gamma.name, "Gamma");
  assert.equal(gamma.overall, 89, "The cached formula value is imported without evaluation");
  assert.equal((await app.inject("/api/teams/eafc26")).statusCode, 404);
  const csrf = await app.inject({
    method: "PATCH",
    url: "/api/me",
    headers: { ...headers, origin: "https://untrusted.example" },
    payload: { name: "Not allowed" },
  });
  assert.equal(csrf.statusCode, 403);
  await app.db.backup(join(dir, "backup.sqlite"));
  await app.close();
  app = null;
  app = await createApp({ database, uploads: join(dir, "photos") });
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM teams WHERE game='eafc27'").get().n, 3);
  assert.equal(
    (await app.inject({ url: "/api/me", headers })).json().user.handle,
    "storageadmin",
  );
  const backup = await createApp({
    database: join(dir, "backup.sqlite"),
    uploads: join(dir, "backup-photos"),
  });
  assert.equal(backup.db.prepare("SELECT COUNT(*) n FROM teams WHERE game='eafc27'").get().n, 3);
  await backup.close();
});
