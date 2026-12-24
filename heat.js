// Turns grid cells into one smooth, see-through picture laid over the map
const WEAK = -83, STRONG = -63;   // dBm at the two ends of the colour scale
const STOPS = [[0, 30, 60, 200], [.25, 0, 170, 190], [.45, 60, 200, 60], [.65, 255, 220, 0], [.82, 255, 130, 0], [1, 220, 0, 20]];

function heatColour(rssi) {
  const t = Math.max(0, Math.min(1, (rssi - WEAK) / (STRONG - WEAK)));
  const i = Math.max(1, STOPS.findIndex(s => s[0] >= t)), a = STOPS[i - 1], b = STOPS[i];
  const f = (t - a[0]) / (b[0] - a[0]);
  return [1, 2, 3].map(k => Math.round(a[k] + f * (b[k] - a[k])));
}

function heatImage(cells) {
  const PAD = 2, PX = 6;   // cells of soft edge, image pixels per cell
  const xs = cells.map(c => c.cell_x), ys = cells.map(c => c.cell_y);
  const x0 = Math.min(...xs) - PAD, x1 = Math.max(...xs) + PAD, y0 = Math.min(...ys) - PAD, y1 = Math.max(...ys) + PAD;
  const canvas = document.createElement('canvas');
  canvas.width = (x1 - x0) * PX;
  canvas.height = (y1 - y0) * PX;
  const ctx = canvas.getContext('2d'), img = ctx.createImageData(canvas.width, canvas.height);
  for (let py = 0; py < canvas.height; py++)
    for (let px = 0; px < canvas.width; px++) {
      const x = x0 + (px + .5) / PX, y = y1 - (py + .5) / PX;   // north is up
      let sum = 0, weight = 0, nearest = Infinity;
      for (const c of cells) {
        const d2 = (c.cell_x - x) ** 2 + (c.cell_y - y) ** 2;
        if (d2 < nearest) nearest = d2;
        if (d2 > 9) continue;
        const w = Math.exp(-d2 / 1.5);
        sum += w * c.live_rssi;
        weight += w;
      }
      if (!weight) continue;
      const alpha = Math.max(0, Math.min(1, (2 - Math.sqrt(nearest)) / 1.5));   // fade out away from readings
      img.data.set([...heatColour(sum / weight), Math.round(255 * alpha)], (py * canvas.width + px) * 4);
    }
  ctx.putImageData(img, 0, 0);
  const sw = CampusDB.fromCell(x0, y0), ne = CampusDB.fromCell(x1, y1);
  return { url: canvas.toDataURL(), bounds: { south: sw.lat, west: sw.lng, north: ne.lat, east: ne.lng } };
}
