/**
 * NumPy-like helpers on TypedArrays for fast skin signature matching & pixel masks.
 */

/**
 * Compute L1 distances between every row of a flat Uint8Array/Int32Array matrix (rows x cols)
 * and a target vector v (length cols). Returns Int32Array of length rows.
 * Equivalent to: np.abs(mat - v).sum(axis=1)
 */
export function absDiffSumAxis1(mat, rows, cols, v) {
  const out = new Int32Array(rows);
  const cols8 = cols & ~7;
  for (let r = 0; r < rows; r++) {
    const base = r * cols;
    let sum = 0;
    let c = 0;
    for (; c < cols8; c += 8) {
      const i = base + c;
      const d0 = mat[i] - v[c];
      const d1 = mat[i + 1] - v[c + 1];
      const d2 = mat[i + 2] - v[c + 2];
      const d3 = mat[i + 3] - v[c + 3];
      const d4 = mat[i + 4] - v[c + 4];
      const d5 = mat[i + 5] - v[c + 5];
      const d6 = mat[i + 6] - v[c + 6];
      const d7 = mat[i + 7] - v[c + 7];
      sum +=
        (d0 < 0 ? -d0 : d0) +
        (d1 < 0 ? -d1 : d1) +
        (d2 < 0 ? -d2 : d2) +
        (d3 < 0 ? -d3 : d3) +
        (d4 < 0 ? -d4 : d4) +
        (d5 < 0 ? -d5 : d5) +
        (d6 < 0 ? -d6 : d6) +
        (d7 < 0 ? -d7 : d7);
    }
    for (; c < cols; c++) {
      const d = mat[base + c] - v[c];
      sum += d < 0 ? -d : d;
    }
    out[r] = sum;
  }
  return out;
}

/**
 * Fused argmin(np.abs(mat - v).sum(axis=1)) with 8x loop unrolling and running-minimum
 * early row exit (`if (sum >= bestVal) break;`). Works on Uint8Array and Int32Array.
 * Returns [bestIdx, bestVal] with 100% exact tie-breaking (first minimum wins).
 */
export function argminAbsDiffAxis1(mat, rows, cols, v) {
  if (rows <= 0) throw new RangeError('attempt to get argmin of an empty sequence');
  const cols8 = cols & ~7;
  let bestIdx = 0;
  let bestVal = 0x7fffffff;

  for (let r = 0; r < rows; r++) {
    const base = r * cols;
    let sum = 0;
    let c = 0;
    for (; c < cols8; c += 8) {
      const i = base + c;
      const d0 = mat[i] - v[c];
      const d1 = mat[i + 1] - v[c + 1];
      const d2 = mat[i + 2] - v[c + 2];
      const d3 = mat[i + 3] - v[c + 3];
      const d4 = mat[i + 4] - v[c + 4];
      const d5 = mat[i + 5] - v[c + 5];
      const d6 = mat[i + 6] - v[c + 6];
      const d7 = mat[i + 7] - v[c + 7];
      sum +=
        (d0 < 0 ? -d0 : d0) +
        (d1 < 0 ? -d1 : d1) +
        (d2 < 0 ? -d2 : d2) +
        (d3 < 0 ? -d3 : d3) +
        (d4 < 0 ? -d4 : d4) +
        (d5 < 0 ? -d5 : d5) +
        (d6 < 0 ? -d6 : d6) +
        (d7 < 0 ? -d7 : d7);
      if (sum >= bestVal) break;
    }
    if (sum >= bestVal) continue;
    for (; c < cols; c++) {
      const d = mat[base + c] - v[c];
      sum += d < 0 ? -d : d;
    }
    if (sum < bestVal) {
      bestVal = sum;
      bestIdx = r;
    }
  }
  return [bestIdx, bestVal];
}

/**
 * Equivalent to np.argmin(arr) (returns first index of minimum).
 */
export function argmin(arr) {
  if (arr.length === 0) throw new RangeError('attempt to get argmin of an empty sequence');
  let bestIdx = 0;
  let bestVal = arr[0];
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] < bestVal) {
      bestVal = arr[i];
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Build a contiguous Int32Array matrix from an array of equal-length numeric arrays.
 */
export function buildInt32Matrix(rowsList, cols) {
  const rows = rowsList.length;
  const mat = new Int32Array(rows * cols);
  for (let r = 0; r < rows; r++) {
    const src = rowsList[r];
    const base = r * cols;
    for (let c = 0; c < cols; c++) {
      mat[base + c] = src[c] | 0;
    }
  }
  return mat;
}

/**
 * L1 distance between two arrays/TypedArrays (compares Math.min(a.length, b.length) elements).
 */
export function l1Dist(a, b) {
  const n = Math.min(a.length, b.length);
  const n8 = n & ~7;
  let sum = 0;
  let i = 0;
  for (; i < n8; i += 8) {
    const d0 = a[i] - b[i];
    const d1 = a[i + 1] - b[i + 1];
    const d2 = a[i + 2] - b[i + 2];
    const d3 = a[i + 3] - b[i + 3];
    const d4 = a[i + 4] - b[i + 4];
    const d5 = a[i + 5] - b[i + 5];
    const d6 = a[i + 6] - b[i + 6];
    const d7 = a[i + 7] - b[i + 7];
    sum +=
      (d0 < 0 ? -d0 : d0) +
      (d1 < 0 ? -d1 : d1) +
      (d2 < 0 ? -d2 : d2) +
      (d3 < 0 ? -d3 : d3) +
      (d4 < 0 ? -d4 : d4) +
      (d5 < 0 ? -d5 : d5) +
      (d6 < 0 ? -d6 : d6) +
      (d7 < 0 ? -d7 : d7);
  }
  for (; i < n; i++) {
    const d = a[i] - b[i];
    sum += d < 0 ? -d : d;
  }
  return sum;
}

/**
 * Dot product of two equal-length arrays/Float32Arrays.
 */
export function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += a[i] * b[i];
  }
  return s;
}
