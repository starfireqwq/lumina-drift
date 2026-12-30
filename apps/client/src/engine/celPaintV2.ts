// The queue doubles as scratch space for the subsequent component flood.
export function extendRidges(wall: Uint8Array, ink: Uint8Array, patch: Int32Array | undefined,
  w: number, h: number, low: number, queue: Int32Array) {
  let tail = 0;
  for (let p = 0; p < wall.length; p++) if (wall[p]) queue[tail++] = p;
  // Require a valley on BOTH sides within a total span of four samples.
  // A flat patch (including its straight boundary) cannot propagate the flood.
  const ridge = (x: number, y: number, dx: number, dy: number, value: number) => {
    let span = 0;
    for (let sign = -1; sign <= 1; sign += 2) {
      let u = x, v = y;
      do {
        if (++span > 4) return false;
        u += dx * sign; v += dy * sign;
        if (u < 0 || u >= w || v < 0 || v >= h) return false;
      } while (ink[v * w + u] >= value);
    }
    return true;
  };
  for (let head = 0; head < tail; head++) {
    const p = queue[head], x = p % w, y = (p - x) / w;
    for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) {
      for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
        const q = v * w + u, a = ink[q];
        if (wall[q] || a < low || patch?.[q]) continue;
        if (ridge(u, v, 1, 0, a) || ridge(u, v, 0, 1, a) ||
            ridge(u, v, 1, 1, a) || ridge(u, v, 1, -1, a)) {
          wall[q] = 1;
          queue[tail++] = q;
        }
      }
    }
  }
}

export function bridgeLineGaps(wall: Uint8Array, w: number, h: number, gap: number) {
  const bridge = new Uint8Array(wall.length);
  if (gap <= 0) return bridge;
  const limit = Math.max(4, Math.round(gap * 2.2));
  const at = (x: number, y: number) => x >= 0 && x < w && y >= 0 && y < h && wall[y * w + x];
  const directions = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
  // Reject two ends of a short hook. Long paths around an outline are fine.
  const connected = (start: number, end: number, steps: number) => {
    const seen = new Set([start]), todo = [start];
    let head = 0;
    for (let depth = 0; depth < steps && head < todo.length; depth++) {
      const stop = todo.length;
      while (head < stop) {
        const p = todo[head++], x = p % w, y = (p - x) / w;
        for (const [dx, dy] of directions) {
          const q = p + dx + dy * w;
          if (!at(x + dx, y + dy) || seen.has(q)) continue;
          if (q === end) return true;
          seen.add(q); todo.push(q);
        }
      }
    }
    return false;
  };
  // Bresenham, including offset tips. Commit only after checking the whole path.
  const draw = (x: number, y: number, u: number, v: number) => {
    const ax = Math.abs(u - x), ay = Math.abs(v - y), sx = Math.sign(u - x), sy = Math.sign(v - y);
    if (connected(y * w + x, v * w + u, Math.max(ax, ay) * 2)) return;
    let err = ax - ay;
    const path: number[] = [];
    while (true) {
      const twice = 2 * err;
      if (twice > -ay) { err -= ay; x += sx; }
      if (twice < ax) { err += ax; y += sy; }
      if (x === u && y === v) break;
      if (at(x, y)) return;
      path.push(y * w + x);
    }
    for (const q of path) bridge[q] = 1;
  };
  const tips: {x:number;y:number;dx:number;dy:number}[]=[];
  // A cap is narrow across the stroke, supported behind and clear ahead.
  // Project only along its tangent, never across a parallel channel.
  for (let p = 0; p < wall.length; p++) {
    if (!wall[p]) continue;
    const x = p % w, y = (p - x) / w;
    if (wall[p - 1] && wall[p + 1] && wall[p - w] && wall[p + w]) continue;
    for (const [dx, dy] of directions) {
      if (at(x + dx, y + dy) || !at(x - dx, y - dy)) continue;
      if (at(x + dx - dy, y + dy + dx) || at(x + dx + dy, y + dy - dx)) continue;
      if (dx && dy && (at(x + dx, y) || at(x, y + dy) || at(x - dx, y) || at(x, y - dy))) continue;
      let left = 0, right = 0;
      while (left < 5 && at(x + (left + 1) * dy, y - (left + 1) * dx)) left++;
      while (right < 5 && at(x - (right + 1) * dy, y + (right + 1) * dx)) right++;
      if (left + right > 6 || right - left < 0 || right - left > 1) continue;
      if (!at(x - 2 * dx, y - 2 * dy) && !at(x - 2 * dx + dy, y - 2 * dy - dx) &&
          !at(x - 2 * dx - dy, y - 2 * dy + dx)) continue;
      let hit = false;
      for (let d = 2; (d - 1) * Math.hypot(dx, dy) <= limit; d++) {
        const u = x + d * dx, v = y + d * dy;
        if (u < 0 || u >= w || v < 0 || v >= h) break;
        if (!at(u, v)) continue;
        if (at(u + dx, v + dy) || (at(u - dy, v + dx) && at(u + dy, v - dx))) {
          draw(x, y, u, v);
          hit = true;
        }
        break;
      }
      if (hit) continue;
      if(tips.length<2048)tips.push({x,y,dx,dy});
      // A slight offset is allowed only for a facing tip, never a side wall.
      const norm = Math.hypot(dx, dy);
      search: for (let d = 2; (d - 1) * norm <= limit; d++) {
        for (let shift = 1; shift <= d * 0.4; shift++) {
          for (const side of [-shift, shift]) {
            const u = x + d * dx - side * dy, v = y + d * dy + side * dx;
            if (!at(u, v) || !at(u + dx, v + dy) || at(u - dx, v - dy)) continue;
            if (at(u - dx + dy, v - dy - dx) || at(u - dx - dy, v - dy + dx)) continue;
            if (Math.hypot(u - x, v - y) > limit + 1) continue;
            draw(x, y, u, v);
            break search;
          }
        }
      }
    }
  }
  // A broken corner has no opposing tip on either ray. Intersect both
  // forward tangents and reject intersections behind a tip or across ink.
  const done=new Set<number>();
  for(let i=0;i<tips.length;i++){
    if(done.has(i))continue;
    const a=tips[i];
    if(bridge[(a.y+a.dy)*w+a.x+a.dx])continue;
    let best=limit+1.001,pair=-1,u=0,v=0;
    for(let j=i+1;j<tips.length;j++){
      const b=tips[j],x=b.x-a.x,y=b.y-a.y;
      if(y>limit+1)break;
      const det=a.dx*b.dy-a.dy*b.dx;
      if(!det||done.has(j)||Math.abs(x)>limit+1||bridge[(b.y+b.dy)*w+b.x+b.dx])continue;
      const s=(x*b.dy-y*b.dx)/det,t=(x*a.dy-y*a.dx)/det;
      const cost=s*Math.hypot(a.dx,a.dy)+t*Math.hypot(b.dx,b.dy);
      if(s<1||t<1||cost>=best||!Number.isInteger(s)||!Number.isInteger(t))continue;
      const X=a.x+s*a.dx,Y=a.y+s*a.dy;
      if(X<0||Y<0||X>=w||Y>=h||at(X,Y)||connected(a.y*w+a.x,b.y*w+b.x,limit*2))continue;
      let clear=true;
      for(let d=1;d<s;d++)if(at(a.x+d*a.dx,a.y+d*a.dy))clear=false;
      for(let d=1;d<t;d++)if(at(b.x+d*b.dx,b.y+d*b.dy))clear=false;
      if(clear){best=cost;pair=j;u=X;v=Y;}
    }
    if(pair>=0){
      done.add(pair);
      for(const p of [a,tips[pair]])for(let x=p.x,y=p.y;x!==u||y!==v;){
        x+=p.dx;y+=p.dy;bridge[y*w+x]=1;
      }
    }
  }
  return bridge;
}

// All interiors, including discarded specks (label zero), compete at equal speed.
// Mark visits separately so a zero-label front can stop the opposite colour.
export function growIntoLineCenter(wide: Int32Array, wall: Uint8Array, dist: Uint16Array,
  w: number, h: number, queue: Int32Array, interior?: Uint8Array) {
  const steps = Math.max(3, Math.min(10, Math.round(Math.max(w, h) / 256)));
  let head = 0, tail = 0;
  for (let p = 0; p < wall.length; p++) {
    if (wall[p]) continue;
    const x = p % w;
    if ((x && wall[p - 1]) || (x + 1 < w && wall[p + 1]) || wall[p - w] || wall[p + w]) queue[tail++] = p;
  }
  // Resolve equidistant ink pixels from the painted side first.
  if(interior){
    let write=0;
    for(let k=0;k<tail;k++)if(interior[wide[queue[k]]]){
      const p=queue[k];queue[k]=queue[write];queue[write++]=p;
    }
  }
  const visit = (q: number, id: number) => {
    if (!wall[q] || dist[q]) return;
    dist[q] = 1;
    wide[q] = id;
    queue[tail++] = q;
  };
  for (let step = 0; step < steps && head < tail; step++) {
    const end = tail;
    while (head < end) {
      const p = queue[head++], x = p % w, id = wide[p];
      if (x) visit(p - 1, id);
      if (x + 1 < w) visit(p + 1, id);
      if (p >= w) visit(p - w, id);
      if (p + w < wide.length) visit(p + w, id);
    }
  }
}
