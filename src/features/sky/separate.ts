/** The upper half of a picture is shade, the lower half thickness. Puts the two together. */
export function separate(all: Uint8ClampedArray): Uint8Array<ArrayBuffer> {
  const half = all.length / 2;
  const data = new Uint8Array(half / 2);
  for (let i = 0, o = 0; i < half; i += 4, o += 2) {
    data[o] = all[i] as number;
    data[o + 1] = all[half + i] as number;
  }
  return data;
}
