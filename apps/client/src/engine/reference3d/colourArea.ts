/** Picks the part of a texture that has one colour, the way a magic wand does. Edges between two colours come out soft. */

/** `rgba`: the texture, `size` a side; `x`, `y`: the place tapped; `tolerance` 0..1. Returns 0..255 per texel */
export function colourArea(rgba: ArrayLike<number>, size: number, x: number, y: number, tolerance: number, joined: boolean): Uint8Array {
  const from = (y * size + x) * 4, r = rgba[from], g = rgba[from + 1], b = rgba[from + 2];
  // Squared distances: full up to the tolerance, gone right past it, so a neighbouring colour is in or out, not half
  const reach = 3 + tolerance * 438, near = reach ** 2, far = (reach * 1.15 + 4) ** 2, area = new Uint8Array(size * size);
  const cover = (i: number) => {
    const dr = rgba[i * 4] - r, dg = rgba[i * 4 + 1] - g, db = rgba[i * 4 + 2] - b, d = dr * dr + dg * dg + db * db;
    if (d <= near) return 255;
    return d >= far ? 0 : Math.max(1, Math.round((255 * (far - d)) / (far - near)));
  };
  if (!joined) {
    for (let i = 0; i < area.length; i++) area[i] = cover(i);
    return area;
  }
  // Row by row from the tapped texel outwards
  const rows: number[] = [x, y];
  while (rows.length) {
    const cy = rows.pop()!, cx = rows.pop()!, row = cy * size;
    if (area[row + cx]) continue;
    let left = cx, right = cx;
    while (left > 0 && !area[row + left - 1] && cover(row + left - 1)) left--;
    while (right < size - 1 && !area[row + right + 1] && cover(row + right + 1)) right++;
    for (let i = left; i <= right; i++) area[row + i] = cover(row + i);
    for (const ny of [cy - 1, cy + 1]) {
      if (ny < 0 || ny >= size) continue;
      let open = false;
      for (let i = left; i <= right; i++) {
        const free = !area[ny * size + i] && cover(ny * size + i) > 0;
        if (free && !open) rows.push(i, ny);
        open = free;
      }
    }
  }
  return area;
}
