import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { seedMaddenCatalog } from "./madden-catalog.js";
export const games = [
  ["eafc27", "EA FC 27", "fc", "ea-fc-27.png"],
  ["madden27", "Madden NFL 27", "madden", "madden-27.webp"],
  ["tennis", "Tennis", "tennis", "tennis-logo.png"],
  ["tt", "Table tennis", "tt", "tt-logo.png"],
  ["smash", "Super Smash Bros.", "smash", "smash-logo.png"],
  ["pickleball", "Pickleball", "pickleball", "pickleball.svg"],
];
export const DOUBLES_KINDS = ["tennis", "smash", "pickleball", "fc", "madden"];
// Listing order for games, independent of when each row was first inserted.
export const gameOrder = (slug) => {
  const index = games.findIndex(([s]) => s === slug);
  return index < 0 ? games.length : index;
};
export const supportsDoubles = (kind) => DOUBLES_KINDS.includes(kind);
export const weights = {
  friendly: 0.8,
  league: 1,
  group: 1,
  knockout: 1.1,
  semifinal: 1.1,
  final: 1.2,
};
export function openDb(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.exec(`
 CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS players(id INTEGER PRIMARY KEY,name TEXT NOT NULL,profile TEXT NOT NULL DEFAULT '{}',photo TEXT,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS player_match_portraits(player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,slot TEXT NOT NULL CHECK(slot IN ('blowout-win','win','neutral','loss','blowout-loss')),photo TEXT NOT NULL UNIQUE,PRIMARY KEY(player_id,slot));
 CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY,player_id INTEGER NOT NULL UNIQUE REFERENCES players(id),handle TEXT NOT NULL UNIQUE COLLATE NOCASE,email TEXT UNIQUE COLLATE NOCASE,password TEXT NOT NULL,site_admin INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 1,preferences TEXT NOT NULL DEFAULT '{}',created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS games(slug TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,logo TEXT NOT NULL,weights TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS game_admins(account_id INTEGER REFERENCES accounts(id),game TEXT REFERENCES games(slug),PRIMARY KEY(account_id,game));
 CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,account_id INTEGER NOT NULL REFERENCES accounts(id),csrf TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,agent TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS sessions_account ON sessions(account_id);
 CREATE TABLE IF NOT EXISTS links(token TEXT PRIMARY KEY,kind TEXT NOT NULL,target INTEGER NOT NULL,issuer INTEGER NOT NULL REFERENCES accounts(id),expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS requests(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,account_id INTEGER NOT NULL REFERENCES accounts(id),payload TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS teams(id INTEGER PRIMARY KEY,game TEXT NOT NULL REFERENCES games(slug),code TEXT NOT NULL,name TEXT NOT NULL,overall REAL CHECK(overall IS NULL OR overall BETWEEN 0 AND 100),nation TEXT NOT NULL DEFAULT '',league TEXT NOT NULL DEFAULT '',gender TEXT NOT NULL DEFAULT 'men',updated INTEGER NOT NULL,UNIQUE(game,code));
 CREATE TABLE IF NOT EXISTS catalog_images(game TEXT NOT NULL REFERENCES games(slug),kind TEXT NOT NULL CHECK(kind IN ('team','fighter','stage')),key TEXT NOT NULL,image TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(game,kind,key));
 CREATE TABLE IF NOT EXISTS team_badges(id INTEGER PRIMARY KEY,name TEXT NOT NULL,image TEXT NOT NULL UNIQUE,updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS team_badge_links(code TEXT NOT NULL,gender TEXT NOT NULL,badge_id INTEGER NOT NULL REFERENCES team_badges(id),PRIMARY KEY(code,gender));
 CREATE TABLE IF NOT EXISTS competitions(id INTEGER PRIMARY KEY,game TEXT NOT NULL REFERENCES games(slug),owner INTEGER NOT NULL REFERENCES accounts(id),name TEXT NOT NULL,kind TEXT NOT NULL,format TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'registration',enrollment TEXT NOT NULL,deadline INTEGER,settings TEXT NOT NULL,created INTEGER NOT NULL,champion INTEGER);
 CREATE TABLE IF NOT EXISTS competition_recaps(competition_id INTEGER PRIMARY KEY REFERENCES competitions(id) ON DELETE CASCADE,video_id TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS competitions_game ON competitions(game,id);
 CREATE TABLE IF NOT EXISTS doubles_match_portraits(
   competition_id INTEGER REFERENCES competitions(id) ON DELETE CASCADE,
   player_a INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
   player_b INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
   slot TEXT NOT NULL CHECK(slot IN ('blowout-win','win','neutral','loss','blowout-loss')),
   photo TEXT NOT NULL,CHECK(player_a<player_b));
 CREATE UNIQUE INDEX IF NOT EXISTS doubles_match_portraits_pair
   ON doubles_match_portraits(player_a,player_b,COALESCE(competition_id,0),slot);
 CREATE INDEX IF NOT EXISTS doubles_match_portraits_photo ON doubles_match_portraits(photo);
 CREATE TABLE IF NOT EXISTS entrants(id INTEGER PRIMARY KEY,competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,seed INTEGER,withdrawn INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS entrant_players(entry_id INTEGER NOT NULL REFERENCES entrants(id) ON DELETE CASCADE,competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,player_id INTEGER NOT NULL REFERENCES players(id),PRIMARY KEY(entry_id,player_id),UNIQUE(competition_id,player_id));
 CREATE TABLE IF NOT EXISTS fixtures(id INTEGER PRIMARY KEY,competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,stage TEXT NOT NULL,pool TEXT NOT NULL DEFAULT '',round INTEGER NOT NULL,label TEXT NOT NULL,a INTEGER REFERENCES entrants(id),b INTEGER REFERENCES entrants(id),source_a TEXT,source_b TEXT,status TEXT NOT NULL DEFAULT 'waiting',winner INTEGER REFERENCES entrants(id),loser INTEGER REFERENCES entrants(id),scheduled INTEGER,conditional INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS roster_changes(id INTEGER PRIMARY KEY, entry_id INTEGER NOT NULL REFERENCES entrants(id) ON DELETE CASCADE, outgoing INTEGER NOT NULL REFERENCES players(id), incoming INTEGER NOT NULL REFERENCES players(id), changed INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS fixture_substitutions(fixture_id INTEGER NOT NULL REFERENCES fixtures(id) ON DELETE CASCADE, entry_id INTEGER NOT NULL REFERENCES entrants(id) ON DELETE CASCADE, original INTEGER NOT NULL REFERENCES players(id), substitute INTEGER NOT NULL REFERENCES players(id), assigned INTEGER NOT NULL, PRIMARY KEY(fixture_id,entry_id,original));
 CREATE TABLE IF NOT EXISTS fixture_rosters(fixture_id INTEGER NOT NULL REFERENCES fixtures(id) ON DELETE CASCADE,entry_id INTEGER NOT NULL REFERENCES entrants(id) ON DELETE CASCADE,player_id INTEGER NOT NULL REFERENCES players(id),PRIMARY KEY(fixture_id,entry_id,player_id));
 CREATE INDEX IF NOT EXISTS fixtures_comp ON fixtures(competition_id,stage,round);
 CREATE TABLE IF NOT EXISTS dependencies(parent INTEGER NOT NULL REFERENCES fixtures(id) ON DELETE CASCADE,child INTEGER NOT NULL REFERENCES fixtures(id) ON DELETE CASCADE,PRIMARY KEY(parent,child));
 CREATE TABLE IF NOT EXISTS bracket_predictions(competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,picks TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(competition_id,account_id));
 CREATE TABLE IF NOT EXISTS bracket_prediction_locks(competition_id INTEGER PRIMARY KEY REFERENCES competitions(id) ON DELETE CASCADE,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS qualifications(id INTEGER PRIMARY KEY,competition_id INTEGER NOT NULL REFERENCES competitions(id),pool TEXT NOT NULL,entries TEXT NOT NULL,reason TEXT NOT NULL,actor INTEGER NOT NULL REFERENCES accounts(id),created INTEGER NOT NULL,UNIQUE(competition_id,pool));
 CREATE TABLE IF NOT EXISTS matches(id INTEGER PRIMARY KEY,game TEXT NOT NULL REFERENCES games(slug),competition_id INTEGER REFERENCES competitions(id),fixture_id INTEGER UNIQUE REFERENCES fixtures(id),format TEXT NOT NULL,score TEXT NOT NULL,a_score REAL NOT NULL,b_score REAL NOT NULL,outcome REAL NOT NULL,winner INTEGER,status TEXT NOT NULL DEFAULT 'submitted',revision INTEGER NOT NULL DEFAULT 1,submitted INTEGER NOT NULL,submitter INTEGER NOT NULL REFERENCES accounts(id),accepted INTEGER,acceptor INTEGER REFERENCES accounts(id),elo_enabled INTEGER NOT NULL DEFAULT 1,elo_checked INTEGER,elo_checker INTEGER REFERENCES accounts(id),rules TEXT NOT NULL,team_snapshot TEXT,forfeit INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS matches_timeline ON matches(game,format,submitted,id);
 CREATE INDEX IF NOT EXISTS matches_review ON matches(game,status,elo_checked);
 CREATE TABLE IF NOT EXISTS match_recaps(match_id INTEGER PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,video_id TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS match_players(match_id INTEGER NOT NULL REFERENCES matches(id),player_id INTEGER NOT NULL REFERENCES players(id),side INTEGER NOT NULL CHECK(side IN(0,1)),PRIMARY KEY(match_id,player_id));
 CREATE INDEX IF NOT EXISTS match_players_player ON match_players(player_id,match_id);
 CREATE TABLE IF NOT EXISTS confirmations(match_id INTEGER NOT NULL REFERENCES matches(id),revision INTEGER NOT NULL,side INTEGER NOT NULL,actor INTEGER NOT NULL REFERENCES accounts(id),PRIMARY KEY(match_id,revision,side));
 CREATE TABLE IF NOT EXISTS revisions(match_id INTEGER NOT NULL REFERENCES matches(id),revision INTEGER NOT NULL,payload TEXT NOT NULL,actor INTEGER NOT NULL REFERENCES accounts(id),created INTEGER NOT NULL,PRIMARY KEY(match_id,revision));
 CREATE TABLE IF NOT EXISTS ratings(game TEXT NOT NULL REFERENCES games(slug),format TEXT NOT NULL,player_id INTEGER NOT NULL REFERENCES players(id),elo REAL NOT NULL,peak REAL NOT NULL,PRIMARY KEY(game,format,player_id));
 CREATE TABLE IF NOT EXISTS ledger(match_id INTEGER NOT NULL REFERENCES matches(id),player_id INTEGER NOT NULL REFERENCES players(id),revision INTEGER NOT NULL,before REAL NOT NULL,delta REAL NOT NULL,after REAL NOT NULL,PRIMARY KEY(match_id,player_id));
 CREATE INDEX IF NOT EXISTS ledger_player ON ledger(player_id,match_id);
 CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY,account_id INTEGER NOT NULL REFERENCES accounts(id),kind TEXT NOT NULL,message TEXT NOT NULL,href TEXT NOT NULL,created INTEGER NOT NULL,seen INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS notifications_account ON notifications(account_id,seen,id);
 CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,actor INTEGER REFERENCES accounts(id),action TEXT NOT NULL,subject TEXT NOT NULL,detail TEXT NOT NULL,created INTEGER NOT NULL);
 INSERT OR IGNORE INTO migrations VALUES(1);
 `);
  const insert = db.prepare("INSERT OR IGNORE INTO games VALUES(?,?,?,?,?)");
  for (const g of games) insert.run(...g, JSON.stringify(weights));
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=2").get()) return;
    // Preserve old uploads in the library. If editions disagree, the newest
    // upload becomes the shared default; all older badges remain selectable.
    const legacy = db
      .prepare(
        `SELECT c.*,t.name,t.gender FROM catalog_images c
      JOIN teams t ON t.game=c.game AND t.code=c.key
      JOIN games g ON g.slug=t.game AND g.kind='fc'
      WHERE c.kind='team' ORDER BY c.updated DESC,c.game DESC`,
      )
      .all();
    for (const row of legacy) {
      db.prepare(
        "INSERT OR IGNORE INTO team_badges(name,image,updated) VALUES(?,?,?)",
      ).run(row.name + " · " + row.gender, row.image, row.updated);
      const badge = db
        .prepare("SELECT id FROM team_badges WHERE image=?")
        .get(row.image);
      db.prepare(
        "INSERT OR IGNORE INTO team_badge_links(code,gender,badge_id) VALUES(?,?,?)",
      ).run(row.key, row.gender, badge.id);
    }
    db.prepare("DELETE FROM catalog_images WHERE kind='team'").run();
    db.prepare("INSERT INTO migrations VALUES(2)").run();
  })();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=5").get()) return;
    db.exec(
      "ALTER TABLE matches ADD COLUMN played_at INTEGER; ALTER TABLE matches ADD COLUMN duration_minutes INTEGER",
    );
    db.exec(
      "CREATE INDEX matches_played_timeline ON matches(game,format,COALESCE(played_at,submitted),id)",
    );
    db.prepare("INSERT INTO migrations VALUES(5)").run();
  })();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=6").get()) return;
    db.exec(
      "ALTER TABLE fixtures ADD COLUMN no_contest INTEGER NOT NULL DEFAULT 0",
    );
    db.prepare("INSERT INTO migrations VALUES(6)").run();
  })();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=7").get()) return;
    db.exec(
      "ALTER TABLE accounts ADD COLUMN approved INTEGER NOT NULL DEFAULT 1",
    );
    db.prepare("INSERT INTO migrations VALUES(7)").run();
  })();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=8").get()) return;
    db.exec(
      "ALTER TABLE competitions ADD COLUMN description TEXT NOT NULL DEFAULT ''; ALTER TABLE competitions ADD COLUMN banner TEXT; ALTER TABLE competitions ADD COLUMN trophy TEXT",
    );
    db.prepare("INSERT INTO migrations VALUES(8)").run();
  })();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=9").get()) return;
    db.exec(
      "CREATE TABLE IF NOT EXISTS withdrawal_awards(fixture_id INTEGER PRIMARY KEY REFERENCES fixtures(id) ON DELETE CASCADE, created INTEGER NOT NULL)",
    );
    db.prepare("INSERT INTO migrations VALUES(9)").run();
  })();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=10").get()) return;
    db.exec(
      "ALTER TABLE fixtures ADD COLUMN forfeited INTEGER NOT NULL DEFAULT 0",
    );
    db.prepare("INSERT INTO migrations VALUES(10)").run();
  })();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=11").get()) return;
    db.exec(`
      CREATE TABLE competition_views(account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE, viewed INTEGER NOT NULL,
        PRIMARY KEY(account_id,competition_id));
      CREATE TABLE competition_activity(competition_id INTEGER PRIMARY KEY REFERENCES competitions(id) ON DELETE CASCADE, updated INTEGER NOT NULL);
      INSERT INTO competition_activity
        SELECT competition_id, MAX(stamp) FROM (
          SELECT id AS competition_id, created AS stamp FROM competitions
          UNION ALL SELECT c.id,a.created FROM audit a JOIN competitions c ON c.id=a.subject WHERE a.action LIKE 'competition.%'
          UNION ALL SELECT f.competition_id,a.created FROM audit a JOIN fixtures f ON f.id=a.subject WHERE a.action LIKE 'fixture.%'
          UNION ALL SELECT m.competition_id,MAX(m.submitted,COALESCE(m.accepted,0),COALESCE(m.elo_checked,0)) FROM matches m WHERE m.competition_id IS NOT NULL
          UNION ALL SELECT m.competition_id,r.created FROM revisions r JOIN matches m ON m.id=r.match_id WHERE m.competition_id IS NOT NULL
        ) GROUP BY competition_id;
    `);
    for (const table of ["competitions", "fixtures", "matches", "entrants", "entrant_players", "qualifications"]) {
      for (const event of table === "competitions" ? ["INSERT", "UPDATE"] : ["INSERT", "UPDATE", "DELETE"]) {
        const row = event === "DELETE" ? "OLD" : "NEW";
        const id = table === "competitions" ? row + ".id" : row + ".competition_id";
        db.exec(`CREATE TRIGGER activity_${table}_${event} AFTER ${event} ON ${table}
          BEGIN INSERT INTO competition_activity SELECT id,CAST(unixepoch('subsec')*1000 AS INTEGER)
            FROM competitions WHERE id=${id}
            ON CONFLICT(competition_id) DO UPDATE SET updated=excluded.updated; END`);
      }
    }
    db.exec(`
      CREATE TRIGGER activity_fixture_substitute AFTER INSERT ON audit WHEN NEW.action='fixture.substitute'
      BEGIN UPDATE competition_activity SET updated=NEW.created
        WHERE competition_id=(SELECT competition_id FROM fixtures WHERE id=NEW.subject); END;
      INSERT INTO migrations VALUES(11);
    `);
  })();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=13").get()) return;
    db.exec(`ALTER TABLE entrants ADD COLUMN placement_notes TEXT NOT NULL DEFAULT '{}';
      INSERT INTO migrations VALUES(13);`);
  })();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=14").get()) return;
    db.exec(`ALTER TABLE entrants ADD COLUMN team_name TEXT NOT NULL DEFAULT '';
      INSERT INTO migrations VALUES(14);`);
  })();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=15").get()) return;
    db.exec(`ALTER TABLE teams ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1));
      INSERT INTO migrations VALUES(15);`);
  })();
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM migrations WHERE version=16").get()) return;
    // A rotation-group placeholder stores which ranked teams fill it; session fixtures add a round, court and wave.
    db.exec(`ALTER TABLE fixtures ADD COLUMN slot TEXT;
      ALTER TABLE fixtures ADD COLUMN session_round INTEGER;
      ALTER TABLE fixtures ADD COLUMN court INTEGER;
      ALTER TABLE fixtures ADD COLUMN wave INTEGER;
      ALTER TABLE fixtures ADD COLUMN double_forfeit INTEGER NOT NULL DEFAULT 0;
      INSERT INTO migrations VALUES(16);`);
  })();
  // Connected overlaps form a single sortable group. This makes the ordering
  // deterministic even when A overlaps B and B overlaps C, but A misses C.
  db.exec(`CREATE TEMP VIEW match_chronology AS
    WITH intervals AS (
      SELECT id,game,format,submitted,duration_minutes,
        COALESCE(played_at,submitted) AS start,
        COALESCE(played_at,submitted)+COALESCE(duration_minutes,0)*60000 AS finish
      FROM matches WHERE status<>'voided'
    ), bounds AS (
      SELECT *,MAX(finish) OVER (ORDER BY start,id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS previous_end
      FROM intervals
    ), groups AS (
      SELECT *,SUM(CASE WHEN previous_end IS NULL OR start>previous_end THEN 1 ELSE 0 END)
        OVER (ORDER BY start,id) AS grp FROM bounds
    ), grouped AS (
      SELECT *,MIN(start) OVER (PARTITION BY grp) AS group_start FROM groups
    )
    SELECT id,ROW_NUMBER() OVER (ORDER BY group_start,grp,
      duration_minutes IS NULL,duration_minutes,submitted,id) AS position FROM grouped`);
  seedMaddenCatalog(db);
  return db;
}
export const json = (v, fallback = {}) => {
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
};
export const fail = (message, statusCode = 400) => {
  throw Object.assign(new Error(message), { statusCode });
};
export const assert = (condition, message, status = 400) => {
  if (!condition) fail(message, status);
};
export const textValue = (v, max = 120) => {
  assert(
    typeof v === "string" && v.trim().length && v.trim().length <= max,
    `Enter text between 1 and ${max} characters.`,
  );
  return v.trim();
};
export const integer = (v, min = 0, max = 1000000000) => {
  assert(
    Number.isSafeInteger(Number(v)) && Number(v) >= min && Number(v) <= max,
    `Enter a whole number between ${min} and ${max}.`,
  );
  return Number(v);
};
export const page = (q = {}) => ({
  limit: Math.min(100, integer(q.limit ?? 25, 1)),
  offset: integer(q.offset ?? 0, 0),
});
export function audit(db, actor, action, subject, detail = {}) {
  db.prepare(
    "INSERT INTO audit(actor,action,subject,detail,created) VALUES(?,?,?,?,?)",
  ).run(
    actor?.id || null,
    action,
    String(subject),
    JSON.stringify(detail),
    Date.now(),
  );
}
export function admin(db, user, game) {
  return (
    !!user &&
    (!!user.site_admin ||
      !!db
        .prepare("SELECT 1 FROM game_admins WHERE account_id=? AND game=?")
        .get(user.id, game))
  );
}
export function organizer(db, user, comp) {
  // An account whose approval was revoked keeps no organizer power.
  return !!user && Boolean(user.approved || user.site_admin) &&
    (user.id === comp.owner || admin(db, user, comp.game));
}
export function notify(db, game, players, kind, message, href) {
  const recipients = db
    .prepare(
      `SELECT DISTINCT a.id,a.preferences FROM accounts a WHERE a.active=1 AND (a.player_id IN (SELECT value FROM json_each(?)) OR a.site_admin=1 OR EXISTS(SELECT 1 FROM game_admins g WHERE g.account_id=a.id AND g.game=?))`,
    )
    .all(JSON.stringify(players), game);
  for (const a of recipients)
    if (json(a.preferences)[kind] !== false)
      db.prepare(
        "INSERT INTO notifications(account_id,kind,message,href,created) VALUES(?,?,?,?,?)",
      ).run(a.id, kind, message, href, Date.now());
}
