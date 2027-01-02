// Split a line into an opening part and the rest, so that the voice can start
// with the opening while the rest is still being made. Very short openings
// ("Hm. Right.") are joined to the next sentence, because they'd sound choppy.
const MIN_OPENING = 24
const MIN_REST = 14

export function splitForSpeech(text) {
  const ends = /[.?!…]+["'”’)]*\s+/g
  let m
  while ((m = ends.exec(text))) {
    const cut = m.index + m[0].length
    const before = text.slice(0, cut).trim()
    const rest = text.slice(cut).trim()
    if (/\b(?:Mr|Mrs|Ms|Dr|vs|etc|e\.g|i\.e)\.$/i.test(before)) continue
    if (before.length >= MIN_OPENING && rest.length >= MIN_REST) return [before, rest]
  }
  return [text]
}
