export function entrantName(entry) {
  return entry?.team_name || entry?.players.map((player) => player.name).join(" + ") || "To be decided";
}

export function groupLabel(index) {
  let label = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
  return label;
}
