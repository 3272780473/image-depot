import sharp from 'sharp';

const SIZE = 32;
const FREQUENCIES = 8;
const COS = Array.from({ length: FREQUENCIES }, (_, frequency) =>
  Array.from({ length: SIZE }, (_, position) =>
    Math.cos(((2 * position + 1) * frequency * Math.PI) / (2 * SIZE))
  )
);

export async function computePerceptualHash(filePath, maxImagePixels = 60000000) {
  const { data } = await sharp(filePath, { limitInputPixels: maxImagePixels })
    .rotate()
    .resize(SIZE, SIZE, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const coefficients = [];
  for (let v = 0; v < FREQUENCIES; v += 1) {
    for (let u = 0; u < FREQUENCIES; u += 1) {
      if (u === 0 && v === 0) continue;
      let total = 0;
      for (let y = 0; y < SIZE; y += 1) {
        const cy = COS[v][y];
        const rowOffset = y * SIZE;
        for (let x = 0; x < SIZE; x += 1) {
          total += data[rowOffset + x] * COS[u][x] * cy;
        }
      }
      coefficients.push(total);
    }
  }

  const sorted = [...coefficients].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  let bits = 0n;
  for (const coefficient of coefficients) {
    bits = (bits << 1n) | (coefficient > median ? 1n : 0n);
  }
  return bits.toString(16).padStart(16, '0');
}

export function perceptualHashDistance(left, right) {
  if (!/^[a-f0-9]{16}$/i.test(left || '') || !/^[a-f0-9]{16}$/i.test(right || '')) {
    return Number.POSITIVE_INFINITY;
  }
  let distance = 0;
  for (let index = 0; index < 16; index += 1) {
    let value = Number.parseInt(left[index], 16) ^ Number.parseInt(right[index], 16);
    while (value) {
      distance += value & 1;
      value >>>= 1;
    }
  }
  return distance;
}
