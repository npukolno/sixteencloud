import { readFile } from 'node:fs/promises';

function timedLines(lrc) {
  const lines = [];
  for (const line of lrc.split(/\r?\n/)) {
    const prefix = /^(?:\[\d+:\d{2}(?:\.\d{1,3})?\])+/.exec(line.trimStart())?.[0];
    if (!prefix) continue;
    const text = line.trimStart().slice(prefix.length).trim();
    const key = text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ');
    if (!key) continue;
    for (const [, minutes, seconds] of prefix.matchAll(/\[(\d+):(\d{2}(?:\.\d{1,3})?)\]/g)) {
      lines.push({ key, start: Number(minutes) * 60 + Number(seconds) });
    }
  }
  return lines.sort((a, b) => a.start - b.start);
}

// Match the longest sequence of identical lines. Break ties using timing error
// so a missing occurrence does not shift every repeated chorus.
function matchLines(reference, actual) {
  const width = actual.length + 1;
  const cells = (reference.length + 1) * width;
  const matches = new Uint32Array(cells);
  const error = new Float64Array(cells);
  const steps = new Uint8Array(cells);
  for (let row = 1; row <= reference.length; row++) {
    for (let col = 1; col <= actual.length; col++) {
      const cell = row * width + col;
      const up = cell - width;
      const left = cell - 1;
      const useUp = matches[up] > matches[left] || (matches[up] === matches[left] && error[up] <= error[left]);
      const best = useUp ? up : left;
      matches[cell] = matches[best];
      error[cell] = error[best];
      steps[cell] = useUp ? 1 : 2;
      const a = reference[row - 1];
      const b = actual[col - 1];
      if (a.key !== b.key) continue;
      const previous = up - 1;
      const count = matches[previous] + 1;
      const cost = error[previous] + Math.abs(b.start - a.start);
      if (count < matches[cell] || (count === matches[cell] && cost > error[cell])) continue;
      matches[cell] = count;
      error[cell] = cost;
      steps[cell] = 3;
    }
  }
  const deltas = [];
  for (let row = reference.length, col = actual.length; row && col;) {
    const step = steps[row * width + col];
    if (step === 3) deltas.push(actual[col - 1].start - reference[row - 1].start);
    if (step !== 2) row--;
    if (step !== 1) col--;
  }
  return deltas;
}

const [referencePath, actualPath] = process.argv.slice(2);
if (!referencePath || !actualPath) throw new Error('Usage: node scripts/evaluate-lyricsync.mjs reference.lrc output.lrc');
const [reference, actual] = (await Promise.all([referencePath, actualPath].map(file => readFile(file, 'utf8')))).map(timedLines);
if (!reference.length) throw new Error('The reference has no timed lyrics');
const errors = matchLines(reference, actual).map(Math.abs).sort((a, b) => a - b);
const quantile = fraction => {
  if (!errors.length) return null;
  const i = (errors.length - 1) * fraction;
  const low = Math.floor(i);
  return Number((errors[low] + (errors[Math.ceil(i)] - errors[low]) * (i - low)).toFixed(3));
};
console.log(JSON.stringify({
  referenceLines: reference.length, generatedLines: actual.length, matchedLines: errors.length,
  coverage: errors.length / reference.length, within500ms: errors.filter(error => error <= 0.5).length / reference.length,
  medianAbsoluteErrorSeconds: quantile(0.5), p90AbsoluteErrorSeconds: quantile(0.9),
}, null, 2));
if (!errors.length) process.exitCode = 1;
