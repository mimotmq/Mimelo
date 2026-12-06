import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import { createApp } from "../server/app.js";
import { register, passwordHash } from "../server/auth.js";
import { matchPhotoSlots } from "../server/match-portraits.js";

test("match photo slots distinguish neutral, ordinary results, and blowouts", () => {
  const football = { status: "accepted", winner: 0, a_score: 4, b_score: 1 };
  assert.deepEqual(matchPhotoSlots(football, "fc"), ["blowout-win", "blowout-loss"]);
  assert.deepEqual(matchPhotoSlots({ ...football, winner: 1, a_score: 2, b_score: 2 }, "fc"), ["loss", "win"]);
  assert.deepEqual(matchPhotoSlots({ ...football, winner: null }, "fc"), ["neutral", "neutral"]);
  assert.deepEqual(matchPhotoSlots({ ...football, forfeit: 1 }, "fc"), ["neutral", "neutral"]);
  const pickleball = { status: "accepted", winner: 1, score: { games: [{ a: 4, b: 11 }] } };
  assert.deepEqual(matchPhotoSlots(pickleball, "pickleball"), ["blowout-loss", "blowout-win"]);
  assert.deepEqual(matchPhotoSlots({ ...pickleball, score: { games: [{ a: 9, b: 11 }] } }, "pickleball"), ["loss", "win"]);
  assert.deepEqual(matchPhotoSlots({ ...pickleball, status: "submitted" }, "pickleball"), ["neutral", "neutral"]);
});

test("rectangular portrait uploads and scoreless doubles fixture summaries respect player permissions", async (t) => {
  const uploads = await mkdtemp(join(tmpdir(), "mimelo-match-portraits-"));
  const app = await createApp({ database: ":memory:", uploads });
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    await app.close();
    await rm(uploads, { recursive: true, force: true });
  });
  const password = "MatchPortraitFixture!";
  const hash = await passwordHash(password);
  const users = ["Admin", "Organizer", "Avery Lane", "Casey West", "Morgan Bell", "Riley Lee", "Spectator"].map((name, i) =>
    register(app.db, { name, handle: "matchportrait" + i }, hash, null, i === 0));
  const [admin, organizer, a, b, c, d, spectator] = users;
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const browserContext = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await browserContext.newPage();
  const requestHeaders = { "x-mimelo-request": "1" };
  const login = async (context, user) => {
    const response = await context.request.post(base + "/api/login", {
      headers: requestHeaders, data: { identity: user.handle, password },
    });
    assert.equal(response.status(), 200);
    return { ...requestHeaders, "x-csrf-token": (await response.json()).csrf };
  };
  const call = async (context, headers, path, data, method = "POST", expected = 200) => {
    const response = await context.request.fetch(base + "/api/" + path, {
      headers, method, ...(data === undefined ? {} : { data }),
    });
    assert.equal(response.status(), expected, await response.text());
    return response.json();
  };
  const playerHeaders = await login(browserContext, a);
  const adminContext = await browser.newContext();
  const adminHeaders = await login(adminContext, admin);
  const organizerContext = await browser.newContext();
  const organizerHeaders = await login(organizerContext, organizer);
  const spectatorContext = await browser.newContext();
  const spectatorHeaders = await login(spectatorContext, spectator);
  const picture = await sharp({ create: {
    width: 720, height: 1080, channels: 4, background: { r: 30, g: 130, b: 190, alpha: 0.65 },
  } }).png().toBuffer();
  const photo = { name: "portrait.png", mimeType: "image/png", buffer: picture };
  const visit = async (path) => {
    await page.goto(base + path);
    await page.waitForFunction(() => document.body.dataset.ready === "true");
  };
  await visit("/account.html");
  await page.getByText("Match summary photos", { exact: true }).click();
  await page.getByLabel("Upload Neutral photo", { exact: true }).setInputFiles(photo);
  await page.getByRole("status").filter({ hasText: "Neutral photo saved." }).waitFor();
  const { portraits } = await call(browserContext, playerHeaders, "me/match-portraits", undefined, "GET");
  const file = await browserContext.request.get(base + portraits.neutral);
  const metadata = await sharp(await file.body()).metadata();
  assert.deepEqual([metadata.format, metadata.width, metadata.height, metadata.hasAlpha], ["webp", 341, 512, true]);
  assert.equal(file.headers()["cache-control"], "private, no-store");
  assert.equal((await page.request.get(base + "/api/players/" + a.player_id).then((r) => r.json())).photo, null);
  const adminPath = `admin/players/${a.player_id}/match-portraits/blowout-win`;
  const adminUpload = (context, headers) => context.request.post(base + "/api/" + adminPath, {
    headers, multipart: { photo },
  });
  assert.equal((await adminUpload(spectatorContext, spectatorHeaders)).status(), 403);
  const winning = await adminUpload(adminContext, adminHeaders);
  assert.equal(winning.status(), 200);
  const winningPhoto = (await winning.json()).photo;

  const sides = [[a.player_id, b.player_id], [c.player_id, d.player_id]];
  const score = { bestOf: 1, target: 11, games: [{ a: 11, b: 3 }] };
  const historic = await call(adminContext, adminHeaders, "games/pickleball/matches", { format: "doubles", sides, score, played_at: Date.now() - 3600000 });
  await call(adminContext, adminHeaders, `matches/${historic.id}/accept`, { revision: 1 });
  const completed = await call(browserContext, playerHeaders, `matches/${historic.id}`, undefined, "GET");
  assert.deepEqual(completed.participants.find((p) => p.id === a.player_id).match_portrait, { slot: "blowout-win", photo: winningPhoto });
  const upload = (context, headers, path) => context.request.post(base + "/api/" + path, {
    headers, multipart: { photo },
  });
  const historicPath = `matches/${historic.id}`;
  await call(adminContext, adminHeaders, adminPath, {}, "DELETE");
  const neutralFallback = await call(browserContext, playerHeaders, historicPath, undefined, "GET");
  assert.equal(neutralFallback.participants.find((p) => p.id === a.player_id).match_portrait.slot, "neutral");
  assert.equal((await upload(browserContext, playerHeaders, "me/match-portraits/win")).status(), 200);
  const winFallback = await call(browserContext, playerHeaders, historicPath, undefined, "GET");
  assert.equal(winFallback.participants.find((p) => p.id === a.player_id).match_portrait.slot, "win");

  const createCup = (name) => call(organizerContext, organizerHeaders, "competitions", {
    name, game: "pickleball", format: "doubles", kind: "knockout",
    entries: sides, settings: { bestOf: 1, target: 11 },
  });
  const cup = await createCup("Portrait Cup");
  const entry = cup.entries.find((e) => e.players.some((p) => p.id === a.player_id));
  const teamPath = `competitions/${cup.id}/entries/${entry.id}/match-portraits`;
  await call(spectatorContext, spectatorHeaders, teamPath, undefined, "GET", 403);
  const draw = await call(organizerContext, organizerHeaders, `competitions/${cup.id}/draw`, {});
  const fixture = draw.fixtures[0];
  const path = `fixtures/${fixture.id}/preview`;
  const preview = await call(organizerContext, organizerHeaders, path, undefined, "GET");
  assert.equal(preview.permissions.record, true);
  assert.equal(preview.context.h2h.meetings, 1);
  assert.equal(preview.participants.find((player) => player.id === a.player_id).match_portrait.photo, portraits.neutral);
  assert.equal(preview.a_score, undefined);
  const outsider = await call(spectatorContext, spectatorHeaders, path, undefined, "GET");
  assert.equal(outsider.permissions.record, false);
  await call(spectatorContext, spectatorHeaders, "games/pickleball/matches", { fixture: fixture.id, score }, "POST", 403);
  const anonymous = await browser.newContext();
  assert.equal((await anonymous.request.get(base + portraits.neutral)).status(), 404);
  const publicPreview = await anonymous.request.get(base + "/api/" + path).then((r) => r.json());
  assert.equal(publicPreview.permissions.record, false);
  assert(publicPreview.participants.every((player) => player.match_portrait === undefined));
  const publicPage = await anonymous.newPage();
  await publicPage.goto(`${base}/competition.html?game=pickleball&id=${cup.id}&view=bracket`);
  await publicPage.locator(`[data-bracket-preview="${fixture.id}"]`).click();
  const publicDialog = publicPage.getByRole("dialog", { name: "Pre-match summary" });
  await publicDialog.locator(".match-pose-silhouette").first().waitFor();
  assert.equal(await publicDialog.locator(".match-pose-silhouette").count(), 4);
  assert.equal(await publicDialog.locator(".match-outcome-portrait").count(), 0);

  await visit(`/competition.html?game=pickleball&id=${cup.id}&view=bracket`);
  await page.locator(`[data-bracket-preview="${fixture.id}"]`).click();
  const dialog = page.getByRole("dialog", { name: "Pre-match summary", exact: true });
  await dialog.waitFor();
  assert.equal(await dialog.locator(".match-overview-preview .match-main-score").innerText(), "vs");
  assert.equal(await dialog.locator(".match-overview-preview .tennis-scoreboard").count(), 0);
  assert.equal(await dialog.locator(".match-outcome-portrait").getAttribute("src"), portraits.neutral);
  assert.equal(await dialog.locator(".match-pose-silhouette").count(), 3);
  assert.match(await dialog.innerText(), /1 previous meeting/);
  const teammateColumns = await dialog.locator(".match-overview-players").first()
    .locator(".match-overview-person").evaluateAll((players) => players.map((player) => player.getBoundingClientRect().x));
  assert.equal(teammateColumns.length, 2);
  assert(teammateColumns[0] < teammateColumns[1]);
  const previewPositions = await dialog.locator(".match-outcome-portrait, .match-main-score, .match-overview-side").evaluateAll(
    (els) => els.map((el) => el.getBoundingClientRect().toJSON()));
  const [photoRect, sideRect, scoreRect] = previewPositions;
  assert(photoRect.bottom <= sideRect.top);
  assert(scoreRect.top >= sideRect.bottom);
  await dialog.getByRole("link", { name: "Record result" }).click();
  await page.waitForURL(/view=record/);
  await page.waitForFunction(() => document.body.dataset.ready === "true");
  assert.equal(await page.locator("#load-error").count(), 0);

  await visit(`/competition.html?game=pickleball&id=${cup.id}&view=overview`);
  await page.locator("#registration-panel summary").click();
  await page.getByRole("button", { name: "Team photos" }).click();
  const teamDialog = page.getByRole("dialog", { name: /Team photos/ });
  await teamDialog.getByLabel("Upload Neutral photo", { exact: true }).setInputFiles(photo);
  await teamDialog.getByRole("status").filter({ hasText: "Neutral photo saved." }).waitFor();
  const savedTeam = await call(browserContext, playerHeaders, teamPath, undefined, "GET");
  const teamPhoto = savedTeam.portraits.neutral;
  const teamFile = await browserContext.request.get(base + teamPhoto);
  const teamMetadata = await sharp(await teamFile.body()).metadata();
  assert.deepEqual([teamMetadata.width, teamMetadata.height, teamMetadata.hasAlpha], [512, 768, true]);
  assert.equal((await anonymous.request.get(base + teamPhoto)).status(), 404);
  assert.equal((await anonymous.request.get(base + "/api/" + path).then((r) => r.json())).team_portraits, undefined);
  await page.keyboard.press("Escape");
  await visit(`/competition.html?game=pickleball&id=${cup.id}&view=bracket`);
  await page.locator(`[data-bracket-preview="${fixture.id}"]`).click();
  assert.equal(await dialog.locator("[data-pair] img").getAttribute("src"), teamPhoto);
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  }
  if (process.env.MIMELO_MATCH_PHOTO_ARTIFACTS)
    await dialog.screenshot({ path: "artifacts/match-overview-team-1440.png" });
  await page.keyboard.press("Escape");

  const second = await createCup("Second Portrait Cup");
  const nextEntry = second.entries.find((e) => e.players.some((p) => p.id === a.player_id));
  const nextPath = `competitions/${second.id}/entries/${nextEntry.id}/match-portraits`;
  const otherEntry = second.entries.find((e) => e.id !== nextEntry.id);
  await call(organizerContext, organizerHeaders, `competitions/${second.id}/entries/${otherEntry.id}/match-portraits/reuse`, { source: cup.id }, "POST", 404);
  const reused = await call(organizerContext, organizerHeaders, nextPath + "/reuse", { source: cup.id });
  assert.equal(reused.portraits.neutral, teamPhoto);

  await visit("/account.html");
  await page.getByText("Friendly doubles team photos", { exact: true }).click();
  await page.getByLabel("Reuse photos from").selectOption(String(cup.id));
  await page.getByRole("button", { name: "Fill empty slots" }).click();
  await page.getByRole("status").filter({ hasText: "Team photos saved." }).waitFor();
  assert.deepEqual((await call(browserContext, playerHeaders, historicPath, undefined, "GET")).team_portraits[0],
    { slot: "neutral", photo: teamPhoto });
  await call(browserContext, playerHeaders, teamPath + "/neutral", {}, "DELETE");
  assert.equal((await browserContext.request.get(base + teamPhoto)).status(), 200);

  const nextDraw = await call(organizerContext, organizerHeaders, `competitions/${second.id}/draw`, {});
  const nextFixture = nextDraw.fixtures[0];
  await call(organizerContext, organizerHeaders, `fixtures/${nextFixture.id}/substitute`, {
    entry: nextEntry.id, outgoing: b.player_id, incoming: spectator.player_id,
  });
  const subPreview = await call(browserContext, playerHeaders, `fixtures/${nextFixture.id}/preview`, undefined, "GET");
  const subSide = subPreview.participants.find((p) => p.id === a.player_id).side;
  assert.equal(subPreview.team_portraits[subSide], null);
  assert(subPreview.participants.filter((p) => p.side === subSide).every((p) => !p.match_portrait));
  assert.equal(subPreview.substituted_sides[subSide], true);
  assert.equal((await upload(browserContext, playerHeaders, "me/photo")).status(), 200);
  assert.equal((await upload(spectatorContext, spectatorHeaders, "me/photo")).status(), 200);
  await visit(`/competition.html?game=pickleball&id=${second.id}&view=bracket`);
  await page.locator(`[data-bracket-preview="${nextFixture.id}"]`).click();
  const substitutePhotos = dialog.locator(`[data-side="${subSide}"] .match-outcome-profile`);
  await substitutePhotos.nth(1).waitFor();
  assert.equal(await substitutePhotos.count(), 2);
  await page.keyboard.press("Escape");

  const submission = await call(organizerContext, organizerHeaders, "games/pickleball/matches", { fixture: fixture.id, score });
  assert.equal(submission.status, "submitted");

  await visit("/account.html");
  await page.getByText("Match summary photos", { exact: true }).click();
  await page.getByRole("button", { name: "Remove Neutral photo" }).click();
  await page.getByRole("status").filter({ hasText: "Neutral photo removed." }).waitFor();
  assert.equal((await browserContext.request.get(base + portraits.neutral)).status(), 404);

  assert.equal((await upload(adminContext, adminHeaders, `admin/players/${c.player_id}/photo`)).status(), 200);
  for (let i = 0; i < 10; i++) {
    const match = await call(adminContext, adminHeaders, "games/pickleball/matches", { format: "doubles", sides, score });
    await call(adminContext, adminHeaders, `matches/${match.id}/accept`, { revision: 1 });
  }
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await visit(`/player.html?game=pickleball&player=${a.player_id}`);
    const recent = page.locator(".player-recent-panel");
    assert.equal(await recent.locator("[data-match]").count(), 10);
    const overview = await page.locator("#pp-overview").boundingBox();
    const panel = await recent.boundingBox();
    assert(Math.abs(panel.width - overview.width) <= 1);
    await recent.getByRole("button", { name: "Load older matches" }).click();
    await recent.locator(`[data-match="${historic.id}"]`).click();
    const result = page.getByRole("dialog", { name: "Match result", exact: true });
    await result.locator(".match-doubles-avatar img").first().waitFor();
    assert.equal(await result.locator(".match-overview-players [data-fit-player-name]").count(), 4);
    assert(await result.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
    const scoreBounds = await result.locator(".match-main-score").boundingBox();
    const identityBounds = await result.locator(".match-overview-identities").boundingBox();
    assert(Math.abs(scoreBounds.x + scoreBounds.width / 2 - (identityBounds.x + identityBounds.width / 2)) <= 1);
    if (process.env.MIMELO_MATCH_PHOTO_ARTIFACTS)
      await result.screenshot({ path: `artifacts/match-overview-doubles-${width}.png` });
    await page.keyboard.press("Escape");
  }
});
