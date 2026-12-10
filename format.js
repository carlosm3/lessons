// Strings for times and sizes. Pure; no DOM.

// Anything that is not a positive, finite number counts as zero.
function positive(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function wholeMinutes(seconds) {
  return Math.max(1, Math.round(positive(seconds) / 60));
}

// 754 -> "12:34". Floors. Minutes keep counting past 59.
export function clock(seconds) {
  const s = Math.floor(positive(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// 1803 -> "30 min". Rounds; never less than "1 min".
export function minutes(seconds) {
  return `${wholeMinutes(seconds)} min`;
}

// (754, 1798) -> "17 min left". Rounds; never less than "1 min left".
export function minutesLeft(t, total) {
  return `${wholeMinutes(total - t)} min left`;
}

// 129789882 -> "130 MB". Decimal megabytes, rounded.
export function megabytes(bytes) {
  return `${Math.round(positive(bytes) / 1e6)} MB`;
}
