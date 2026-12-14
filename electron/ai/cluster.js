// The maths behind Organize's grouping and placement, on embedding vectors
// (lists of numbers that capture what a piece of text means):
//   kmeans      find natural clusters of similar files
//   similarity  how alike two things are (cosine, -1…1)
//   axisScore   where a file falls between two opposite ideas (-1…1)

function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
  return sum;
}

function norm(a) {
  return Math.sqrt(dot(a, a)) || 1;
}

function similarity(a, b) {
  return dot(a, b) / (norm(a) * norm(b));
}

function mean(vectors) {
  const out = new Array(vectors[0].length).fill(0);
  for (const v of vectors) for (let i = 0; i < v.length; i += 1) out[i] += v[i] / vectors.length;
  return out;
}

// A sensible number of clusters for n files: about √(n/2), between 2 and 9.
function chooseK(n) {
  if (n < 4) return 1;
  return Math.max(2, Math.min(9, Math.round(Math.sqrt(n / 2))));
}

// k-means on cosine similarity, with a deterministic spread-out start (each
// next centre is the file least like the ones chosen so far), so the same
// workspace clusters the same way every time. → cluster index per vector.
function kmeans(vectors, k, iterations = 25) {
  if (k <= 1 || vectors.length <= k) return vectors.map((_, i) => (k <= 1 ? 0 : i));
  const centres = [vectors[0]];
  while (centres.length < k) {
    let best = 0;
    let bestScore = Infinity;
    vectors.forEach((v, i) => {
      const nearest = Math.max(...centres.map((c) => similarity(v, c)));
      if (nearest < bestScore) { bestScore = nearest; best = i; }
    });
    centres.push(vectors[best]);
  }
  let assignment = new Array(vectors.length).fill(0);
  for (let round = 0; round < iterations; round += 1) {
    const next = vectors.map((v) => {
      let best = 0;
      centres.forEach((c, j) => { if (similarity(v, c) > similarity(v, centres[best])) best = j; });
      return best;
    });
    const settled = next.every((c, i) => c === assignment[i]);
    assignment = next;
    for (let j = 0; j < k; j += 1) {
      const members = vectors.filter((_, i) => assignment[i] === j);
      if (members.length) centres[j] = mean(members);
    }
    if (settled && round > 0) break;
  }
  return assignment;
}

// -1 (like `low`) … 1 (like `high`), relative to how far apart the two ends are.
function axisScore(vector, low, high) {
  return similarity(vector, high) - similarity(vector, low);
}

// Spreads raw scores across -1…1 (so a set that all leans one way still uses the axis).
function spread(scores) {
  const max = Math.max(...scores.map(Math.abs), 1e-6);
  return scores.map((s) => s / max);
}

module.exports = { similarity, kmeans, chooseK, axisScore, spread };
