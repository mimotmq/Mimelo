import { join } from "node:path";
import { unlink, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { assert, audit, integer, organizer } from "./db.js";
import { token } from "./auth.js";
import { getCompetition } from "./competitions.js";
import { MATCH_PHOTO_SLOTS } from "../static/js/match-photo-slots.js";
import { isTeamKind, KIND_RULES } from "../static/js/game-kinds.js";

export function matchPhotoSlots(match, kind) {
  if (match.status !== "accepted" || match.forfeit || (match.winner !== 0 && match.winner !== 1))
    return ["neutral", "neutral"];
  const winner = match.winner;
  let blowout = isTeamKind(kind) &&
    Math.abs(match.a_score - match.b_score) >= KIND_RULES[kind].blowout;
  if (!isTeamKind(kind)) {
    const games = match.score?.games || [];
    const scores = games.filter((game) => !game.matchTiebreak);
    const sweep = games.length && games.every((game) =>
      (game.winner ?? (game.a > game.b ? 0 : game.b > game.a ? 1 : null)) === winner);
    const won = scores.reduce((sum, game) => sum + (winner === 0 ? game.a : game.b), 0);
    const lost = scores.reduce((sum, game) => sum + (winner === 0 ? game.b : game.a), 0);
    blowout = Boolean(sweep && won > 0 && won >= 2 * lost);
  }
  return [0, 1].map((side) => {
    const outcome = side === winner ? "win" : "loss";
    return blowout ? "blowout-" + outcome : outcome;
  });
}

function portraitFor(slot, get) {
  const candidates = slot.startsWith("blowout-") ? [slot, slot.slice("blowout-".length), "neutral"]
    : slot === "neutral" ? [slot] : [slot, "neutral"];
  for (const candidate of candidates) {
    const photo = get(candidate)?.photo;
    if (photo) return { slot: candidate, photo };
  }
  return null;
}

export function registerMatchPortraits(app, { db, uploads, participant, administeredPlayer }) {
  const who = {
    me: (req) => {
      const user = participant(req);
      return { id: user.player_id, user };
    },
    admin: (req) => {
      participant(req);
      return administeredPlayer(req);
    },
  };
  const list = db.prepare("SELECT slot,photo FROM player_match_portraits WHERE player_id=?");
  const get = db.prepare("SELECT photo FROM player_match_portraits WHERE player_id=? AND slot=?");
  const store = db.prepare(`INSERT INTO player_match_portraits(player_id,slot,photo) VALUES(?,?,?)
    ON CONFLICT(player_id,slot) DO UPDATE SET photo=excluded.photo`);
  const remove = db.prepare("DELETE FROM player_match_portraits WHERE player_id=? AND slot=?");
  const activePlayer = db.prepare("SELECT 1 FROM players WHERE id=? AND json_extract(profile,'$.merged_into') IS NULL");
  const isSlot = (slot) => MATCH_PHOTO_SLOTS.some(([value]) => value === slot);
  const removeFile = (photo) => photo && unlink(join(uploads, photo.slice("/uploads/".length))).catch(() => {});
  async function upload(req, maxEdge) {
    const file = await req.file();
    assert(file, "Choose a PNG or WebP photo.");
    const buffer = await file.toBuffer();
    let converted;
    try {
      const image = sharp(buffer, { limitInputPixels: 25000000 });
      const metadata = await image.metadata();
      if (!["png", "webp"].includes(metadata.format) || (metadata.pages ?? 1) > 1)
        throw new Error("Unsupported photo");
      converted = await image.rotate().resize({
        width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true,
      }).webp({ quality: 85 }).toBuffer();
    } catch {
      assert(false, "Choose a valid still PNG or WebP photo up to 5 MB.");
    }
    const filename = token() + ".webp";
    await writeFile(join(uploads, filename), converted, { flag: "wx" });
    return "/uploads/" + filename;
  }
  const change = db.transaction(({ id, user }, slot, photo) => {
    assert(activePlayer.get(id), "Player not found.", 404);
    const previous = get.get(id, slot)?.photo;
    if (photo) store.run(id, slot, photo);
    else remove.run(id, slot);
    audit(db, user, "player.match-portrait", id, { slot, removed: !photo });
    return previous;
  });

  for (const [mode, path] of [
    ["me", "/api/me/match-portraits"],
    ["admin", "/api/admin/players/:id/match-portraits"],
  ]) {
    app.get(path, async (req) => {
      const { id } = who[mode](req);
      return { portraits: Object.fromEntries(list.all(id).map(({ slot, photo }) => [slot, photo])) };
    });
    app.post(path + "/:slot", async (req) => {
      const person = who[mode](req), { slot } = req.params;
      assert(isSlot(slot), "Choose a match photo slot.");
      const photo = await upload(req, 512);
      let previous;
      try {
        previous = change(person, slot, photo);
      } catch (error) {
        await removeFile(photo);
        throw error;
      }
      await removeFile(previous);
      return { photo };
    });
    app.delete(path + "/:slot", async (req) => {
      const person = who[mode](req), { slot } = req.params;
      assert(isSlot(slot), "Choose a match photo slot.");
      await removeFile(change(person, slot, null));
      return { photo: null };
    });
  }

  const pairScope = "player_a=? AND player_b=? AND COALESCE(competition_id,0)=?";
  const pairList = db.prepare(`SELECT slot,photo FROM doubles_match_portraits WHERE ${pairScope}`);
  const pairGet = db.prepare(`SELECT photo FROM doubles_match_portraits WHERE ${pairScope} AND slot=?`);
  const pairStore = db.prepare(`INSERT INTO doubles_match_portraits(player_a,player_b,competition_id,slot,photo)
    VALUES(?,?,?,?,?) ON CONFLICT DO UPDATE SET photo=excluded.photo`);
  const pairRemove = db.prepare(`DELETE FROM doubles_match_portraits WHERE ${pairScope} AND slot=?`);
  const used = db.prepare("SELECT 1 FROM doubles_match_portraits WHERE photo=? LIMIT 1");
  const alternatives = db.prepare(`SELECT DISTINCT COALESCE(p.competition_id,0) id, c.name, c.game
    FROM doubles_match_portraits p LEFT JOIN competitions c ON c.id=p.competition_id
    WHERE p.player_a=? AND p.player_b=? AND COALESCE(p.competition_id,0)<>? ORDER BY id DESC`);
  const pairEntrant = db.prepare(`SELECT ep.player_id FROM entrant_players ep JOIN entrants e ON e.id=ep.entry_id
    WHERE e.id=? AND e.competition_id=? ORDER BY ep.player_id`);
  const withPartner = db.prepare(`SELECT DISTINCT p.id,p.name FROM doubles_match_portraits d JOIN players p
    ON p.id=CASE WHEN d.player_a=@player THEN d.player_b ELSE d.player_a END
    WHERE (d.player_a=@player OR d.player_b=@player) AND json_extract(p.profile,'$.merged_into') IS NULL
    ORDER BY p.name,p.id`);
  app.get("/api/me/doubles-match-portraits", async (req) => ({
    partners: withPartner.all({ player: participant(req).player_id }),
  }));

  function pairTarget(req) {
    const user = participant(req);
    if (req.params.competition) {
      const c = getCompetition(db, integer(req.params.competition, 1));
      const players = pairEntrant.all(integer(req.params.entry, 1), c.id).map((p) => p.player_id);
      assert(c.format === "doubles" && players.length === 2, "Choose a doubles entrant.", 404);
      assert(players.includes(user.player_id) || organizer(db, user, c), "Organizer or teammate access required.", 403);
      return { scope: [...players, c.id], user };
    }
    const partner = integer(req.params.partner, 1);
    assert(partner !== user.player_id && activePlayer.get(partner), "Choose an active doubles partner.", 404);
    const players = [user.player_id, partner].sort((a, b) => a - b);
    assert(pairList.all(...players, 0).length || alternatives.all(...players, 0).length,
      "No saved team photos for this pair.", 404);
    return { scope: [...players, 0], user };
  }
  const settings = (scope) => ({
    portraits: Object.fromEntries(pairList.all(...scope).map(({ slot, photo }) => [slot, photo])),
    sources: alternatives.all(...scope),
  });
  const changePair = db.transaction(({ scope, user }, slot, photo) => {
    const [a, b, c] = scope;
    const previous = pairGet.get(...scope, slot)?.photo;
    if (photo) pairStore.run(a, b, c || null, slot, photo);
    else pairRemove.run(...scope, slot);
    audit(db, user, "doubles.match-portrait", c || a, { players: [a, b], competition: c || null, slot, removed: !photo });
    return previous && !used.get(previous) ? previous : null;
  });
  const reusePair = db.transaction(({ scope, user }, source) => {
    const [a, b, c] = scope;
    const photos = pairList.all(a, b, source);
    assert(source !== c && photos.length, "No saved team photos for this pair in that source.", 404);
    for (const { slot, photo } of photos)
      if (!pairGet.get(...scope, slot)) pairStore.run(a, b, c || null, slot, photo);
    audit(db, user, "doubles.reuse-match-portraits", c || a, { players: [a, b], competition: c || null, source });
    return settings(scope);
  });
  for (const path of [
    "/api/competitions/:competition/entries/:entry/match-portraits",
    "/api/me/doubles-match-portraits/:partner",
  ]) {
    app.get(path, async (req) => settings(pairTarget(req).scope));
    app.post(path + "/reuse", async (req) => reusePair(pairTarget(req), integer(req.body?.source, 0)));
    app.post(path + "/:slot", async (req) => {
      const { scope } = pairTarget(req), { slot } = req.params;
      assert(isSlot(slot), "Choose a match photo slot.");
      const photo = await upload(req, 768);
      let previous;
      try {
        const target = pairTarget(req);
        assert(scope.every((id, index) => id === target.scope[index]), "The pair changed. Reopen the photo editor.", 409);
        previous = changePair(target, slot, photo);
      } catch (error) {
        await removeFile(photo);
        throw error;
      }
      await removeFile(previous);
      return { photo };
    });
    app.delete(path + "/:slot", async (req) => {
      const target = pairTarget(req), { slot } = req.params;
      assert(isSlot(slot), "Choose a match photo slot.");
      await removeFile(changePair(target, slot, null));
      return { photo: null };
    });
  }

  const substitutes = db.prepare("SELECT 1 FROM fixture_substitutions WHERE fixture_id=? AND entry_id=? LIMIT 1");
  const fixture = db.prepare("SELECT a,b FROM fixtures WHERE id=?");
  const decorate = (match, kind, viewer) => {
    if (!viewer?.approved)
      return { participants: match.participants.map((player) => ({ ...player, photo: null })) };
    const slots = matchPhotoSlots(match, kind);
    const entries = match.format === "doubles" && match.fixture_id ? fixture.get(match.fixture_id) : null;
    const substituted = [entries?.a, entries?.b].map((id) => Boolean(id && substitutes.get(match.fixture_id, id)));
    const participants = match.participants.map((player) => {
      const slot = slots[player.side];
      const portrait = !substituted[player.side] && portraitFor(slot, (candidate) => get.get(player.id, candidate));
      return portrait ? { ...player, match_portrait: portrait } : player;
    });
    if (match.format !== "doubles") return { participants };
    const team_portraits = slots.map((slot, side) => {
      const pair = participants.filter((player) => player.side === side).map((p) => p.id).sort((a, b) => a - b);
      if (substituted[side] || pair.length !== 2) return null;
      return portraitFor(slot, (candidate) => pairGet.get(...pair, match.competition_id || 0, candidate));
    });
    return { participants, team_portraits, substituted_sides: substituted };
  };
  // One face per entrant: the pair's own photo for this competition, else each player's.
  decorate.entries = (c, viewer, slotFor) => {
    if (!viewer?.approved) return {};
    return Object.fromEntries(c.entries.filter((e) => !e.withdrawn).map((e) => {
      const slot = slotFor(e.id), ids = e.players.map((p) => p.id).sort((a, b) => a - b);
      const pair = ids.length === 2 && portraitFor(slot, (candidate) => pairGet.get(...ids, c.id, candidate));
      if (pair) return [e.id, { slot: pair.slot, pair: true, people: [{ name: e.name, photo: pair.photo }] }];
      return [e.id, {
        slot,
        people: e.players.map((p) => {
          const own = portraitFor(slot, (candidate) => get.get(p.id, candidate));
          return { name: p.name, photo: own?.photo || p.photo || null, portrait: Boolean(own) };
        }),
      }];
    }));
  };
  return decorate;
}
