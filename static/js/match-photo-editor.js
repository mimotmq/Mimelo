import { MATCH_PHOTO_SLOTS } from "./match-photo-slots.js";

export function mountMatchPhotoEditor(anchor, endpoint, { team = false } = {}) {
  const { $, esc } = UI;
  const panel = document.createElement("details");
  panel.className = "profile-match-photos";
  const prefix = "match-photo-" + crypto.randomUUID();
  panel.innerHTML = `<summary>${team ? "Team match photos" : "Match summary photos"}</summary>
    <p class="hint">Use a transparent PNG or WebP up to 5 MB. Photos keep their proportions and are resized to at most ${team ? 768 : 512} pixels on the longest edge.</p>
    ${team ? '<div class="form-actions" data-photo-sources hidden></div>' : ""}
    <div class="match-photo-grid"></div><p class="hint" role="status"></p>`;
  anchor.after(panel);
  const grid = $(".match-photo-grid", panel), status = $("[role=status]", panel);
  let loaded = false, loading = false;

  panel.addEventListener("toggle", async () => {
    if (!panel.open || loaded || loading) return;
    loading = true;
    status.textContent = "Loading photos…";
    try {
      const { portraits, sources } = await APP.api(endpoint);
      grid.innerHTML = MATCH_PHOTO_SLOTS.map(([slot, label]) => {
        const id = prefix + "-" + slot;
        return `<section class="match-photo-slot" aria-labelledby="${id}-label">
          <h3 id="${id}-label">${esc(label)}</h3><div class="match-photo-preview" aria-hidden="true"></div>
          <div class="match-photo-actions"><button type="button" class="btn btn-outline btn-sm" data-choose-photo aria-label="Choose ${esc(label)} photo">Upload</button>
          <input type="file" id="${id}" accept="image/png,image/webp" aria-label="Upload ${esc(label)} photo" hidden>
          <button type="button" class="btn btn-ghost btn-sm" aria-label="Remove ${esc(label)} photo">Remove</button></div>
        </section>`;
      }).join("");
      const refreshSlots = MATCH_PHOTO_SLOTS.map(([slot, label], index) => {
        const tile = grid.children[index];
        const preview = $(".match-photo-preview", tile), file = $("input", tile);
        const chooser = $("[data-choose-photo]", tile), remove = $("button:not([data-choose-photo])", tile);
        function refresh() {
          const photo = portraits[slot];
          preview.innerHTML = photo ? `<img src="${esc(photo)}" alt="">` : "";
          chooser.textContent = photo ? "Replace" : "Upload";
          remove.hidden = !photo;
        }
        async function save(image) {
          chooser.disabled = file.disabled = remove.disabled = true;
          status.textContent = image ? `Saving ${label.toLowerCase()} photo…` : `Removing ${label.toLowerCase()} photo…`;
          const body = image ? new FormData() : {};
          if (image) body.append("photo", image);
          try {
            const { photo } = await APP.api(endpoint + "/" + slot, body, image ? "POST" : "DELETE");
            portraits[slot] = photo;
            refresh();
            status.textContent = image ? `${label} photo saved.` : `${label} photo removed.`;
          } catch (error) {
            status.textContent = error.message;
          } finally {
            file.value = "";
            chooser.disabled = file.disabled = remove.disabled = false;
          }
        }
        file.onchange = () => { if (file.files[0]) save(file.files[0]); };
        chooser.onclick = () => file.click();
        remove.onclick = () => save(null);
        refresh();
        return refresh;
      });
      if (sources?.length) {
        const reuse = $("[data-photo-sources]", panel);
        reuse.hidden = false;
        reuse.innerHTML = UI.select("Reuse photos from", prefix + "-source", sources.map(({ id, name, game }) =>
          [id, id ? `${name} · ${APP.games.find((item) => item.slug === game)?.name || game}` : "Friendlies"])) +
          '<button type="button" class="btn btn-outline btn-sm">Fill empty slots</button>';
        const select = $("select", reuse), button = $("button", reuse);
        button.onclick = async () => {
          button.disabled = true;
          status.textContent = "Reusing photos…";
          try {
            const { portraits: updated } = await APP.api(endpoint + "/reuse", { source: Number(select.value) }, "POST");
            Object.assign(portraits, updated);
            refreshSlots.forEach((refresh) => refresh());
            status.textContent = "Team photos saved.";
          } catch (error) {
            status.textContent = error.message;
          } finally {
            button.disabled = false;
          }
        };
      }
      loaded = true;
      status.textContent = "";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      loading = false;
    }
  });
  return panel;
}

export function mountFriendlyDoublesPhotos(anchor) {
  const panel = document.createElement("details");
  panel.className = "profile-match-photos";
  panel.innerHTML = `<summary>Friendly doubles team photos</summary><div data-friendly-photos></div>`;
  anchor.after(panel);
  const container = UI.$("[data-friendly-photos]", panel);
  panel.addEventListener("toggle", async () => {
    if (!panel.open) return;
    container.textContent = "Loading partners…";
    try {
      const { partners } = await APP.api("me/doubles-match-portraits");
      if (!partners.length) {
        container.textContent = "Save a team photo in a competition to reuse it in friendlies with that partner.";
        return;
      }
      container.innerHTML = UI.select("Partner", "friendly-photo-partner", partners.map(({ id, name }) => [id, name]));
      const select = UI.$("select", container);
      let editor;
      function showPartner() {
        editor?.remove();
        editor = mountMatchPhotoEditor(select.closest(".field"), `me/doubles-match-portraits/${select.value}`, { team: true });
        editor.open = true;
      }
      select.onchange = showPartner;
      showPartner();
    } catch (error) {
      container.textContent = error.message;
    }
  });
}
