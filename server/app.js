import { validateConferences, conferenceSchedule } from "./conferences.js";
import { MADDEN_GAME, maddenLogo } from "./madden-catalog.js";
import { createHash } from "node:crypto";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import staticPlugin from "@fastify/static";
import rateLimit from "@fastify/rate-limit";
import multipart from "@fastify/multipart";
import { resolve, join } from "node:path";
import { mkdirSync } from "node:fs";
import {
  nationalityValue,
  nationalitiesValue,
  profileNationalities,
  playerFor,
  playerNameFor,
  shortPlayerName,
} from "./profile.js";
import sharp from "sharp";
import { parse } from "csv-parse/sync";
import { readSheet } from "read-excel-file/node";
import { ESTABLISHED_MATCHES, ratedRating, ratingProgress } from "./ratings.js";
import { registerCatalogImages, catalogImage } from "./catalog-images.js";
import { registerBadgeImport } from "./badge-import.js";
import { deleteCompetition } from "./competition-deletion.js";
import { retireEafc26 } from "./retire-eafc26.js";
import { replacePlayer, fixturePlayers, canRecordFixture } from "./competitions.js";
import { isStagedLeague, validateStagedLayout, stagedCalendar, stagedFixtureWindow, isStagedMakeup, stagedWeekWindow, isRotationLeague } from "./staged-pickleball.js";
import { STAGED_LEAGUE, DEFAULT_STANDINGS } from "../static/js/league-calendar.js";
import { competitionForecast } from "./competition-forecast.js";
import { bracketPredictions, saveBracketPrediction, lockBracketPredictions } from "./bracket-predictions.js";
import { matchContext, matchOdds } from "./match-context.js";
import { registerMatchPortraits } from "./match-portraits.js";
import { playerPlacements } from "./player-placements.js";
import { doublesPartners, footballPlayerStats, smashPlayerStats } from "./player-stats.js";
import {
  openDb,
  json,
  assert,
  fail,
  admin,
  organizer,
  textValue,
  integer,
  page,
  audit,
  notify,
  supportsDoubles,
  gameOrder,
} from "./db.js";
import { isTeamKind, teamCategories, KIND_RULES } from "../static/js/game-kinds.js";
import {
  token,
  hash,
  passwordHash,
  passwordValid,
  register,
  publicUser,
  issueLink,
  getLink,
  handleValue,
  emailValue,
  mergePlayer,
} from "./auth.js";
import {
  getCompetition,
  entries,
  fixtureList,
  fixtureBestOf,
  losersFinalRound,
  settings,
  addEntry,
  draw,
  progress,
  assignSessionCourts,
  standings,
  serializeCompetition,
  competitionNamesFor,
  qualificationCount,
  validateGroupAssignments,
} from "./competitions.js";
import {
  submit,
  accept,
  checkoff,
  setEloEnabled,
  edit,
  forfeit,
  correctKnockoutForfeit,
  getMatch,
  canManageMatchRecap,
  updateMatchRecap,
  serializeMatch,
  rebuild,
  upgradeRatings,
  members,
  preview,
} from "./matches.js";
import { youtubeVideoId } from "./youtube-recap.js";
const root = resolve(import.meta.dirname, "..");
const MAX_PENDING_REQUESTS = 3;
function hideProfilePhotos(value) {
  if (Array.isArray(value)) return value.map(hideProfilePhotos);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      key === "photo" ? null : hideProfilePhotos(child),
    ]),
  );
}
export async function createApp(options = {}) {
  const db =
    options.db ||
    openDb(
      options.database ||
        process.env.MIMELO_DATABASE ||
        join(root, ".runtime/book.sqlite"),
    );
  retireEafc26(db);
  upgradeRatings(db);
  const uploads = options.uploads || join(root, ".runtime/uploads");
  mkdirSync(uploads, { recursive: true });
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 1024 * 1024,
    serializers: {
      req: (req) => ({
        method: req.method,
        url: req.url.split("?")[0],
        remoteAddress: req.ip,
      }),
    },
    trustProxy: process.env.TRUST_PROXY === "1",
  });
  db.function("public_player_name", { deterministic: true }, shortPlayerName);
  app.db = db;
  await app.register(cookie);
  await app.register(multipart, {
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  });
  const gamePagePaths = new Set(["/game.html", "/competition.html", "/player.html"]);
  const gameExists = db.prepare("SELECT 1 FROM games WHERE slug=?");
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "same-origin")
      .header("X-Frame-Options", "DENY");
    reply.header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src https://www.youtube-nocookie.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    const slug = req.query?.game;
    if (typeof slug === "string" && slug && gamePagePaths.has(req.url.split("?")[0]) &&
        !gameExists.get(slug))
      return reply.code(404).type("text/plain").send("Game not found.");
    req.user = null;
    req.session = null;
    if (req.cookies.sid) {
      req.session = db
        .prepare("SELECT * FROM sessions WHERE token=? AND expires>?")
        .get(hash(req.cookies.sid), Date.now());
      if (req.session)
        req.user =
          db
            .prepare("SELECT * FROM accounts WHERE id=? AND active=1")
            .get(req.session.account_id) || null;
    }
    if (req.url.startsWith("/api/")) {
      reply.header("Cache-Control", "no-store");
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        assert(
          req.headers["x-mimelo-request"] === "1",
          "Missing request verification header.",
          403,
        );
        if (req.headers.origin) {
          const expected =
            process.env.APP_ORIGIN || `${req.protocol}://${req.host}`;
          assert(
            req.headers.origin === expected,
            "Cross-site requests are not allowed.",
            403,
          );
        }
        if (req.user)
          assert(
            req.headers["x-csrf-token"] === req.session.csrf,
            "Session verification failed. Reload and try again.",
            403,
          );
      }
    }
  });
  app.addHook("preSerialization", async (req, reply, payload) => {
    if (req.url.startsWith("/api/") && !req.user?.approved)
      return hideProfilePhotos(payload);
    return payload;
  });
  await app.register(rateLimit, {
    max: 300,
    timeWindow: "1 minute",
    allowList: (req) => !req.url.startsWith("/api/"),
    keyGenerator: (req) => (req.user ? "account:" + req.user.id : req.ip),
  });
  app.addHook("preValidation", async (req) => {
    if (
      req.url.startsWith("/api/") &&
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      !req.isMultipart()
    ) {
      req.body ??= {};
      assert(
        typeof req.body === "object" && !Array.isArray(req.body),
        "Expected a JSON object.",
      );
    }
  });
  app.setErrorHandler((error, req, reply) => {
    let status = error.statusCode || 500,
      message = error.message;
    if (error.code?.startsWith("SQLITE_CONSTRAINT")) {
      status = 409;
      message = "This change conflicts with an existing record.";
    }
    if (status >= 500) {
      req.log.error(error);
      message = "The request could not be completed.";
    }
    reply.code(status).send({ error: message });
  });
  const signed = (req) => {
    assert(req.user, "Please log in.", 401);
    return req.user;
  };
  const site = (req) => {
    const u = signed(req);
    assert(u.site_admin, "Site admin access required.", 403);
    return u;
  };
  const participant = (req) => {
    const user = signed(req);
    assert(
      user.approved,
      "Your account needs site admin approval. You can browse as a spectator.",
      403,
    );
    return user;
  };
  const gameAdmin = (req, g) => {
    const u = signed(req);
    assert(admin(db, u, g), "Game admin access required.", 403);
    return u;
  };
  const tx = (fn) => db.transaction(fn).immediate();
  const game = (g) => {
    const r = db.prepare("SELECT * FROM games WHERE slug=?").get(g);
    assert(r, "Game not found.", 404);
    return { ...r, weights: json(r.weights) };
  };
  registerCatalogImages(app, { db, uploads, game, gameAdmin });
  registerBadgeImport(app, { db, uploads, game, gameAdmin });
  const activeAccount = db.prepare("SELECT * FROM accounts WHERE id=? AND active=1");
  function login(reply, u, req, remember = true) {
    u = activeAccount.get(u.id);
    assert(u, "Incorrect login or password.", 401);
    const raw = token(),
      csrf = token(),
      duration = remember ? 30 * 864e5 : 12 * 36e5;
    db.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?)").run(
      hash(raw),
      u.id,
      csrf,
      Date.now(),
      Date.now() + duration,
      String(req.headers["user-agent"] || "").slice(0, 250),
    );
    reply.setCookie("sid", raw, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      ...(remember ? { maxAge: duration / 1000 } : {}),
    });
    req.user = u;
    return { user: publicUser(db, u), csrf };
  }
  app.get("/api/me", async (req) => ({
    user: publicUser(db, req.user),
    csrf: req.session?.csrf || null,
  }));
  app.post(
    "/api/signup",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const b = req.body;
      const kind = b.claim === undefined ? "invite" : "claim";
      const raw = b[kind];
      assert(typeof raw === "string" && raw, "An admin-generated signup link is required.", 403);
      getLink(db, raw, kind);
      const hashed = await passwordHash(b.password);
      const u = tx(() => {
        const link = getLink(db, raw, kind);
        const user = register(db, b, hashed, kind === "claim" ? link.target : null);
        db.prepare("UPDATE links SET used=1 WHERE token=?").run(link.token);
        db.prepare("UPDATE accounts SET approved=0 WHERE id=?").run(user.id);
        db.prepare(
          "INSERT INTO requests(kind,account_id,payload,created) VALUES('participation',?,'{}',?)",
        ).run(user.id, Date.now());
        return db.prepare("SELECT * FROM accounts WHERE id=?").get(user.id);
      });
      return login(reply, u, req);
    },
  );
  app.post(
    "/api/login",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const b = req.body || {},
        u = db
          .prepare(
            "SELECT * FROM accounts WHERE active=1 AND (handle=? OR email=?)",
          )
          .get(
            String(b.identity || "").replace(/^@/, ""),
            String(b.identity || ""),
          );
      assert(
        u && (await passwordValid(b.password, u.password)),
        "Incorrect login or password.",
        401,
      );
      return login(reply, u, req, b.remember !== false);
    },
  );
  app.post("/api/logout", async (req, reply) => {
    if (req.session)
      db.prepare("DELETE FROM sessions WHERE token=?").run(req.session.token);
    reply.clearCookie("sid", { path: "/" });
    return { ok: true };
  });
  app.patch("/api/me", async (req) => {
    const u = signed(req),
      b = req.body || {};
    return tx(() => {
      if (b.name !== undefined)
        db.prepare("UPDATE players SET name=? WHERE id=?").run(
          textValue(b.name, 80),
          u.player_id,
        );
      if (b.email !== undefined)
        db.prepare("UPDATE accounts SET email=? WHERE id=?").run(
          emailValue(b.email),
          u.id,
        );
      if (b.profile !== undefined) {
        assert(
          b.profile &&
            typeof b.profile === "object" &&
            !Array.isArray(b.profile),
          "Invalid profile.",
        );
        const old = json(
          db.prepare("SELECT profile FROM players WHERE id=?").get(u.player_id)
            .profile,
        );
        for (const k of ["bio", "nationality", "favoriteTeam", "tag", "mains"])
          if (k in b.profile)
            old[k] =
              k === "nationality"
                ? nationalityValue(b.profile[k], old[k])
                : String(b.profile[k] || "").slice(0, k === "bio" ? 500 : 160);
        if ("nationalities" in b.profile) {
          old.nationalities = nationalitiesValue(
            b.profile.nationalities,
            profileNationalities(old),
          );
          old.nationality = old.nationalities[0] || "";
        } else if ("nationality" in b.profile) {
          old.nationalities = old.nationality ? [old.nationality] : [];
        }
        db.prepare("UPDATE players SET profile=? WHERE id=?").run(
          JSON.stringify(old),
          u.player_id,
        );
      }
      if (b.preferences !== undefined) {
        const old = json(u.preferences);
        for (const k of ["submitted", "accepted", "rated", "competition"])
          if (k in b.preferences) old[k] = !!b.preferences[k];
        db.prepare("UPDATE accounts SET preferences=? WHERE id=?").run(
          JSON.stringify(old),
          u.id,
        );
      }
      return publicUser(
        db,
        db.prepare("SELECT * FROM accounts WHERE id=?").get(u.id),
      );
    });
  });
  app.post("/api/me/password", async (req) => {
    const u = signed(req);
    assert(
      await passwordValid(req.body.current, u.password),
      "Current password is incorrect.",
    );
    const pw = await passwordHash(req.body.password);
    tx(() => {
      const { changes } = db.prepare("UPDATE accounts SET password=? WHERE id=? AND active=1").run(pw, u.id);
      assert(changes, "Account not found.", 404);
      db.prepare("DELETE FROM sessions WHERE account_id=? AND token<>?").run(
        u.id,
        req.session.token,
      );
    });
    return { ok: true };
  });
  app.get("/api/me/sessions", async (req) => {
    const u = signed(req);
    return db
      .prepare(
        "SELECT token,created,expires,agent FROM sessions WHERE account_id=? AND expires>?",
      )
      .all(u.id, Date.now())
      .map((s) => ({ ...s, current: s.token === req.session.token }));
  });
  app.delete("/api/me/sessions/:id", async (req) => {
    const u = signed(req);
    db.prepare("DELETE FROM sessions WHERE account_id=? AND token=?").run(
      u.id,
      req.params.id,
    );
    return { ok: true };
  });
  app.delete("/api/me/sessions", async (req) => {
    const u = signed(req);
    db.prepare("DELETE FROM sessions WHERE account_id=? AND token<>?").run(
      u.id,
      req.session.token,
    );
    return { ok: true };
  });
  const withMatchPortraits = registerMatchPortraits(app, { db, uploads, participant, administeredPlayer });
  async function savePlayerPhoto(req, playerId) {
    const file = await req.file();
    assert(file, "Choose a photo.");
    const buffer = await file.toBuffer();
    const name = token() + ".webp";
    try {
      await sharp(buffer, { limitInputPixels: 25000000 })
        .rotate()
        .resize(512, 512, { fit: "cover" })
        .webp({ quality: 85 })
        .toFile(join(uploads, name));
    } catch {
      fail("Choose a valid photo under 5 MB.");
    }
    const previous = db
      .prepare("SELECT photo FROM players WHERE id=?")
      .get(playerId)?.photo;
    db.prepare("UPDATE players SET photo=? WHERE id=?").run(
      "/uploads/" + name,
      playerId,
    );
    if (previous?.startsWith("/uploads/") && !previous.includes(".."))
      await import("node:fs/promises").then((fs) =>
        fs
          .unlink(join(uploads, previous.slice("/uploads/".length)))
          .catch(() => {}),
      );
    return { photo: "/uploads/" + name };
  }
  app.post("/api/me/photo", async (req) => {
    return savePlayerPhoto(req, signed(req).player_id);
  });
  app.delete("/api/me/photo", async (req) => {
    const u = signed(req);
    const previous = db
      .prepare("SELECT photo FROM players WHERE id=?")
      .get(u.player_id)?.photo;
    db.prepare("UPDATE players SET photo=NULL WHERE id=?").run(u.player_id);
    if (previous?.startsWith("/uploads/") && !previous.includes(".."))
      await import("node:fs/promises").then((fs) =>
        fs
          .unlink(join(uploads, previous.slice("/uploads/".length)))
          .catch(() => {}),
      );
    return { ok: true };
  });
  app.post("/api/me/handle-request", async (req) => {
    const u = signed(req),
      handle = handleValue(req.body.handle);
    assert(
      !db.prepare("SELECT 1 FROM accounts WHERE handle=?").get(handle),
      "Handle already in use.",
    );
    const open = db.prepare("SELECT COUNT(*) n FROM requests WHERE account_id=? AND kind='handle' AND state='pending'").get(u.id).n;
    assert(open < MAX_PENDING_REQUESTS, `You can have ${MAX_PENDING_REQUESTS} handle requests waiting at a time.`, 429);
    db.prepare(
      "INSERT INTO requests(kind,account_id,payload,created) VALUES('handle',?,?,?)",
    ).run(u.id, JSON.stringify({ handle }), Date.now());
    return { ok: true };
  });
  app.post("/api/me/game-request", async (req) => {
    const user = signed(req);
    const name = textValue(req.body.name, 100);
    const note = req.body.note ?? "";
    assert(typeof note === "string" && note.trim().length <= 500, "Keep the message to 500 characters or fewer.");
    return tx(() => {
      const pending = db.prepare(`SELECT 1 FROM requests WHERE account_id=? AND kind='game'
        AND state='pending' AND json_extract(payload,'$.name') = ? COLLATE NOCASE`).get(user.id, name);
      assert(!pending, "You already have a pending request for this game.", 409);
      const open = db.prepare("SELECT COUNT(*) n FROM requests WHERE account_id=? AND kind='game' AND state='pending'").get(user.id).n;
      assert(open < MAX_PENDING_REQUESTS, `You can have ${MAX_PENDING_REQUESTS} game requests waiting at a time.`, 429);
      db.prepare("INSERT INTO requests(kind,account_id,payload,created) VALUES('game',?,?,?)")
        .run(user.id, JSON.stringify({ name, note: note.trim() }), Date.now());
      notify(db, null, [], "game-request", "New game request: " + name, "admin.html?view=people#game-requests");
      return { ok: true };
    });
  });
  app.get("/api/link", async (req) => {
    const l = getLink(db, req.query.token, req.query.kind);
    const p =
      l.kind === "claim"
        ? db.prepare("SELECT name FROM players WHERE id=?").get(l.target)
        : null;
    return { kind: l.kind, name: p?.name || null };
  });
  app.post("/api/claim", async (req) => {
    const u = signed(req);
    return tx(() => {
      const l = getLink(db, req.body.token, "claim");
      assert(l.target !== u.player_id, "This is already your profile.");
      db.prepare(
        "INSERT INTO requests(kind,account_id,payload,created) VALUES('merge',?,?,?)",
      ).run(
        u.id,
        JSON.stringify({ source: l.target, target: u.player_id }),
        Date.now(),
      );
      db.prepare("UPDATE links SET used=1 WHERE token=?").run(l.token);
      return { ok: true };
    });
  });
  app.post("/api/reset-password", async (req) => {
    const l = getLink(db, req.body.token, "reset"),
      pw = await passwordHash(req.body.password);
    tx(() => {
      getLink(db, req.body.token, "reset");
      db.prepare("UPDATE accounts SET password=? WHERE id=?").run(pw, l.target);
      db.prepare("DELETE FROM sessions WHERE account_id=?").run(l.target);
      db.prepare("UPDATE links SET used=1 WHERE token=?").run(l.token);
    });
    return { ok: true };
  });
  app.get("/api/games", async () =>
    db
      .prepare("SELECT * FROM games")
      .all()
      .sort((a, b) => gameOrder(a.slug) - gameOrder(b.slug))
      .map((g) => ({
        ...g,
        weights: json(g.weights),
        players: db
          .prepare(
            "SELECT COUNT(DISTINCT mp.player_id) n FROM match_players mp JOIN matches m ON m.id=mp.match_id WHERE m.game=? AND m.status<>'voided'",
          )
          .get(g.slug).n,
        matches: db
          .prepare(
            "SELECT COUNT(*) n FROM matches WHERE game=? AND status<>'voided'",
          )
          .get(g.slug).n,
      })),
  );
  app.get("/api/games/:game", async (req) => game(req.params.game));
  app.get("/api/home-players", async (req) => {
    const roster = `FROM players p
      LEFT JOIN accounts a ON a.player_id=p.id AND a.active=1
      WHERE json_extract(p.profile,'$.merged_into') IS NULL
        AND (@game IS NULL OR EXISTS (
          SELECT 1 FROM match_players mp JOIN matches m ON m.id=mp.match_id
          WHERE mp.player_id=p.id AND m.game=@game AND m.status<>'voided'
        ))`;
    const counts = db.prepare(`SELECT COUNT(*) players, COUNT(a.id) profiles ${roster}`);
    const photos = req.user?.approved && db.prepare(`SELECT p.name,p.photo ${roster}
      AND p.photo IS NOT NULL AND p.photo<>'' ORDER BY RANDOM() LIMIT 3`);
    const summary = (game) => ({
      ...counts.get({ game }),
      photos: photos ? photos.all({ game }) : [],
    });
    return {
      group: summary(null),
      games: Object.fromEntries(db.prepare("SELECT slug FROM games").pluck().all().map((slug) => [slug, summary(slug)])),
    };
  });
  app.patch("/api/games/:game/weights", async (req) => {
    const u = gameAdmin(req, req.params.game),
      g = game(req.params.game),
      w = { ...g.weights };
    for (const k in w)
      if (k in req.body) {
        const n = Number(req.body[k]);
        assert(
          Number.isFinite(n) && n >= 0 && n <= 3,
          "Weights must be between 0 and 3.",
        );
        w[k] = n;
      }
    db.prepare("UPDATE games SET weights=? WHERE slug=?").run(
      JSON.stringify(w),
      g.slug,
    );
    audit(db, u, "game.weights", g.slug, w);
    return w;
  });
  function playerRecords(id) {
    return db
      .prepare(
        "SELECT m.game,m.format,COUNT(*) matches,SUM(m.status='accepted') accepted,SUM(m.status='submitted') pending,COALESCE(SUM(m.status='accepted' AND m.outcome=1-mp.side),0) w,COALESCE(SUM(m.status='accepted' AND m.outcome=0.5),0) d,COALESCE(SUM(m.status='accepted' AND m.outcome=mp.side),0) l FROM match_players mp JOIN matches m ON m.id=mp.match_id WHERE mp.player_id=? AND m.status<>'voided' GROUP BY m.game,m.format ORDER BY m.game,m.format",
      )
      .all(id);
  }
  const playerMarkers = ["UVA", "DC"];
  function playerGroupFilter(groups, profile, message) {
    if (groups === undefined) return "";
    const selected = String(groups).split(",").filter(Boolean);
    assert(selected.every((group) => [...playerMarkers, "Other"].includes(group)), message);
    const has = (marker) => `EXISTS(SELECT 1 FROM json_each(${profile},'$.markers') WHERE value='${marker}')`;
    const uva = has("UVA"), dc = has("DC");
    const groupFilters = { UVA: uva, DC: dc, Other: `(NOT ${uva} AND NOT ${dc})` };
    return "(" + (selected.map((group) => groupFilters[group]).join(" OR ") || "0") + ")";
  }
  function playerRows(q, viewer) {
    const { limit, offset } = page(q),
      search = `%${String(q.q || "").slice(0, 80)}%`;
    const gameFilter = q.game ? game(q.game).slug : null;
    const exclude = q.exclude === undefined ? null : integer(q.exclude, 1);
    const name = viewer?.approved ? "p.name" : "public_player_name(p.name)";
    const players = "FROM players p LEFT JOIN accounts a ON a.player_id=p.id AND a.active=1";
    const group = playerGroupFilter(q.groups, "p.profile", "Invalid player group.");
    const where =
      `WHERE json_extract(p.profile,'$.merged_into') IS NULL AND (${name} LIKE ? OR a.handle LIKE ?)` +
      (exclude ? " AND p.id<>?" : "") +
      (group ? " AND " + group : "");
    const activity = gameFilter
      ? " AND EXISTS(SELECT 1 FROM match_players mp JOIN matches m ON m.id=mp.match_id WHERE mp.player_id=p.id AND m.game=? AND m.status<>'voided')"
      : "";
    const filters = [search, search, ...(exclude ? [exclude] : []), ...(gameFilter ? [gameFilter] : [])];
    const total = db
      .prepare(
        `SELECT COUNT(*) n ${players} ${where}${activity}`,
      )
      .get(...filters).n;
    return {
      total,
      limit,
      offset,
      rows: db
        .prepare(
          `SELECT p.*,a.handle,a.id AS account_id ${players} ${where}${activity} ORDER BY p.name,p.id LIMIT ? OFFSET ?`,
        )
        .all(...filters, limit, offset)
        .map((p) => ({
          ...playerFor(viewer, p),
          profile: json(p.profile),
          records: playerRecords(p.id),
          ratings: db
            .prepare("SELECT * FROM ratings WHERE player_id=?")
            .all(p.id)
            .map((r) => ratedRating(db, r)),
        })),
    };
  }
  app.get("/api/players", async (req) => playerRows(req.query, req.user));
  app.get("/api/players/:id/last-team", async (req) => {
    const id = integer(req.params.id, 1),
      g = game(req.query.game || "eafc27");
    const team = (
      db
        .prepare(
          "SELECT t.* FROM matches m JOIN match_players mp ON mp.match_id=m.id JOIN teams t ON t.id=CASE WHEN mp.side=0 THEN json_extract(m.score,'$.teamA') ELSE json_extract(m.score,'$.teamB') END WHERE mp.player_id=? AND m.game=? AND m.status<>'voided' AND t.archived=0 ORDER BY (SELECT position FROM match_chronology WHERE id=m.id) DESC LIMIT 1",
        )
        .get(id, g.slug) || null
    );
    return team ? { ...team, image: catalogImage(db, g.slug, "team", team.code) } : null;
  });
  app.get("/api/players/:id/record", async (req) => {
    const id = integer(req.params.id, 1),
      g = game(req.query.game || "eafc27"),
      format = req.query.format || "singles";
    assert(["singles", "doubles"].includes(format), "Invalid rating format.");
    const rating = db
      .prepare(
        "SELECT * FROM ratings WHERE game=? AND format=? AND player_id=?",
      )
      .get(g.slug, format, id);
    const rank = rating
      ? db
          .prepare(
            "SELECT COUNT(*)+1 n FROM ratings WHERE game=? AND format=? AND (elo>? OR (elo=? AND player_id<?))",
          )
          .get(g.slug, format, rating.elo, rating.elo, id).n
      : null;
    const record = db
      .prepare(
        "SELECT COUNT(*) played,COALESCE(SUM(m.outcome=1-mp.side),0) w,COALESCE(SUM(m.outcome=0.5),0) d,COALESCE(SUM(m.outcome=mp.side),0) l FROM match_players mp JOIN matches m ON m.id=mp.match_id WHERE mp.player_id=? AND m.game=? AND m.format=? AND m.status='accepted'",
      )
      .get(id, g.slug, format);
    const history = db
      .prepare(
        "SELECT l.*,m.submitted,m.played_at FROM ledger l JOIN matches m ON m.id=l.match_id WHERE l.player_id=? AND m.game=? AND m.format=? ORDER BY (SELECT position FROM match_chronology WHERE id=m.id) DESC LIMIT 200",
      )
      .all(id, g.slug, format);
    const details = isTeamKind(g.kind)
      ? footballPlayerStats(db, id, g.slug, format)
      : g.kind === "smash"
        ? smashPlayerStats(db, id, g.slug, format)
        : {};
    return {
      rank,
      ...record,
      history,
      teams: [],
      ...details,
      ...(["tennis", "pickleball", "fc", "madden"].includes(g.kind) && format === "doubles"
        ? { partners: doublesPartners(db, id, g.slug).map((p) => playerFor(req.user, p)) }
        : {}),
      ...ratingProgress(db, g.slug, format, id),
    };
  });
  app.get("/api/players/:id/placements", async (req) => {
    const id = integer(req.params.id, 1);
    return playerPlacements(db, id, req.user);
  });
  app.get("/api/players/:id/head-to-head", async (req) => {
    const id = integer(req.params.id, 1);
    const opponent = integer(req.query.opponent, 1);
    const g = game(req.query.game);
    const format = req.query.format || "singles";
    const { limit, offset } = page(req.query);
    assert(id !== opponent, "Choose a different player.");
    assert(["singles", "doubles"].includes(format), "Invalid rating format.");
    const sides = [id, opponent].map((playerId) => {
      const player = db.prepare("SELECT id,name,photo,profile FROM players WHERE id=?").get(playerId);
      assert(player && !json(player.profile).merged_into, "Player not found.", 404);
      const rating = db.prepare("SELECT elo FROM ratings WHERE game=? AND format=? AND player_id=?")
        .get(g.slug, format, playerId);
      const { profile, ...identity } = player;
      return {
        ...playerFor(req.user, identity),
        elo: rating?.elo ?? 1000,
        ...ratingProgress(db, g.slug, format, playerId),
      };
    });
    const meetings = `FROM match_players own
      JOIN match_players opposing ON opposing.match_id=own.match_id AND opposing.side<>own.side
      JOIN matches m ON m.id=own.match_id
      WHERE own.player_id=? AND opposing.player_id=? AND m.game=? AND m.format=?
        AND m.status='accepted' AND m.forfeit=0`;
    const params = [id, opponent, g.slug, format];
    const stats = db.prepare(`SELECT COUNT(*) total,
      COALESCE(SUM(m.outcome=1-own.side),0) wins,
      COALESCE(SUM(m.outcome=0.5),0) draws,
      COALESCE(SUM(m.outcome=1-opposing.side),0) losses,
      COALESCE(SUM(CASE own.side WHEN 0 THEN m.a_score ELSE m.b_score END),0) score_for,
      COALESCE(SUM(CASE own.side WHEN 0 THEN m.b_score ELSE m.a_score END),0) score_against
      ${meetings}`).get(...params);
    const rows = db.prepare(`SELECT m.* ${meetings}
      ORDER BY (SELECT position FROM match_chronology WHERE id=m.id) DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset)
      .map((m) => serializeMatch(db, m, req.user));
    return { ...stats, sides, odds: matchOdds(db, g.slug, sides, g.kind), rows, limit, offset };
  });
  app.get("/api/players/:id", async (req) => {
    const id = integer(req.params.id, 1),
      p = db
        .prepare(
          "SELECT p.*,a.handle FROM players p LEFT JOIN accounts a ON a.player_id=p.id AND a.active=1 WHERE p.id=?",
        )
        .get(id);
    assert(p, "Player not found.", 404);
    const merged = json(p.profile).merged_into;
    if (merged) return { merged_into: merged };
    return {
      ...playerFor(req.user, p),
      profile: json(p.profile),
      records: playerRecords(id),
      ratings: db
        .prepare("SELECT * FROM ratings WHERE player_id=?")
        .all(id)
        .map((r) => ratedRating(db, r)),
      history: db
        .prepare(
          "SELECT l.*,m.game,m.format,m.submitted,m.played_at FROM ledger l JOIN matches m ON m.id=l.match_id WHERE l.player_id=? ORDER BY (SELECT position FROM match_chronology WHERE id=m.id) DESC LIMIT 200",
        )
        .all(id),
    };
  });
  function validatedMarkers(markers) {
    assert(
      Array.isArray(markers) && markers.length <= playerMarkers.length &&
        markers.every((marker) => playerMarkers.includes(marker)),
      "Choose UVA or DC tags.",
    );
    return [...new Set(markers)];
  }
  app.post("/api/players", async (req) => {
    const u = signed(req);
    assert(
      u.site_admin ||
        db.prepare("SELECT 1 FROM game_admins WHERE account_id=?").get(u.id),
      "Only admins can create fill-ins.",
      403,
    );
    const { name, markers = [] } = req.body;
    const tags = validatedMarkers(markers);
    return tx(() => {
      const id = Number(
        db.prepare("INSERT INTO players(name,created) VALUES(?,?)")
          .run(textValue(name, 80), Date.now()).lastInsertRowid,
      );
      if (tags.length) savePlayerMarkers(id, tags, u);
      return { id, ...issueLink(db, "claim", id, u) };
    });
  });
  app.get("/api/teams/:game/selection", async (req) => {
    const slug = req.params.game;
    assert(isTeamKind(game(slug).kind), "This game has no team catalog.");
    return db.prepare(`SELECT t.id,t.code,t.name,t.overall,t.nation,t.league,t.gender,b.image
      FROM teams t LEFT JOIN team_badge_links l ON l.code=t.code AND l.gender=t.gender
      LEFT JOIN team_badges b ON b.id=l.badge_id
      WHERE t.game=? AND t.archived=0 ORDER BY t.name COLLATE NOCASE,t.id`).all(slug)
      .map((team) => team.image || slug !== MADDEN_GAME
        ? team
        : { ...team, image: maddenLogo(team.code) });
  });
  app.get("/api/teams/:game/:id", async (req) => {
    const t = db
      .prepare("SELECT * FROM teams WHERE game=? AND id=?")
      .get(req.params.game, integer(req.params.id, 1));
    assert(t, "Team not found.", 404);
    return { ...t, image: catalogImage(db, req.params.game, "team", t.code) };
  });
  app.get("/api/teams/:game", async (req) => {
    const slug = req.params.game;
    game(slug);
    const archived = req.query.archived === "1" ? 1 : 0;
    if (archived) gameAdmin(req, slug);
    const { limit, offset } = page(req.query),
      conditions = ["game=?", "archived=?", "(name LIKE ? OR code LIKE ?)"],
      q = `%${String(req.query.q || "").slice(0, 100)}%`,
      values = [slug, archived, q, q];
    for (const key of ["gender", "nation", "league"])
      if (req.query[key]) {
        conditions.push(
          key + "=?" + (key === "gender" ? " COLLATE NOCASE" : ""),
        );
        values.push(String(req.query[key]).slice(0, 100));
      }
    const where = conditions.join(" AND "),
      filters = {};
    for (const key of ["gender", "nation", "league"])
      filters[key] = db
        .prepare(
          "SELECT DISTINCT " +
            key +
            " AS value FROM teams WHERE game=? AND archived=? ORDER BY " +
            key,
        )
        .all(slug, archived)
        .map((r) => r.value);
    return {
      total: db
        .prepare("SELECT COUNT(*) n FROM teams WHERE " + where)
        .get(...values).n,
      rows: db
        .prepare(
          "SELECT * FROM teams WHERE " +
            where +
            " ORDER BY name LIMIT ? OFFSET ?",
        )
        .all(...values, limit, offset)
        .map((team) => ({ ...team, image: catalogImage(db, req.params.game, "team", team.code) })),
      limit,
      offset,
      filters,
    };
  });
  function saveTeam(g, t) {
    const kind = game(g).kind;
    assert(isTeamKind(kind), "This game has no team catalog.");
    const categories = teamCategories(kind),
      // EA FC keeps its catalog values as supplied; other games use fixed categories.
      category = kind === "fc"
        ? String(t.gender || "men")
        : String(t.category || t.gender || "").trim().toLowerCase() || categories[0];
    assert(
      kind === "fc" || categories.includes(category),
      `Team category must be one of: ${categories.join(", ")}.`,
    );
    const code = textValue(String(t.code || ""), 40),
      name = textValue(String(t.name || ""), 120),
      overall =
        t.overall == null || t.overall === "" ? null : Number(t.overall);
    assert(
      overall === null ||
        (Number.isFinite(overall) && overall >= 0 && overall <= 100),
      "Team overall must be 0–100, or empty.",
    );
    db.prepare(
      "INSERT INTO teams(game,code,name,overall,nation,league,gender,updated) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(game,code) DO UPDATE SET name=excluded.name,overall=excluded.overall,nation=excluded.nation,league=excluded.league,gender=excluded.gender,updated=excluded.updated",
    ).run(
      g,
      code,
      name,
      overall,
      String(t.nation || "").slice(0, 80),
      String(t.league || "").slice(0, 100),
      category.slice(0, 20),
      Date.now(),
    );
  }
  app.post("/api/teams/:game", async (req) => {
    const u = gameAdmin(req, req.params.game);
    tx(() => {
      saveTeam(req.params.game, req.body);
      audit(db, u, "team.update", req.params.game, { code: req.body.code });
    });
    return { ok: true };
  });
  app.post("/api/teams/:game/import", async (req) => {
    const u = gameAdmin(req, req.params.game),
      file = await req.file();
    assert(file, "Choose a CSV or XLSX file.");
    const data = await file.toBuffer();
    let rows;
    if (file.filename.toLowerCase().endsWith(".xlsx")) {
      let sheet;
      try {
        // Read stored cell values, including cached formula results.
        sheet = await readSheet(data, 1, { trim: false });
      } catch {
        fail("Could not read XLSX workbook.");
      }
      const [heading = [], ...records] = sheet;
      const headers = heading.map((value) => String(value ?? "").toLowerCase().trim());
      rows = records
        .filter((row) => row.some((value) => value != null))
        .map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index]])));
    } else {
      try {
        rows = parse(data, {
          columns: (h) => h.map((x) => x.toLowerCase().trim()),
          skip_empty_lines: true,
          bom: true,
        });
      } catch {
        fail(
          "Could not read CSV. Use code,name,overall,nation,league,gender headers.",
        );
      }
    }
    assert(
      rows.length && rows.length <= 10000,
      "Import between 1 and 10,000 rows.",
    );
    tx(() => {
      rows.forEach((t) => saveTeam(req.params.game, t));
      audit(db, u, "teams.import", req.params.game, { rows: rows.length });
    });
    return { imported: rows.length };
  });
  function removalCategory(slug, gender) {
    const kind = game(slug).kind;
    assert(isTeamKind(kind), "This game has no team catalog.");
    assert(teamCategories(kind).includes(gender), "Choose a team category.");
    return gender;
  }
  app.post("/api/teams/:game/removal/preview", async (req) => {
    const slug = req.params.game;
    gameAdmin(req, slug);
    const { csv, gender } = req.body || {};
    const category = removalCategory(slug, gender);
    let { codes } = req.body || {};
    if (csv !== undefined) {
      assert(typeof csv === "string" && csv.length <= 256_000, "Choose a CSV under 256 KB.");
      let rows;
      try {
        rows = parse(csv, {
          columns: (headers) => headers.map((header) => header.toLowerCase().trim()),
          skip_empty_lines: true,
          trim: true,
          bom: true,
        });
      } catch {
        fail("Could not read the CSV. Include a code column and optionally name and gender.");
      }
      assert(rows.every((row) => row.code), "Include a code for each team in the CSV.");
      assert(rows.every((row) => !row.gender || row.gender.toLowerCase() === category),
        "Choose the category that matches the gender column in the CSV.");
      codes = rows.map((row) => row.code);
    }
    assert(Array.isArray(codes) && codes.length >= 1 && codes.length <= 1000,
      "Enter between 1 and 1,000 team codes.");
    const wanted = [...new Set(codes.map((code) => textValue(code, 40)))];
    const teams = db.prepare(`SELECT id,code,name,league FROM teams WHERE game=? AND gender=? COLLATE NOCASE
      AND archived=0 AND code IN (SELECT value FROM json_each(?)) ORDER BY name,id`)
      .all(slug, category, JSON.stringify(wanted));
    const matched = new Set(teams.map(({ code }) => code));
    return { teams, missing: wanted.filter((code) => !matched.has(code)) };
  });
  app.patch("/api/teams/:game/removal", async (req) => {
    const slug = req.params.game;
    const user = gameAdmin(req, slug);
    const { ids, gender, archived } = req.body || {};
    const category = removalCategory(slug, gender);
    assert(typeof archived === "boolean", "Choose whether to remove or restore these teams.");
    assert(Array.isArray(ids) && ids.length >= 1 && ids.length <= 1000 &&
      ids.every((id) => Number.isSafeInteger(id) && id > 0) && new Set(ids).size === ids.length,
      "Choose between 1 and 1,000 distinct teams.");
    return tx(() => {
      const result = db.prepare(`UPDATE teams SET archived=? WHERE game=? AND gender=? COLLATE NOCASE
        AND archived=? AND id IN (SELECT value FROM json_each(?))`)
        .run(Number(archived), slug, category, Number(!archived), JSON.stringify(ids));
      assert(result.changes === ids.length, "The team list changed. Refresh and try again.", 409);
      audit(db, user, archived ? "teams.remove" : "teams.restore", slug, { ids, gender: category });
      return { changed: result.changes };
    });
  });
  app.get("/api/games/:slug/recent-competitions", async (req) => {
    const slug = req.params.slug;
    game(slug);
    if (!req.user) return db.prepare("SELECT id,name FROM competitions WHERE game=? ORDER BY created DESC,id DESC LIMIT 3").all(slug);
    const played = db.prepare(`SELECT c.id,c.name FROM competitions c JOIN matches m ON m.competition_id=c.id
      JOIN match_players p ON p.match_id=m.id WHERE c.game=? AND p.player_id=? AND m.status!='voided' AND m.forfeit=0
      ORDER BY (SELECT position FROM match_chronology WHERE id=m.id) DESC LIMIT 1`).get(slug, req.user.player_id);
    const updated = db.prepare(`SELECT c.id,c.name FROM competitions c JOIN competition_activity a ON a.competition_id=c.id
      WHERE c.game=? ORDER BY a.updated DESC,c.id DESC LIMIT 1`).get(slug);
    const viewed = db.prepare(`SELECT c.id,c.name FROM competitions c JOIN competition_views v ON v.competition_id=c.id
      WHERE c.game=? AND v.account_id=? ORDER BY v.viewed DESC,c.id DESC LIMIT 1`).get(slug, req.user.id);
    const rows = new Map();
    for (const [label, competition] of [["Last played", played], ["Latest update", updated], ["Last viewed", viewed]]) {
      if (!competition) continue;
      if (!rows.has(competition.id)) rows.set(competition.id, { ...competition, labels: [] });
      rows.get(competition.id).labels.push(label);
    }
    return [...rows.values()];
  });
  app.post("/api/competitions/:id/viewed", async (req) => {
    const user = signed(req);
    const c = getCompetition(db, req.params.id);
    db.prepare(`INSERT INTO competition_views VALUES(?,?,?) ON CONFLICT(account_id,competition_id)
      DO UPDATE SET viewed=excluded.viewed`).run(user.id, c.id, Date.now());
    return { ok: true };
  });
  app.get("/api/competitions", async (req) => {
    const { limit, offset } = page(req.query),
      g = req.query.game || "eafc27";
    // game=all lists every game; state=ongoing keeps those not yet finished.
    const everyGame = g === "all";
    if (!everyGame) game(g);
    const q = `%${String(req.query.q || "").slice(0, 100)}%`;
    const ongoing = req.query.state === "ongoing";
    const where = `WHERE ${everyGame ? "?='all'" : "game=?"} AND name LIKE ?${ongoing ? " AND state<>'completed'" : ""}`;
    const order = ongoing
      ? "ORDER BY CASE state WHEN 'active' THEN 0 WHEN 'closed' THEN 1 ELSE 2 END,id DESC"
      : "ORDER BY id DESC";
    return {
      total: db
        .prepare(`SELECT COUNT(*) n FROM competitions ${where}`)
        .get(g, q).n,
      rows: db
        .prepare(`SELECT * FROM competitions ${where} ${order} LIMIT ? OFFSET ?`)
        .all(g, q, limit, offset)
        .map((c) => ({
          ...c,
          settings: json(c.settings),
          entry_count: db
            .prepare("SELECT COUNT(*) n FROM entrants WHERE competition_id=?")
            .get(c.id).n,
          played: db
            .prepare(
              "SELECT COUNT(*) n FROM fixtures WHERE competition_id=? AND status='completed'",
            )
            .get(c.id).n,
          fixture_count: db
            .prepare(
              "SELECT COUNT(*) n FROM fixtures WHERE competition_id=? AND status NOT IN('cancelled','bye')",
            )
            .get(c.id).n,
        })),
      limit,
      offset,
    };
  });
  app.post("/api/competitions", async (req) => {
    const u = participant(req),
      b = req.body || {},
      g = game(b.game),
      format = b.format || "singles";
    assert(
      ["singles", "doubles"].includes(format) &&
        (format === "singles" || supportsDoubles(g.kind)),
      "Unsupported match format.",
    );
    assert(
      ["league", "groups", "knockout"].includes(b.kind),
      "Choose a competition format.",
    );
    const enrollment = b.enrollment || "selected";
    assert(
      ["selected", "open", "both"].includes(enrollment),
      "Invalid enrollment mode.",
    );
    const deadline = b.deadline ? Number(b.deadline) : null;
    assert(
      enrollment === "selected" ||
        (Number.isFinite(deadline) && deadline > Date.now()),
      "Open signup needs a future deadline.",
    );
    return tx(() => {
      const rule = {
        ...settings(b.settings || {}, g.kind, format),
        weights: g.weights,
      };
      const id = Number(
        db
          .prepare(
            "INSERT INTO competitions(game,owner,name,kind,format,enrollment,deadline,settings,created) VALUES(?,?,?,?,?,?,?,?,?)",
          )
          .run(
            g.slug,
            u.id,
            textValue(b.name, 120),
            b.kind,
            format,
            enrollment,
            deadline,
            JSON.stringify(rule),
            Date.now(),
          ).lastInsertRowid,
      );
      const c = getCompetition(db, id);
      for (const [i, ids] of (b.entries || []).entries())
        addEntry(db, c, ids, b.seeds?.[i] ?? i + 1);
      audit(db, u, "competition.create", id);
      return serializeCompetition(db, c);
    });
  });
  const forecastCache = new Map();
  app.get("/api/competitions/:id/projection", async (req) => {
    const c = serializeCompetition(db, getCompetition(db, req.params.id));
    if (isStagedLeague(c) && !isRotationLeague(c) && !c.fixtures.some((f) => f.stage === "final"))
      return { available: false, rows: [], reason: "The playoff outlook opens once the seeds are published." };
    const ratingRows = db
      .prepare(
        "SELECT ep.entry_id,AVG(COALESCE(r.elo,1000)) elo FROM entrant_players ep LEFT JOIN ratings r ON r.player_id=ep.player_id AND r.game=? AND r.format=? WHERE ep.competition_id=? GROUP BY ep.entry_id",
      )
      .all(c.game, c.format, c.id);
    const ratings = Object.fromEntries(
      ratingRows.map((r) => [r.entry_id, r.elo]),
    );
    const kind = game(c.game).kind,
      football = isTeamKind(kind);
    const history = db
      .prepare(
        "SELECT COUNT(*) n,COALESCE(SUM(outcome=0.5),0) draws FROM matches WHERE game=? AND status='accepted' AND forfeit=0",
      )
      .get(c.game);
    const drawRate =
      (history.draws + 10 * (KIND_RULES[kind]?.drawPrior ?? 0.2)) / (history.n + 10);
    const signature = createHash("sha256")
      .update(JSON.stringify([c, ratings, drawRate]))
      .digest("hex");
    const cached = forecastCache.get(c.id);
    let result = cached?.signature === signature ? cached.result : null;
    if (!result) {
      result = competitionForecast(c, { ratings, football, drawRate });
      if (forecastCache.size >= 30)
        forecastCache.delete(forecastCache.keys().next().value);
      forecastCache.set(c.id, { signature, result });
    }
    if (!result.available || !c.settings.conferenceLayout) return result;
    // Clinched teams wear their win face, eliminated ones their loss face.
    const status = new Map(result.rows.map((row) => [row.entry, row.status]));
    const faces = withMatchPortraits.entries(c, req.user, (id) =>
      ({ qualified: "win", champion: "win", eliminated: "loss" })[status.get(id)] || "neutral");
    return { ...result, faces };
  });
  app.get("/api/competitions/:id", async (req) => {
    const c = getCompetition(db, req.params.id);
    const view = serializeCompetition(db, c);
    const canManage = organizer(db, req.user, c);
    if (!canManage && view.settings.playoffAttendance) {
      const own = view.entries.find((entry) => entry.players.some((player) => player.id === req.user?.player_id));
      const reply = view.settings.playoffAttendance[own?.id];
      view.settings.playoffAttendance = typeof reply === "boolean" ? { [own.id]: reply } : {};
    }
    return {
      ...competitionNamesFor(req.user, view),
      canManage,
      canAdmin: admin(db, req.user, c.game),
      recap_video_id: req.user?.approved
        ? db.prepare("SELECT video_id FROM competition_recaps WHERE competition_id=?").get(c.id)?.video_id ?? null
        : null,
      fixture_recaps: req.user?.approved ? Object.fromEntries(db.prepare(`SELECT m.id,r.video_id
        FROM matches m JOIN match_recaps r ON r.match_id=m.id
        WHERE m.competition_id=? AND m.fixture_id IS NOT NULL AND m.status<>'voided'`)
        .all(c.id).map(({ id, video_id }) => [id, video_id])) : {},
    };
  });
  app.patch("/api/competitions/:id/recap", async (req) => {
    const user = participant(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(organizer(db, user, c), "Organizer access required.", 403);
      const videoId = youtubeVideoId(req.body.url);
      if (videoId)
        db.prepare(`INSERT INTO competition_recaps(competition_id,video_id) VALUES(?,?)
          ON CONFLICT(competition_id) DO UPDATE SET video_id=excluded.video_id`).run(c.id, videoId);
      else db.prepare("DELETE FROM competition_recaps WHERE competition_id=?").run(c.id);
      audit(db, user, "competition.recap", c.id, { hasRecap: Boolean(videoId) });
      return { video_id: videoId };
    });
  });
  app.get("/api/competitions/:id/predictions", async (req) =>
    bracketPredictions(db, getCompetition(db, req.params.id), req.user),
  );
  app.put("/api/competitions/:id/predictions", async (req) => {
    const user = signed(req);
    return tx(() => saveBracketPrediction(
      db, getCompetition(db, req.params.id), user, req.body?.picks,
    ));
  });
  app.post("/api/competitions/:id/media/:kind", async (req) => {
    const user = signed(req);
    const c = getCompetition(db, req.params.id);
    assert(organizer(db, user, c), "Organizer access required.", 403);
    const kind = req.params.kind;
    assert(["banner", "trophy"].includes(kind), "Choose banner or trophy.");
    const file = await req.file();
    assert(file, "Choose an image.");
    let image;
    try {
      const buffer = await file.toBuffer();
      image = await sharp(buffer, { limitInputPixels: 25000000 })
        .rotate()
        .resize(
          kind === "banner" ? 1800 : 1000,
          kind === "banner" ? 520 : 1000,
          { fit: "inside", withoutEnlargement: true },
        )
        .webp({ quality: 84 })
        .toBuffer();
    } catch {
      fail("Choose a valid image under 5 MB.");
    }
    const previous = db
      .prepare(`SELECT ${kind} image FROM competitions WHERE id=?`)
      .get(c.id)?.image;
    const name = token() + ".webp";
    const fs = await import("node:fs/promises");
    await fs.writeFile(join(uploads, name), image);
    db.prepare("UPDATE competitions SET " + kind + "=? WHERE id=?").run(
      "/uploads/" + name,
      c.id,
    );
    if (previous?.startsWith("/uploads/") && !previous.includes(".."))
      await fs
        .unlink(join(uploads, previous.slice("/uploads/".length)))
        .catch(() => {});
    audit(db, user, "competition.media", c.id, { kind });
    return { [kind]: "/uploads/" + name };
  });
  app.delete("/api/competitions/:id/media/:kind", async (req) => {
    const user = signed(req);
    const c = getCompetition(db, req.params.id);
    assert(organizer(db, user, c), "Organizer access required.", 403);
    const kind = req.params.kind;
    assert(["banner", "trophy"].includes(kind), "Choose banner or trophy.");
    const previous = db
      .prepare(`SELECT ${kind} image FROM competitions WHERE id=?`)
      .get(c.id)?.image;
    db.prepare(`UPDATE competitions SET ${kind}=NULL WHERE id=?`).run(c.id);
    if (previous?.startsWith("/uploads/") && !previous.includes(".."))
      await import("node:fs/promises").then((fs) =>
        fs
          .unlink(join(uploads, previous.slice("/uploads/".length)))
          .catch(() => {}),
      );
    audit(db, user, "competition.media-remove", c.id, { kind });
    return { [kind]: null };
  });
  app.patch("/api/competitions/:id", async (req) => {
    const u = signed(req),
      b = req.body || {};
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(organizer(db, u, c), "Organizer access required.", 403);
      if (
        b.kind !== undefined ||
        b.format !== undefined ||
        b.enrollment !== undefined
      ) {
        assert(
          ["registration", "closed"].includes(c.state),
          "The draw is fixed.",
          409,
        );
        const kind = b.kind || c.kind,
          format = b.format || c.format,
          enrollment = b.enrollment || c.enrollment;
        assert(
          ["league", "groups", "knockout"].includes(kind) &&
            ["singles", "doubles"].includes(format) &&
            ["selected", "open", "both"].includes(enrollment),
          "Invalid competition settings.",
        );
        assert(
          format === "singles" || supportsDoubles(game(c.game).kind),
          "Doubles is not available for this game.",
        );
        assert(
          format === "doubles" ||
            entries(db, c.id).every((e) => e.players.length === 1),
          "Remove pairs before switching to singles.",
        );
        assert(
          enrollment === "selected" ||
            (c.state === "closed" && enrollment === c.enrollment) ||
            Number(b.deadline || c.deadline) > Date.now(),
          "Open registration needs a future deadline.",
        );
        db.prepare(
          "UPDATE competitions SET kind=?,format=?,enrollment=? WHERE id=?",
        ).run(kind, format, enrollment, c.id);
        c.kind = kind;
        c.format = format;
        c.enrollment = enrollment;
      }
      if (b.name !== undefined)
        db.prepare("UPDATE competitions SET name=? WHERE id=?").run(
          textValue(b.name, 120),
          c.id,
        );
      if (b.description !== undefined)
        db.prepare("UPDATE competitions SET description=? WHERE id=?").run(
          typeof b.description === "string" && b.description.length <= 2000
            ? b.description.trim()
            : fail("Description must be 2,000 characters or fewer."),
          c.id,
        );
      if (b.settings !== undefined || b.format !== undefined) {
        assert(
          ["registration", "closed"].includes(c.state),
          "Rules are frozen once the draw starts.",
          409,
        );
        const s = {
          ...settings(
            { ...c.settings, ...b.settings },
            game(c.game).kind,
            c.format,
          ),
          weights: c.settings.weights,
          ...(c.kind === "groups" && c.settings.groupAssignments
            ? { groupAssignments: c.settings.groupAssignments }
            : {}),
          ...(c.kind === "league" && c.settings.conferenceLayout
            ? {
                conferenceLayout: c.settings.conferenceLayout,
                playoffs: true,
                elimination: "single",
                playoffCount: c.settings.playoffCount,
              }
            : {}),
        };
        db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(
          JSON.stringify(s),
          c.id,
        );
      }
      if (b.deadline !== undefined) {
        assert(c.state === "registration", "Registration is closed.");
        assert(Number(b.deadline) > Date.now(), "Choose a future deadline.");
        db.prepare("UPDATE competitions SET deadline=? WHERE id=?").run(
          Number(b.deadline),
          c.id,
        );
      }
      audit(db, u, "competition.edit", c.id);
      return competitionNamesFor(u, serializeCompetition(db, getCompetition(db, c.id)));
    });
  });
  app.patch("/api/competitions/:id/groups", async (req) => {
    const user = signed(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(organizer(db, user, c), "Organizer access required.", 403);
      assert(c.kind === "groups" && ["registration", "closed"].includes(c.state),
        "Assign groups before generating the draw.", 409);
      const { groups } = req.body || {};
      if (groups === null) delete c.settings.groupAssignments;
      else {
        validateGroupAssignments(c, groups, entries(db, c.id)
          .filter((entry) => !entry.withdrawn).map((entry) => entry.id));
        c.settings.groupAssignments = groups;
      }
      db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(JSON.stringify(c.settings), c.id);
      audit(db, user, "competition.group-assignments", c.id, { groups });
      return { ok: true };
    });
  });
  app.patch("/api/competitions/:id/conferences", async (req) =>
    tx(() => {
      const user = signed(req),
        c = getCompetition(db, req.params.id);
      assert(organizer(db, user, c), "Organizer access required.", 403);
      assert(
        c.kind === "league" && ["registration", "closed"].includes(c.state),
        "Configure conferences before generating a league draw.",
        409,
      );
      const layout = req.body.layout;
      if (layout !== null) {
        validateConferences(
          layout,
          entries(db, c.id)
            .filter((e) => !e.withdrawn)
            .map((e) => e.id),
        );
        const staged = layout.preset === STAGED_LEAGUE;
        assert(staged || layout.preset === undefined, "Choose a supported league calendar.");
        if (staged) {
          assert(c.game === "pickleball" && c.format === "doubles", "The staged calendar is available for pickleball doubles.");
          validateStagedLayout(layout);
          if (!isStagedLeague(c) && req.body.applyDefaults !== false) {
            c.settings.bestOf = 1;
            c.settings.bestOfByStage = {};
            c.settings.target = 11;
            c.settings.tieBreaks = [...DEFAULT_STANDINGS];
            c.settings.tieResolution = "admin";
          }
        } else conferenceSchedule(layout);
        c.settings.playoffs = true;
        c.settings.elimination = "single";
        c.settings.playoffCount = layout.conferences.reduce(
          (n, conf) => n + conf.divisions.length * (staged ? layout.divisionQualifiers : 1) + layout.wildcards,
          0,
        );
      }
      c.settings.conferenceLayout = layout;
      db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(
        JSON.stringify(c.settings),
        c.id,
      );
      audit(db, user, "competition.conferences", c.id);
      return { ok: true };
    }),
  );
  app.patch("/api/competitions/:id/table", async (req) =>
    tx(() => {
      const user = signed(req),
        c = getCompetition(db, req.params.id);
      assert(organizer(db, user, c), "Organizer access required.", 403);
      assert(c.kind !== "knockout", "This competition has no standings table.");
      const { tableColumns, tieBreaks, countNoContestForPct } = req.body;
      const next = {
        ...c.settings,
        ...(tableColumns === undefined ? {} : { tableColumns }),
      };
      const rulesChanged =
        (tieBreaks !== undefined &&
          JSON.stringify(tieBreaks) !== JSON.stringify(c.settings.tieBreaks)) ||
        (countNoContestForPct !== undefined &&
          countNoContestForPct !== !!c.settings.countNoContestForPct);
      if (rulesChanged) {
        const beforeDraw = ["registration", "closed"].includes(c.state);
        assert(
          beforeDraw ||
            (c.kind === "league" &&
              !c.settings.playoffs &&
              !c.settings.tieRounds?.length &&
              !db
                .prepare("SELECT 1 FROM qualifications WHERE competition_id=?")
                .get(c.id)),
          "Qualification rules are locked after the draw.",
          409,
        );
        if (tieBreaks !== undefined) next.tieBreaks = tieBreaks;
        if (countNoContestForPct !== undefined) {
          assert(
            typeof countNoContestForPct === "boolean",
            "Invalid no-contest setting.",
          );
          next.countNoContestForPct = countNoContestForPct;
        }
      }
      settings(next, game(c.game).kind, c.format);
      db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(
        JSON.stringify(next),
        c.id,
      );
      if (rulesChanged && c.state === "completed") {
        const rows = standings(db, { ...c, settings: next });
        assert(
          rows.length && !rows[1]?.tiedWithPrevious,
          "These rules leave the championship tied.",
          409,
        );
        db.prepare("UPDATE competitions SET champion=? WHERE id=?").run(
          rows[0].entry,
          c.id,
        );
      } else if (rulesChanged && c.state === "active")
        progress(db, { ...c, settings: next });
      audit(db, user, "competition.table", c.id);
      return { ok: true };
    }),
  );
  app.patch("/api/competitions/:id/best-of", async (req) =>
    tx(() => {
      const user = signed(req);
      const c = getCompetition(db, req.params.id);
      assert(organizer(db, user, c), "Organizer access required.", 403);
      const kind = game(c.game).kind;
      assert(!isTeamKind(kind), "This game does not use best-of scoring.");
      assert(c.state === "active", "This competition is not active.", 409);
      const values = req.body?.bestOfByStage;
      assert(values && typeof values === "object" && !Array.isArray(values), "Choose valid best-of overrides.");
      const { bestOfByStage } = settings(
        { ...c.settings, bestOfByStage: values }, kind, c.format,
      );
      const next = { ...c.settings, bestOfByStage };
      const finalRound = losersFinalRound(db, c.id);
      const recorded = db.prepare(
        `SELECT f.* FROM fixtures f JOIN matches m ON m.fixture_id=f.id
         WHERE f.competition_id=? AND m.status<>'voided'`,
      ).all(c.id);
      assert(
        recorded.every((fixture) =>
          fixtureBestOf(c.settings, fixture, finalRound) ===
          fixtureBestOf(next, fixture, finalRound),
        ),
        "Best-of lengths are locked for rounds with recorded results.",
        409,
      );
      db.prepare("UPDATE competitions SET settings=? WHERE id=?")
        .run(JSON.stringify(next), c.id);
      audit(db, user, "competition.best-of", c.id);
      return { bestOfByStage };
    }),
  );
  app.post("/api/competitions/:id/entries", async (req) => {
    const u = participant(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      const manager = organizer(db, u, c);
      assert(
        manager ||
          (c.state === "registration" &&
            c.enrollment !== "selected" &&
            Date.now() < c.deadline),
        "Registration is closed or invitation-only.",
        403,
      );
      const ids = (req.body.players || []).map(Number);
      assert(
        manager || ids.includes(u.player_id),
        "You may register yourself or your own pair.",
        403,
      );
      const id = addEntry(db, c, ids, req.body.seed);
      return { id };
    });
  });
  app.post("/api/fixtures/:id/substitute", async (req) => {
    const user = participant(req);
    return tx(() => {
      const f = db
        .prepare("SELECT * FROM fixtures WHERE id=?")
        .get(integer(req.params.id, 1));
      assert(f, "Fixture not found.", 404);
      const c = getCompetition(db, f.competition_id);
      assert(organizer(db, user, c), "Organizer access required.", 403);
      assert(
        f.status === "ready" &&
          !db.prepare("SELECT 1 FROM matches WHERE fixture_id=?").get(f.id),
        "This fixture already has a result or is not ready.",
        409,
      );
      const entry = integer(req.body.entry, 1),
        outgoing = integer(req.body.outgoing, 1),
        incoming = integer(req.body.incoming, 1);
      assert([f.a, f.b].includes(entry), "Choose an entry in this fixture.");
      const roster = fixturePlayers(db, f.id, entry).map((p) => p.player_id);
      const opposing = fixturePlayers(db, f.id, f.a === entry ? f.b : f.a);
      assert(roster.includes(outgoing), "The original lineup changed.", 409);
      assert(
        !roster.includes(incoming) &&
          !opposing.some((p) => p.player_id === incoming),
        "This player is already in this match.",
        409,
      );
      const target = db
        .prepare("SELECT profile FROM players WHERE id=?")
        .get(incoming);
      assert(
        target && !json(target.profile).merged_into,
        "Choose an available substitute.",
      );
      db.prepare(
        "DELETE FROM fixture_rosters WHERE fixture_id=? AND entry_id=?",
      ).run(f.id, entry);
      for (const player of roster)
        db.prepare("INSERT INTO fixture_rosters VALUES(?,?,?)").run(
          f.id,
          entry,
          player === outgoing ? incoming : player,
        );
      const previous = db
        .prepare(
          "SELECT original FROM fixture_substitutions WHERE fixture_id=? AND entry_id=? AND substitute=?",
        )
        .get(f.id, entry, outgoing);
      const original = previous?.original ?? outgoing;
      if (previous)
        db.prepare(
          "DELETE FROM fixture_substitutions WHERE fixture_id=? AND entry_id=? AND original=?",
        ).run(f.id, entry, original);
      if (incoming !== original)
        db.prepare("INSERT INTO fixture_substitutions VALUES(?,?,?,?,?)").run(
          f.id,
          entry,
          original,
          incoming,
          Date.now(),
        );
      audit(db, user, "fixture.substitute", f.id, {
        entry,
        outgoing,
        incoming,
      });
      return { ok: true };
    });
  });
  app.post("/api/competitions/:id/entries/:entry/withdraw", async (req) => {
    const user = participant(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id),
        entry = integer(req.params.entry, 1);
      assert(organizer(db, user, c), "Organizer access required.", 403);
      assert(
        c.kind === "league" && c.state === "active",
        "Withdrawals are available during an active league.",
        409,
      );
      const entrant = db
        .prepare(
          "SELECT withdrawn FROM entrants WHERE id=? AND competition_id=?",
        )
        .get(entry, c.id);
      assert(
        entrant && !entrant.withdrawn,
        "This seat is already withdrawn.",
        409,
      );
      const fixtures = db
        .prepare(
          "SELECT f.*,m.id match_id,m.forfeit FROM fixtures f LEFT JOIN matches m ON m.fixture_id=f.id AND m.status<>'voided' WHERE f.competition_id=? AND (f.a=? OR f.b=?)",
        )
        .all(c.id, entry, entry);
      const choices = req.body?.fixtures || {};
      for (const f of fixtures.filter((f) => f.status === "ready")) {
        const action = choices[String(f.id)];
        assert(
          ["hold", "forfeit", "no_contest"].includes(action),
          "Choose how to handle every unplayed fixture.",
          400,
        );
        const opponent = f.a === entry ? f.b : f.a;
        if (action === "forfeit") {
          forfeit(db, f.id, opponent, user);
          db.prepare(
            "INSERT OR REPLACE INTO withdrawal_awards(fixture_id,created) VALUES(?,?)",
          ).run(f.id, Date.now());
        } else if (action === "no_contest") {
          db.prepare(
            "UPDATE fixtures SET status='completed',no_contest=1,winner=NULL,loser=NULL WHERE id=?",
          ).run(f.id);
        }
      }
      db.prepare("UPDATE entrants SET withdrawn=1 WHERE id=?").run(entry);
      for (const f of fixtures.filter(
        (f) =>
          f.status === "completed" &&
          f.forfeit &&
          f.match_id &&
          db
            .prepare("SELECT 1 FROM withdrawal_awards WHERE fixture_id=?")
            .get(f.id),
      )) {
        const opponent = f.a === entry ? f.b : f.a;
        const opponentWithdrawn = db
          .prepare("SELECT withdrawn FROM entrants WHERE id=?")
          .get(opponent)?.withdrawn;
        if (!opponentWithdrawn) continue;
        db.prepare(
          "UPDATE matches SET fixture_id=NULL,status='voided',revision=revision+1 WHERE id=?",
        ).run(f.match_id);
        db.prepare(
          "UPDATE fixtures SET status='completed',no_contest=1,winner=NULL,loser=NULL WHERE id=?",
        ).run(f.id);
        db.prepare("DELETE FROM withdrawal_awards WHERE fixture_id=?").run(
          f.id,
        );
        audit(db, user, "fixture.withdrawal-no-contest", f.id, { entry });
      }
      rebuild(db, c.game, c.format);
      audit(db, user, "competition.withdraw", c.id, { entry });
      progress(db, getCompetition(db, c.id));
      return { ok: true };
    });
  });
  app.post("/api/competitions/:id/entries/:entry/replace", async (req) => {
    const user = participant(req);
    return tx(() => {
      replacePlayer(
        db,
        getCompetition(db, req.params.id),
        integer(req.params.entry, 1),
        integer(req.body.outgoing, 1),
        integer(req.body.incoming, 1),
        user,
        req.body.keep,
        req.body.effective,
      );
      return { ok: true };
    });
  });
  app.patch("/api/competitions/:id/entries/:entry/team-name", async (req) => {
    const user = participant(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      const entryId = integer(req.params.entry, 1);
      const entry = entries(db, c.id).find(({ id }) => id === entryId);
      assert(c.format === "doubles" && entry && !entry.withdrawn && entry.players.length === 2,
        "Choose a doubles team.", 404);
      assert(organizer(db, user, c) || entry.players.some((player) => player.id === user.player_id),
        "Organizer or teammate access required.", 403);
      const { name } = req.body || {};
      assert(typeof name === "string" && name.trim().length <= 60, "Enter a team name of up to 60 characters.");
      const teamName = name.trim();
      db.prepare("UPDATE entrants SET team_name=? WHERE id=?").run(teamName, entry.id);
      audit(db, user, "competition.team-name", c.id, { entry: entry.id, name: teamName });
      return { team_name: teamName };
    });
  });
  app.patch("/api/competitions/:id/entries/:entry/note", async (req) => {
    const user = participant(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(organizer(db, user, c), "Organizer access required.", 403);
      const entry = integer(req.params.entry, 1);
      const { stage, note } = req.body || {};
      assert((stage === "standings" && c.kind !== "knockout") ||
        (stage === "knockout" && (c.kind !== "league" || c.settings.playoffs)),
      "Choose a stage in this competition.");
      assert(typeof note === "string" && note.trim().length <= 500, "Enter a note of up to 500 characters.");
      const row = db.prepare("SELECT placement_notes FROM entrants WHERE id=? AND competition_id=?").get(entry, c.id);
      assert(row, "Entry not found.", 404);
      const notes = json(row.placement_notes);
      if (note.trim()) notes[stage] = note.trim();
      else delete notes[stage];
      db.prepare("UPDATE entrants SET placement_notes=? WHERE id=?").run(JSON.stringify(notes), entry);
      audit(db, user, "competition.placement-note", c.id, { entry, stage, note: notes[stage] || "" });
      return { notes };
    });
  });
  app.delete("/api/competitions/:id/entries/:entry", async (req) => {
    const u = participant(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id),
        e = entries(db, c.id).find((x) => x.id === Number(req.params.entry));
      assert(e, "Entry not found.", 404);
      assert(
        organizer(db, u, c) || e.players.some((p) => p.id === u.player_id),
        "Not your entry.",
        403,
      );
      assert(
        ["registration", "closed"].includes(c.state),
        "The draw is fixed. Declare a forfeit for a withdrawal.",
        409,
      );
      db.prepare("DELETE FROM entrants WHERE id=?").run(e.id);
      return { ok: true };
    });
  });
  app.post("/api/competitions/:id/pair", async (req) => {
    const u = signed(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(organizer(db, u, c), "Organizer access required.", 403);
      assert(
        c.format === "doubles" && ["registration", "closed"].includes(c.state),
        "Pairing is locked.",
      );
      const all = entries(db, c.id),
        a = all.find((x) => x.id === Number(req.body.a)),
        b = all.find((x) => x.id === Number(req.body.b));
      assert(
        a &&
          b &&
          a.id !== b.id &&
          a.players.length === 1 &&
          b.players.length === 1,
        "Choose two unpaired entries.",
      );
      db.prepare("UPDATE entrant_players SET entry_id=? WHERE entry_id=?").run(
        a.id,
        b.id,
      );
      db.prepare("DELETE FROM entrants WHERE id=?").run(b.id);
      return { ok: true };
    });
  });
  app.post("/api/competitions/:id/seeds", async (req) => {
    const u = signed(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(
        organizer(db, u, c) && ["registration", "closed"].includes(c.state),
        "Seeding is locked or not permitted.",
        403,
      );
      const es = entries(db, c.id);
      assert(
        Array.isArray(req.body.seeds) && req.body.seeds.length === es.length,
        "Set every seed.",
      );
      const ids = new Set();
      for (const s of req.body.seeds) {
        assert(
          es.some((e) => e.id === Number(s.id)) && !ids.has(Number(s.id)),
          "Invalid entry.",
        );
        ids.add(Number(s.id));
        db.prepare("UPDATE entrants SET seed=? WHERE id=?").run(
          integer(s.seed, 1, 10000),
          s.id,
        );
      }
      return { ok: true };
    });
  });
  app.post("/api/competitions/:id/close", async (req) => {
    const u = signed(req),
      c = getCompetition(db, req.params.id);
    assert(organizer(db, u, c), "Organizer access required.", 403);
    assert(c.state === "registration", "Registration is already closed.");
    db.prepare("UPDATE competitions SET state='closed' WHERE id=?").run(c.id);
    return { ok: true };
  });
  app.post("/api/competitions/:id/draw", async (req) => {
    const u = signed(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      draw(db, c, u);
      return competitionNamesFor(u, serializeCompetition(db, getCompetition(db, c.id)));
    });
  });
  app.delete("/api/competitions/:id", async (req) => {
    const u = signed(req);
    return tx(() =>
      deleteCompetition(db, getCompetition(db, req.params.id), u, req.body),
    );
  });
  app.post("/api/competitions/:id/qualify", async (req) => {
    const u = signed(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(
        admin(db, u, c.game) || (isStagedLeague(c) && organizer(db, u, c)),
        "An admin must resolve qualification ties.",
        403,
      );
      assert(
        isStagedLeague(c) || fixtureList(db, c.id)
          .filter((f) => ["league", "group"].includes(f.stage))
          .every((f) => f.status === "completed"),
        "Finish preliminary matches first.",
      );
      const pool = String(req.body.pool || "");
      const serialized = serializeCompetition(db, c);
      const pending = serialized.qualificationPending.find(
        (item) => item.pool === pool,
      );
      assert(pending, "There is no unresolved qualifying boundary tie.");
      assert(
        !serialized.fixtures.some(
          (f) => !["league", "group", "tiebreak"].includes(f.stage),
        ),
        "Qualification has already advanced.",
      );
      const chosen = (req.body.entries || []).map(Number);
      assert(
        chosen.length === pending.count &&
          new Set(chosen).size === pending.count &&
          pending.fixed.every((id) => chosen.includes(id)) &&
          chosen.every(
            (id) => pending.fixed.includes(id) || pending.allowed.includes(id),
          ),
        "Only the tied qualifying places may be changed; select the required number of distinct qualifiers.",
      );
      const reason = textValue(req.body.reason, 1000);
      db.prepare(
        "INSERT OR REPLACE INTO qualifications(competition_id,pool,entries,reason,actor,created) VALUES(?,?,?,?,?,?)",
      ).run(c.id, pool, JSON.stringify(chosen), reason, u.id, Date.now());
      audit(db, u, "competition.qualify", c.id, { pool, chosen, reason });
      progress(db, c);
      return { ok: true };
    });
  });
  app.post("/api/competitions/:id/tiebreak", async (req) => {
    const u = signed(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(organizer(db, u, c), "Organizer access required.", 403);
      assert(
        c.settings.tieResolution === "match",
        "This competition uses admin resolution.",
      );
      assert(
        fixtureList(db, c.id)
          .filter((f) => ["league", "group"].includes(f.stage))
          .every((f) => f.status === "completed"),
        "Finish preliminary matches first.",
      );
      const pool = String(req.body.pool || ""),
        rows = standings(db, c, pool),
        count = qualificationCount(c);
      assert(rows[count]?.tiedWithPrevious, "No qualifying boundary tie.");
      let start = count - 1;
      while (start > 0 && rows[start].tiedWithPrevious) start--;
      let end = count;
      while (rows[end + 1]?.tiedWithPrevious) end++;
      const fs = fixtureList(db, c.id);
      assert(
        fs
          .filter((f) => ["league", "group"].includes(f.stage))
          .every((f) => f.status === "completed"),
        "Finish the preliminary matches first.",
      );
      assert(
        !fs.some((f) => ["knockout", "semifinal", "final"].includes(f.stage)),
        "Qualification has already advanced.",
      );
      assert(
        !fs.some(
          (f) =>
            f.stage === "tiebreak" &&
            f.pool === pool &&
            f.status !== "completed",
        ),
        "Finish the current additional round first.",
      );
      const tied = rows.slice(start, end + 1).map((r) => r.entry),
        ids = [];
      for (let a = 0; a < tied.length; a++)
        for (let b = a + 1; b < tied.length; b++) {
          const id = Number(
            db
              .prepare(
                "INSERT INTO fixtures(competition_id,stage,pool,round,label,a,b,status) VALUES(?,'tiebreak',?,999,'Qualification tiebreak',?,?,'ready')",
              )
              .run(c.id, pool, tied[a], tied[b]).lastInsertRowid,
          );
          ids.push(id);
          for (const f of fs.filter((x) =>
            ["league", "group", "tiebreak"].includes(x.stage),
          ))
            db.prepare("INSERT OR IGNORE INTO dependencies VALUES(?,?)").run(
              f.id,
              id,
            );
        }
      (c.settings.tieRounds ??= []).push({
        fixtures: ids,
        pool,
        count,
        guaranteed: rows.slice(0, start).map((r) => r.entry),
      });
      db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(
        JSON.stringify(c.settings),
        c.id,
      );
      return { ids };
    });
  });

  app.post("/api/competitions/:id/schedule-rounds", async (req) => {
    const user = signed(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(organizer(db, user, c), "Organizer access required.", 403);
      assert(!isStagedLeague(c), "This league uses the game-week calendar.");
      const start = Number(req.body.start),
        interval = Number(req.body.intervalDays);
      assert(
        Number.isSafeInteger(start) && start > Date.now() - 86400000,
        "Choose a valid start date.",
      );
      assert(
        Number.isInteger(interval) && interval >= 1 && interval <= 30,
        "Choose 1–30 days between rounds.",
      );
      const rounds = db
        .prepare(
          "SELECT DISTINCT stage,round FROM fixtures WHERE competition_id=? AND status IN('ready','waiting') ORDER BY round,stage",
        )
        .all(c.id);
      const update = db.prepare(
        "UPDATE fixtures SET scheduled=? WHERE id=? AND scheduled IS NULL",
      );
      let assigned = 0;
      for (const [index, round] of rounds.entries()) {
        const at = start + index * interval * 86400000;
        const fixtures = db
          .prepare(
            "SELECT id FROM fixtures WHERE competition_id=? AND stage=? AND round=? AND status IN('ready','waiting') AND scheduled IS NULL",
          )
          .all(c.id, round.stage, round.round);
        for (const fixture of fixtures)
          assigned += update.run(at, fixture.id).changes;
      }
      audit(db, user, "competition.schedule", c.id, {
        assigned,
        start,
        intervalDays: interval,
      });
      return { assigned };
    });
  });
  app.patch("/api/fixtures/:id/schedule", async (req) => {
    const u = signed(req),
      f = db
        .prepare("SELECT * FROM fixtures WHERE id=?")
        .get(integer(req.params.id, 1));
    assert(f, "Fixture not found.", 404);
    const c = getCompetition(db, f.competition_id);
    assert(organizer(db, u, c), "Organizer access required.", 403);
    assert(
      ["ready", "waiting"].includes(f.status) || f.no_contest,
      "This fixture is already completed.",
    );
    const time = req.body.scheduled ? Number(req.body.scheduled) : null;
    assert(time === null || Number.isFinite(time), "Invalid scheduled time.");
    assert(!(isRotationLeague(c) && f.session_round), "League session games move together with the session date.", 409);
    if (time !== null && isStagedLeague(c)) {
      const calendar = stagedCalendar(c);
      const window = f.stage === "league" ? stagedWeekWindow(c, f.round) : calendar.playoffs;
      assert((time >= window.opens && time < window.closes) ||
        (f.stage === "league" && isStagedMakeup(calendar, window, time)),
      "Choose a time within the fixture's game week or the makeup window.");
    }
    db.prepare("UPDATE fixtures SET scheduled=? WHERE id=?").run(time, f.id);
    return { ok: true };
  });
  app.patch("/api/competitions/:id/playoff-day", async (req) => {
    const user = participant(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(organizer(db, user, c), "Organizer access required.", 403);
      assert(isStagedLeague(c) && typeof req.body?.rain === "boolean", "Choose the regular or rain date.");
      const begun = db.prepare(`SELECT 1 FROM fixtures f LEFT JOIN matches m ON m.fixture_id=f.id AND m.status<>'voided'
        WHERE f.competition_id=? AND f.stage IN ('knockout','semifinal','final')
        AND (f.status='completed' OR m.id IS NOT NULL)`).get(c.id);
      assert(!begun, "The playoff date is locked once a result is submitted.", 409);
      c.settings.useRainDate = req.body.rain;
      db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(JSON.stringify(c.settings), c.id);
      db.prepare("UPDATE fixtures SET scheduled=NULL WHERE competition_id=? AND stage IN ('knockout','semifinal','final')").run(c.id);
      audit(db, user, "competition.playoff-day", c.id, { rain: req.body.rain });
      return { ok: true };
    });
  });
  // League session settings: court count, start time and the rain date.
  app.patch("/api/competitions/:id/session", async (req) => {
    const user = participant(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(organizer(db, user, c), "Organizer access required.", 403);
      assert(isRotationLeague(c), "This league has no league session.");
      const body = req.body || {};
      const begun = db.prepare(`SELECT 1 FROM fixtures f LEFT JOIN matches m ON m.fixture_id=f.id AND m.status<>'voided'
        WHERE f.competition_id=? AND f.session_round IS NOT NULL AND (f.status='completed' OR m.id IS NOT NULL)`).get(c.id);
      if (body.courts !== undefined) {
        assert(!begun, "Courts are locked once a session result is submitted.", 409);
        c.settings.sessionCourts = integer(body.courts, 1, 10);
      }
      if (body.start !== undefined) {
        assert(body.start === null || /^([01]\d|2[0-3]):[0-5]\d$/.test(body.start), "Enter a start time such as 18:00.");
        c.settings.sessionStart = body.start;
      }
      if (body.rain !== undefined) {
        assert(typeof body.rain === "boolean", "Choose the session day or its rain date.");
        assert(!begun, "The session date is locked once a result is submitted.", 409);
        c.settings.useSessionRainDate = body.rain;
      }
      db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(JSON.stringify(c.settings), c.id);
      assignSessionCourts(db, c);
      audit(db, user, "competition.session", c.id, body);
      return { ok: true };
    });
  });
  app.patch("/api/competitions/:id/playoff-attendance", async (req) => {
    const user = participant(req);
    return tx(() => {
      const c = getCompetition(db, req.params.id);
      assert(isStagedLeague(c) && c.settings.playoffSeedsPublished && c.state === "active", "Playoff seeds are unavailable.", 409);
      const deadline = Math.min(c.settings.playoffSeedsPublished + 86400000, stagedCalendar(c).playoffs.opens);
      assert(Date.now() < deadline, "The playoff attendance window has closed.", 409);
      assert(typeof req.body?.attending === "boolean", "Choose whether your pair will attend.");
      const member = db.prepare("SELECT entry_id FROM entrant_players WHERE competition_id=? AND player_id=?").get(c.id, user.player_id);
      assert(c.settings.publishedPlayoffSeeds.flat().includes(member?.entry_id), "Only qualified pairs can confirm attendance.", 403);
      c.settings.playoffAttendance ??= {};
      c.settings.playoffAttendance[member.entry_id] = req.body.attending;
      db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(JSON.stringify(c.settings), c.id);
      audit(db, user, "competition.playoff-attendance", c.id, { entry: member.entry_id, attending: req.body.attending });
      return { ok: true };
    });
  });
  app.post("/api/fixtures/:id/forfeit", async (req) =>
    tx(() =>
      forfeit(db, req.params.id, req.body.winner, participant(req), req.body),
    ),
  );
  app.post("/api/fixtures/:id/double-forfeit", async (req) => {
    const user = participant(req);
    return tx(() => {
      const fixture = db.prepare("SELECT * FROM fixtures WHERE id=?").get(integer(req.params.id, 1));
      assert(fixture && fixture.status === "ready", "Choose a ready fixture.");
      const competition = getCompetition(db, fixture.competition_id);
      assert(organizer(db, user, competition), "Only the organizer or an admin can declare a double forfeit.", 403);
      assert(isStagedLeague(competition) && fixture.stage === "league",
        "Double forfeits are for regular-season games in a staged league.");
      assert(!db.prepare("SELECT 1 FROM matches WHERE fixture_id=? AND status<>'voided'").get(fixture.id),
        "This fixture already has a result.", 409);
      db.prepare("UPDATE fixtures SET status='completed',forfeited=1,double_forfeit=1,winner=NULL,loser=NULL WHERE id=?")
        .run(fixture.id);
      audit(db, user, "fixture.double-forfeit", fixture.id);
      progress(db, getCompetition(db, competition.id));
      return { ok: true };
    });
  });
  app.post("/api/fixtures/:id/no-contest", async (req) => {
    const user = participant(req);
    return tx(() => {
      const fixture = db
        .prepare("SELECT * FROM fixtures WHERE id=?")
        .get(integer(req.params.id, 1));
      assert(fixture && fixture.status === "ready", "Choose a ready fixture.");
      const competition = getCompetition(db, fixture.competition_id);
      assert(
        organizer(db, user, competition),
        "Only the organizer or an admin can declare a no contest.",
        403,
      );
      assert(
        !db
          .prepare(
            "SELECT 1 FROM matches WHERE fixture_id=? AND status<>'voided'",
          )
          .get(fixture.id),
        "This fixture already has a result.",
        409,
      );
      const knockout = !["league", "group", "tiebreak"].includes(fixture.stage);
      const replacement = req.body?.replacement
        ? integer(req.body.replacement, 1)
        : null;
      if (replacement) {
        assert(
          knockout && replacement !== fixture.a && replacement !== fixture.b,
          "Choose another entrant.",
        );
        assert(
          db
            .prepare(
              "SELECT 1 FROM entrants WHERE id=? AND competition_id=? AND withdrawn=0",
            )
            .get(replacement, competition.id),
          "Choose an entrant in this competition.",
        );
        assert(
          !db
            .prepare(
              "SELECT 1 FROM fixtures WHERE competition_id=? AND id<>? AND status IN ('ready','waiting') AND (a=? OR b=?)",
            )
            .get(competition.id, fixture.id, replacement, replacement),
          "This entrant already has an upcoming fixture.",
        );
      }
      db.prepare(
        "UPDATE fixtures SET status='completed', no_contest=1, winner=?, loser=NULL WHERE id=?",
      ).run(replacement, fixture.id);
      lockBracketPredictions(db, fixture);
      audit(db, user, "fixture.no-contest", fixture.id, { replacement });
      progress(db, competition);
      return { ok: true };
    });
  });
  app.get("/api/recent-results", async (req) => ({
    rows: db
      .prepare(
        "SELECT m.* FROM matches m JOIN match_chronology t ON t.id=m.id WHERE m.status='accepted' ORDER BY t.position DESC LIMIT 5",
      )
      .all()
      .map((match) => serializeMatch(db, match, req.user)),
  }));
  app.get("/api/matches", async (req) => {
    const g = req.query.game || "eafc27";
    game(g);
    const { limit, offset } = page(req.query),
      conditions = ["m.game=?", "m.status<>'voided'"],
      values = [g];
    if (req.query.from !== undefined || req.query.until !== undefined) {
      const from = integer(req.query.from, 0, 8640000000000000);
      const until = integer(req.query.until, 0, 8640000000000000);
      assert(from < until, "Choose a valid date range.");
      conditions.push("COALESCE(m.played_at,m.submitted)>=?", "COALESCE(m.played_at,m.submitted)<?");
      values.push(from, until);
    }
    if (req.query.player) {
      conditions.push(
        "EXISTS(SELECT 1 FROM match_players WHERE match_id=m.id AND player_id=?)",
      );
      values.push(integer(req.query.player, 1));
    }
    if (req.query.format) {
      conditions.push("m.format=?");
      values.push(req.query.format);
    }
    if (["submitted", "accepted"].includes(req.query.status)) {
      conditions.push("m.status=?");
      values.push(req.query.status);
    }
    if (req.query.status === "elo") {
      conditions.push(
        "m.status='accepted' AND m.elo_enabled=1 AND m.elo_checked IS NULL AND m.forfeit=0",
      );
    }
    if (req.query.q) {
      const name = req.user?.approved ? "p.name" : "public_player_name(p.name)";
      conditions.push(
        `EXISTS(SELECT 1 FROM match_players mp JOIN players p ON p.id=mp.player_id WHERE mp.match_id=m.id AND ${name} LIKE ?)`,
      );
      values.push(`%${String(req.query.q).slice(0, 100)}%`);
    }
    const where = conditions.join(" AND ");
    return {
      total: db
        .prepare(`SELECT COUNT(*) n FROM matches m WHERE ${where}`)
        .get(...values).n,
      rows: db
        .prepare(
          `SELECT m.* FROM matches m WHERE ${where} ORDER BY (SELECT position FROM match_chronology WHERE id=m.id) DESC LIMIT ? OFFSET ?`,
        )
        .all(...values, limit, offset)
        .map((m) => serializeMatch(db, m, req.user)),
      limit,
      offset,
    };
  });
  function matchDetails(match, viewer) {
    const result = serializeMatch(db, match, viewer);
    const context = matchContext(db, match, result.participants, viewer);
    const recap = viewer?.approved && match.status !== "voided"
      ? db.prepare("SELECT video_id FROM match_recaps WHERE match_id=?").get(match.id)
      : null;
    return {
      ...result, ...withMatchPortraits(result, context.kind, viewer), context,
      recap_video_id: recap?.video_id ?? null,
      permissions: { ...result.permissions, recap: canManageMatchRecap(db, match, viewer) },
    };
  }
  app.get("/api/matches/:id", async (req) => matchDetails(getMatch(db, req.params.id), req.user));
  app.patch("/api/matches/:id/recap", async (req) =>
    tx(() => updateMatchRecap(db, req.params.id, req.body.url, signed(req))),
  );
  app.get("/api/fixtures/:id/preview", async (req) => {
    const fixture = db.prepare("SELECT * FROM fixtures WHERE id=?").get(integer(req.params.id, 1));
    assert(fixture, "Fixture not found.", 404);
    const recorded = db.prepare("SELECT * FROM matches WHERE fixture_id=? AND status<>'voided'").get(fixture.id);
    if (recorded) return matchDetails(recorded, req.user);
    assert(fixture.status === "ready" && fixture.a && fixture.b, "The teams for this fixture are not ready.", 409);
    const c = getCompetition(db, fixture.competition_id);
    const roster = db.prepare("SELECT id,name,photo,profile FROM players WHERE id=?");
    const participants = [fixture.a, fixture.b].flatMap((entry, side) =>
      fixturePlayers(db, fixture.id, entry).map(({ player_id }) => {
        const { profile, ...player } = roster.get(player_id);
        return playerFor(req.user, { ...player, side, nationalities: profileNationalities(json(profile)) });
      }));
    const now = Date.now();
    const window = isStagedLeague(c) ? stagedFixtureWindow(c, fixture) : null;
    const withinWindow = !window || (now >= window.opens && (now < window.closes || organizer(db, req.user, c)));
    const match = {
      preview: true,
      game: c.game,
      format: c.format,
      fixture_id: fixture.id,
      competition_id: c.id,
      submitted: Math.min(now, fixture.scheduled ?? now),
      scheduled: fixture.scheduled,
      status: "scheduled",
      rules: { kind: game(c.game).kind },
      score: {},
      ledger: [],
      participants,
      permissions: {
        record: Boolean(req.user?.approved && withinWindow &&
          canRecordFixture(db, c, participants.map((player) => player.id), req.user)),
      },
    };
    const context = matchContext(db, match, participants, req.user);
    return { ...match, ...withMatchPortraits(match, context.kind, req.user), context };
  });
  app.post("/api/games/:game/preview", async (req) =>
    preview(db, req.params.game, req.body, signed(req)),
  );
  app.post("/api/games/:game/matches", async (req) =>
    tx(() => submit(db, req.params.game, req.body, participant(req))),
  );
  app.post("/api/matches/:id/accept", async (req) =>
    tx(() => accept(db, req.params.id, participant(req), req.body.revision)),
  );
  app.post("/api/games/:game/accept-matches", async (req) => {
    const user = participant(req);
    const slug = req.params.game;
    assert(admin(db, user, slug), "Game admin access required.", 403);
    game(slug);
    return tx(() => {
      const rows = db
        .prepare(
          `SELECT m.id,m.revision FROM matches m JOIN match_chronology t ON t.id=m.id
           WHERE m.game=? AND m.status='submitted' ORDER BY t.position`,
        )
        .all(slug);
      for (const row of rows)
        accept(db, row.id, user, row.revision, { returnMatch: false });
      return { accepted: rows.length };
    });
  });
  app.post("/api/matches/:id/elo", async (req) =>
    tx(() => checkoff(db, req.params.id, signed(req), req.body.revision)),
  );
  app.post("/api/matches/:id/forfeit", async (req) =>
    tx(() =>
      correctKnockoutForfeit(
        db, req.params.id, req.body.revision, participant(req),
      ),
    ),
  );
  app.post("/api/games/:game/elo-checkoff", async (req) => {
    const user = gameAdmin(req, req.params.game);
    game(req.params.game);
    return tx(() => {
      const rows = db
        .prepare(
          "SELECT id,revision,format FROM matches WHERE game=? AND status='accepted' AND elo_enabled=1 AND elo_checked IS NULL AND forfeit=0 ORDER BY (SELECT position FROM match_chronology WHERE id=matches.id)",
        )
        .all(req.params.game);
      for (const row of rows)
        checkoff(db, row.id, user, row.revision, { deferRebuild: true });
      for (const format of new Set(rows.map((row) => row.format)))
        rebuild(db, req.params.game, format);
      return { checked: rows.length };
    });
  });
  app.patch("/api/matches/:id/elo-enabled", async (req) =>
    tx(() => setEloEnabled(db, req.params.id, req.body, participant(req))),
  );
  app.patch("/api/matches/:id", async (req) =>
    tx(() => edit(db, req.params.id, req.body, participant(req))),
  );
  app.delete("/api/matches/:id", async (req) =>
    tx(() => edit(db, req.params.id, req.body, signed(req), true)),
  );
  app.post("/api/games/:game/recalculate", async (req) => {
    const u = gameAdmin(req, req.params.game);
    tx(() => {
      for (const f of ["singles", "doubles"]) rebuild(db, req.params.game, f);
      audit(db, u, "elo.rebuild", req.params.game);
    });
    return { ok: true };
  });
  app.get("/api/games/:game/rankings", async (req) => {
    const g = req.params.game;
    game(g);
    const f = req.query.format || "singles",
      { limit, offset } = page(req.query);
    const where = [];
    const group = playerGroupFilter(req.query.groups, "population.profile", "Invalid rankings group.");
    if (group) where.push(group);
    if (req.query.provisional === "0")
      where.push(`(SELECT COUNT(*) FROM ledger l JOIN matches m ON m.id=l.match_id
        WHERE l.player_id=population.player_id AND m.game=population.game AND m.format=population.format)>=${ESTABLISHED_MATCHES}`);
    const population = `WITH population AS (
      SELECT r.*,p.name,p.photo,p.profile,a.handle
      FROM ratings r JOIN players p ON p.id=r.player_id LEFT JOIN accounts a ON a.player_id=p.id AND a.active=1
      WHERE r.game=? AND r.format=?
    )`;
    const filters = where.length ? " WHERE " + where.join(" AND ") : "";
    const total = db.prepare(`${population} SELECT COUNT(*) n FROM population${filters}`).get(g, f).n;
    const rows = db
      .prepare(
        `${population} SELECT * FROM population${filters} ORDER BY elo DESC, player_id LIMIT ? OFFSET ?`,
      )
      .all(g, f, limit, offset)
      .map((r, index) => ({
        ...ratedRating(db, playerFor(req.user, r)),
        rank: offset + index + 1,
        profile: json(r.profile),
        ...db
          .prepare(
            "SELECT SUM(CASE WHEN m.outcome=1-mp.side THEN 1 ELSE 0 END) w,SUM(CASE WHEN m.outcome=0.5 THEN 1 ELSE 0 END) d,SUM(CASE WHEN m.outcome=mp.side THEN 1 ELSE 0 END) l FROM match_players mp JOIN matches m ON m.id=mp.match_id WHERE mp.player_id=? AND m.game=? AND m.format=? AND m.status='accepted'",
          )
          .get(r.player_id, g, f),
      }));
    return { total, rows, limit, offset };
  });
  app.get("/api/games/:game/summary", async (req) => {
    const g = req.params.game;
    game(g);
    const stats = db
      .prepare(
        "SELECT COUNT(*) matches,SUM(status='accepted') accepted,SUM(status='submitted') pending,SUM(status='accepted' AND elo_enabled=1 AND elo_checked IS NULL AND forfeit=0) elo_pending FROM matches WHERE game=? AND status<>'voided'",
      )
      .get(g);
    const players = db
      .prepare(
        "SELECT COUNT(DISTINCT mp.player_id) n FROM match_players mp JOIN matches m ON m.id=mp.match_id WHERE m.game=? AND m.status<>'voided'",
      )
      .get(g).n;
    const leader =
      db
        .prepare(
          "SELECT r.*,p.name FROM ratings r JOIN players p ON p.id=r.player_id WHERE r.game=? AND r.format='singles' ORDER BY r.elo DESC LIMIT 1",
        )
        .get(g) || null;
    return { ...stats, players, leader: leader && ratedRating(db, playerFor(req.user, leader)) };
  });
  app.get("/api/notifications", async (req) => {
    const u = signed(req),
      { limit, offset } = page(req.query);
    return {
      rows: db
        .prepare(
          "SELECT * FROM notifications WHERE account_id=? ORDER BY id DESC LIMIT ? OFFSET ?",
        )
        .all(u.id, limit, offset),
      unread: db
        .prepare(
          "SELECT COUNT(*) n FROM notifications WHERE account_id=? AND seen=0",
        )
        .get(u.id).n,
    };
  });
  app.post("/api/notifications/read", async (req) => {
    const u = signed(req);
    if (req.body.id)
      db.prepare(
        "UPDATE notifications SET seen=1 WHERE id=? AND account_id=?",
      ).run(req.body.id, u.id);
    else
      db.prepare("UPDATE notifications SET seen=1 WHERE account_id=?").run(
        u.id,
      );
    return { ok: true };
  });
  app.get("/api/admin/people", async (req) => {
    const u = signed(req);
    assert(
      u.site_admin ||
        db.prepare("SELECT 1 FROM game_admins WHERE account_id=?").get(u.id),
      "Admin access required.",
      403,
    );
    const result = playerRows(req.query, u);
    const account = db.prepare(
      "SELECT site_admin,approved,active FROM accounts WHERE player_id=?",
    );
    result.rows = result.rows.map((p) => {
      const roles = account.get(p.id);
      return {
        ...p,
        account_removed: roles?.active === 0,
        site_admin: !!roles?.site_admin,
        approved: !!roles?.approved,
        has_photo: !!p.photo,
        admin_of: p.account_id
          ? db
              .prepare("SELECT game FROM game_admins WHERE account_id=?")
              .all(p.account_id)
              .map((x) => x.game)
          : [],
      };
    });
    return result;
  });
  function administeredPlayer(req) {
    const user = signed(req);
    assert(
      user.site_admin ||
        db.prepare("SELECT 1 FROM game_admins WHERE account_id=?").get(user.id),
      "Admin access required.",
      403,
    );
    const id = integer(req.params.id, 1);
    const player = db.prepare("SELECT profile FROM players WHERE id=?").get(id);
    assert(
      player && !json(player.profile).merged_into,
      "Player not found.",
      404,
    );
    return { id, user };
  }
  const updateMarkers = db.prepare("UPDATE players SET profile=json_set(profile,'$.markers',json(?)) WHERE id=?");
  function savePlayerMarkers(id, markers, user) {
    updateMarkers.run(JSON.stringify(markers), id);
    audit(db, user, "player.markers", id, { markers });
  }
  app.patch("/api/admin/players/:id/markers", async (req) => {
    const { id, user } = administeredPlayer(req);
    const updated = validatedMarkers(req.body.markers);
    return tx(() => {
      savePlayerMarkers(id, updated, user);
      return { markers: updated };
    });
  });
  app.patch("/api/admin/players/markers", async (req) => {
    const user = site(req);
    const { marker, players, enabled } = req.body || {};
    assert(playerMarkers.includes(marker), "Choose a UVA or DC marker.");
    assert(typeof enabled === "boolean", "Choose whether to add or remove the marker.");
    assert(Array.isArray(players) && players.length, "Select at least one player.");
    const ids = [...new Set(players.map((id) => integer(id, 1)))];
    return tx(() => {
      const rows = db.prepare(`SELECT id,profile FROM players
        WHERE id IN (SELECT value FROM json_each(?)) AND json_extract(profile,'$.merged_into') IS NULL`).all(JSON.stringify(ids));
      assert(rows.length === ids.length, "One or more selected players are no longer available.", 404);
      let changed = 0;
      for (const { id, profile } of rows) {
        const existing = json(profile).markers;
        const markers = Array.isArray(existing) ? existing : [];
        if (markers.includes(marker) === enabled) continue;
        savePlayerMarkers(id, enabled ? [...markers, marker] : markers.filter((value) => value !== marker), user);
        changed++;
      }
      return { changed };
    });
  });
  app.patch("/api/admin/players/:id/profile", async (req) => {
    const user = site(req);
    const id = integer(req.params.id, 1);
    return tx(() => {
      const player = db.prepare("SELECT * FROM players WHERE id=?").get(id);
      assert(
        player && !json(player.profile).merged_into,
        "Player not found.",
        404,
      );
      const body = req.body || {},
        profile = json(player.profile);
      if (body.name !== undefined)
        db.prepare("UPDATE players SET name=? WHERE id=?").run(
          textValue(body.name, 80),
          id,
        );
      for (const key of ["favoriteTeam", "tag", "mains"]) {
        if (key in body) profile[key] = String(body[key] || "").slice(0, 160);
      }
      if (body.nationalities !== undefined) {
        profile.nationalities = nationalitiesValue(
          body.nationalities,
          profileNationalities(profile),
        );
        profile.nationality = profile.nationalities[0] || "";
      }
      db.prepare("UPDATE players SET profile=? WHERE id=?").run(
        JSON.stringify(profile),
        id,
      );
      audit(db, user, "player.profile", id, {});
      return { ok: true };
    });
  });
  app.post("/api/admin/players/:id/photo", async (req) => {
    const { id, user } = administeredPlayer(req);
    const result = await savePlayerPhoto(req, id);
    audit(db, user, "player.photo", id, { removed: false });
    return result;
  });
  app.delete("/api/admin/players/:id/photo", async (req) => {
    const { id, user } = administeredPlayer(req);
    const previous = db
      .prepare("SELECT photo FROM players WHERE id=?")
      .get(id)?.photo;
    db.prepare("UPDATE players SET photo=NULL WHERE id=?").run(id);
    if (previous?.startsWith("/uploads/") && !previous.includes(".."))
      await import("node:fs/promises").then((fs) =>
        fs
          .unlink(join(uploads, previous.slice("/uploads/".length)))
          .catch(() => {}),
      );
    audit(db, user, "player.photo", id, { removed: true });
    return { photo: null };
  });
  app.post("/api/me/invite-links", async (req) =>
    tx(() => issueLink(db, "invite", 0, participant(req))),
  );
  app.post("/api/admin/links", async (req) =>
    tx(() => {
      const user = signed(req);
      const { kind, target } = req.body;
      return issueLink(db, kind, kind === "invite" ? 0 : integer(target, 1), user);
    }),
  );
  app.get("/api/admin/roles", async (req) => {
    const viewer = site(req);
    const slug = game(req.query.game).slug;
    const { limit, offset } = page(req.query);
    const search = `%${String(req.query.q || "").slice(0, 80)}%`;
    const name = viewer.approved ? "p.name" : "public_player_name(p.name)";
    const accounts = `FROM accounts a JOIN players p ON p.id=a.player_id
      LEFT JOIN game_admins r ON r.account_id=a.id AND r.game=?`;
    const columns = "SELECT p.id,p.name,a.id account_id,a.handle";
    const candidates = `${accounts} WHERE r.account_id IS NULL AND a.site_admin=0 AND a.active=1
      AND (${name} LIKE ? OR a.handle LIKE ?)`;
    const visible = (row) => playerFor(viewer, row);
    return {
      members: db.prepare(`${columns} ${accounts} WHERE r.account_id IS NOT NULL AND a.active=1 ORDER BY ${name},p.id`).all(slug).map(visible),
      rows: db.prepare(`${columns} ${candidates} ORDER BY ${name},p.id LIMIT ? OFFSET ?`).all(slug, search, search, limit, offset).map(visible),
      total: db.prepare(`SELECT COUNT(*) n ${candidates}`).get(slug, search, search).n,
      limit,
      offset,
    };
  });
  app.post("/api/admin/roles", async (req) => {
    const u = site(req),
      b = req.body;
    game(b.game);
    assert(
      db
        .prepare("SELECT 1 FROM accounts WHERE id=? AND active=1")
        .get(integer(b.account, 1)),
      "Account not found.",
    );
    if (b.enabled)
      db.prepare("INSERT OR IGNORE INTO game_admins VALUES(?,?)").run(
        b.account,
        b.game,
      );
    else
      db.prepare("DELETE FROM game_admins WHERE account_id=? AND game=?").run(
        b.account,
        b.game,
      );
    audit(db, u, "role.update", b.account, {
      game: b.game,
      enabled: !!b.enabled,
    });
    return { ok: true };
  });
  function updateAccountHandle(id, value) {
    const handle = handleValue(value);
    assert(
      !db.prepare("SELECT 1 FROM accounts WHERE handle=? AND id<>?").get(handle, id),
      "Username is already in use.",
      409,
    );
    const { changes } = db.prepare("UPDATE accounts SET handle=? WHERE id=? AND active=1").run(handle, id);
    assert(changes, "Account not found.", 404);
    return handle;
  }
  app.patch("/api/admin/accounts/:id/handle", async (req) => {
    const user = site(req);
    const id = integer(req.params.id, 1);
    return tx(() => {
      const handle = updateAccountHandle(id, req.body.handle);
      db.prepare(`UPDATE requests SET state=CASE
          WHEN json_extract(payload,'$.handle') = ? COLLATE NOCASE THEN 'approved'
          ELSE 'rejected' END
        WHERE account_id=? AND kind='handle' AND state='pending'`).run(handle, id);
      audit(db, user, "account.handle", id, { handle });
      return { handle };
    });
  });
  app.patch("/api/admin/accounts/:id/approval", async (req) => {
    const user = site(req),
      id = integer(req.params.id, 1),
      { approved } = req.body;
    assert(typeof approved === "boolean", "Choose whether to approve access.");
    return tx(() => {
      const { changes } = db
        .prepare("UPDATE accounts SET approved=? WHERE id=? AND active=1")
        .run(Number(approved), id);
      assert(changes, "Account not found.", 404);
      db.prepare(
        "UPDATE requests SET state=? WHERE account_id=? AND kind='participation' AND state='pending'",
      ).run(approved ? "approved" : "rejected", id);
      audit(db, user, "account.approval", id, { approved });
      return { approved };
    });
  });
  app.delete("/api/admin/accounts/:id", async (req) => {
    const user = site(req);
    const id = integer(req.params.id, 1);
    assert(id !== user.id, "You cannot remove your own account.", 409);
    return tx(() => {
      const account = activeAccount.get(id);
      assert(account, "Account not found.", 404);
      // Keep the account ID for match, competition and audit references.
      db.prepare(`UPDATE accounts SET active=0, approved=0, site_admin=0,
        handle=?, email=NULL, password='', preferences='{}' WHERE id=?`)
        .run(`!removed:${id}`, id);
      db.prepare("DELETE FROM sessions WHERE account_id=?").run(id);
      db.prepare("DELETE FROM game_admins WHERE account_id=?").run(id);
      db.prepare("DELETE FROM links WHERE issuer=? OR (kind='reset' AND target=?)").run(id, id);
      db.prepare("DELETE FROM requests WHERE account_id=?").run(id);
      db.prepare("DELETE FROM notifications WHERE account_id=?").run(id);
      audit(db, user, "account.remove", id, { player: account.player_id });
      return { ok: true };
    });
  });
  app.get("/api/admin/requests", async (req) => {
    const u = site(req);
    return db
      .prepare(
        "SELECT r.*,p.name,a.handle FROM requests r JOIN accounts a ON a.id=r.account_id JOIN players p ON p.id=a.player_id WHERE r.state='pending' ORDER BY r.id LIMIT 100",
      )
      .all()
      .map((r) => ({ ...playerFor(u, r), payload: json(r.payload) }));
  });
  app.post("/api/admin/requests/:id", async (req) => {
    const u = site(req);
    return tx(() => {
      const r = db
        .prepare("SELECT * FROM requests WHERE id=? AND state='pending'")
        .get(integer(req.params.id, 1));
      assert(r, "Request not found.", 404);
      const p = json(r.payload);
      if (req.body.approve) {
        if (r.kind === "handle")
          updateAccountHandle(r.account_id, p.handle);
        else if (r.kind === "participation")
          db.prepare("UPDATE accounts SET approved=1 WHERE id=?").run(
            r.account_id,
          );
        else if (r.kind === "merge") mergePlayer(db, p.source, p.target, u);
      }
      db.prepare("UPDATE requests SET state=? WHERE id=?").run(
        req.body.approve ? "approved" : "rejected",
        r.id,
      );
      audit(db, u, "request.resolve", r.id, { approved: !!req.body.approve });
      return { ok: true };
    });
  });
  app.get("/api/admin/audit", async (req) => {
    site(req);
    const { limit, offset } = page(req.query);
    return db
      .prepare(
        "SELECT id,actor,action,subject,detail,created FROM audit ORDER BY id DESC LIMIT ? OFFSET ?",
      )
      .all(limit, offset);
  });
  app.get("/api/admin/export", async (req) => {
    const u = site(req);
    return {
      exported: new Date().toISOString(),
      games: db.prepare("SELECT * FROM games").all(),
      teams: db.prepare("SELECT * FROM teams").all(),
      catalog_images: db.prepare("SELECT * FROM catalog_images").all(),
      team_badges: db.prepare("SELECT * FROM team_badges").all(),
      team_badge_links: db.prepare("SELECT * FROM team_badge_links").all(),
      entrants: db.prepare("SELECT * FROM entrants").all(),
      entrant_players: db.prepare("SELECT * FROM entrant_players").all(),
      qualifications: db.prepare("SELECT * FROM qualifications").all(),
      players: db.prepare("SELECT * FROM players").all().map((p) => playerFor(u, p)),
      competitions: db.prepare("SELECT * FROM competitions").all(),
      fixtures: db.prepare("SELECT * FROM fixtures").all(),
      matches: db.prepare("SELECT * FROM matches").all(),
      match_players: db.prepare("SELECT * FROM match_players").all(),
      ratings: db.prepare("SELECT * FROM ratings").all(),
      ledger: db.prepare("SELECT * FROM ledger").all(),
    };
  });
  await app.register(staticPlugin, {
    root: join(root, "static"),
    prefix: "/",
    index: ["index.html"],
    cacheControl: true,
    maxAge: 0,
  });
  const profileUpload = db.prepare(`SELECT 1 FROM players WHERE photo=@url
    UNION ALL SELECT 1 FROM player_match_portraits p JOIN players owner ON owner.id=p.player_id
    WHERE p.photo=@url AND json_extract(owner.profile,'$.merged_into') IS NULL
    UNION ALL SELECT 1 FROM doubles_match_portraits p
    JOIN players a ON a.id=p.player_a JOIN players b ON b.id=p.player_b
    WHERE p.photo=@url AND json_extract(a.profile,'$.merged_into') IS NULL
      AND json_extract(b.profile,'$.merged_into') IS NULL LIMIT 1`);
  const publicUpload = db.prepare(`
    SELECT 1 FROM competitions WHERE banner=@url OR trophy=@url
    UNION ALL SELECT 1 FROM team_badges WHERE image=@url
    UNION ALL SELECT 1 FROM catalog_images WHERE image=@url
    LIMIT 1
  `);
  await app.register(staticPlugin, {
    root: uploads,
    prefix: "/uploads/",
    decorateReply: false,
    cacheControl: false,
    allowedPath: (pathname, root, req) => {
      if (pathname.startsWith("/catalog/")) return true;
      const url = "/uploads" + pathname;
      if (profileUpload.get({ url })) {
        req.privateProfilePhoto = true;
        return !!req.user?.approved;
      }
      // Serve legacy public uploads by reference. Old, unreferenced photo
      // files must stay private even after their player record is removed.
      return !!publicUpload.get({ url });
    },
    setHeaders: (reply) => {
      reply.header("Content-Type", "image/webp");
      if (!reply.request.privateProfilePhoto)
        reply.header("Cache-Control", "public,max-age=86400");
    },
  });
  app.addHook("onSend", async (req, reply, payload) => {
    if (req.privateProfilePhoto)
      reply.header("Cache-Control", "private, no-store");
    return payload;
  });
  app.addHook("onClose", async () => {
    if (!options.db) db.close();
  });
  await app.ready();
  return app;
}
