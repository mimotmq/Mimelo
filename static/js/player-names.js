export function shortPlayerName(name) {
  if (!name) return name;
  const words = name.trim().split(/\s+/u);
  if (words.length < 2) return name;
  return words[0] + " " + Array.from(words.at(-1))[0];
}
