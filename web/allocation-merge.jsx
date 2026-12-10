import React, { useEffect, useRef, useState } from 'react';

const tau = Math.PI * 2;
const halfPi = Math.PI / 2;
const colors = [
  { side: -1, front: '#5c3522', back: '#99572c', rim: '#ffd3a0', surface: ['#7b401e', '#de934e', '#f6ab6b', '#aa5d31', '#62452e'] },
  { side: 1, front: '#413052', back: '#7853a6', rim: '#ead8ff', surface: ['#463054', '#9671cc', '#c49aea', '#9974c5', '#553f65'] },
];

// A projected hemisphere is convex. Its silhouette clips the metallic fill and the cut face.
function silhouette(points) {
  const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  function boundary(vertices) {
    const hull = [];
    for (const p of vertices) {
      while (hull.length >= 2 && turn(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) hull.pop();
      hull.push(p);
    }
    hull.pop();
    return hull;
  }
  const outline = [...boundary(points), ...boundary(points.reverse())];
  const path = new Path2D();
  outline.forEach(([x,y], i) => i ? path.lineTo(x,y) : path.moveTo(x,y));
  path.closePath();
  return path;
}

function draw(context, width, height, seconds) {
  context.clearRect(0, 0, width, height);
  const radius = Math.min(width * 0.244, height * 0.425);
  const phase = (seconds % 6.6) / 6.6;
  const t = Math.min(1, Math.max(0, (0.72 + 0.58 * Math.cos(phase * tau) - 0.20) / 0.68));
  const distance = t * t * (3 - 2 * t);
  const offset = distance * radius * 0.73;
  const yaw = Math.sin(seconds * 0.41) * 0.16 + 0.23;
  const pitch = -0.25 + Math.sin(seconds * 0.45) * 0.09;
  const lean = -0.26;
  const cx = width * 0.5,
    cy = height * 0.5;

  for (const { side, front, back, rim, surface } of yaw >= 0 ? [colors[1], colors[0]] : colors) {
    const turn = yaw + side * distance * 0.48;
    const wireFront = new Path2D(),
      wireRear = new Path2D(),
      edge = new Path2D();
    function point(latitude, longitude) {
      const cosLat = Math.cos(latitude);
      const x = side * cosLat * Math.cos(longitude),
        y = Math.sin(latitude),
        z = cosLat * Math.sin(longitude);
      const dx = x * Math.cos(turn) + z * Math.sin(turn);
      const dz = -x * Math.sin(turn) + z * Math.cos(turn);
      const dy = y * Math.cos(pitch) - dz * Math.sin(pitch);
      return [
        cx + radius * (dx * Math.cos(lean) - dy * Math.sin(lean)) + side * offset,
        cy + radius * (dx * Math.sin(lean) + dy * Math.cos(lean)) - side * offset * 0.16,
        y * Math.sin(pitch) + dz * Math.cos(pitch),
      ];
    }
    function trace(lat0, lon0, lat1, lon1, outline = false) {
      let prev = point(lat0, lon0);
      for (let j = 1; j <= 32; j++) {
        const t = j / 32;
        const next = point(lat0 + t * (lat1 - lat0), lon0 + t * (lon1 - lon0));
        const path = outline && next[2] > 0 ? edge : next[2] > 0 ? wireFront : wireRear;
        path.moveTo(prev[0], prev[1]);
        path.lineTo(next[0], next[1]);
        prev = next;
      }
    }
    for (let row = 1; row < 22; row++) {
      const lat = -halfPi + (row * Math.PI) / 22;
      trace(lat, -halfPi, lat, halfPi);
    }
    for (let column = 0; column <= 18; column++) {
      const longitude = -halfPi + (column * Math.PI) / 18;
      trace(-halfPi, longitude, halfPi, longitude, column === 0 || column === 18);
    }
    const skin = [];
    for (let row = 0; row <= 24; row++) {
      const lat = -halfPi + row * Math.PI / 24;
      for (let col=0; col<=24; col++) skin.push(point(lat, -halfPi + col * Math.PI / 24));
    }
    const outline = silhouette(skin);
    const ox = cx + side * offset, oy = cy - side * offset * 0.16;
    const metal = context.createLinearGradient(ox - .65 * radius, oy - radius, ox + .48 * radius, oy + radius);
    [0, .23, .37, .72, 1].forEach((t, i) => metal.addColorStop(t, surface[i]));
    context.fillStyle = metal;
    context.globalAlpha = .98;
    context.fill(outline);
    context.strokeStyle = back;
    context.globalAlpha = 0.22;
    context.lineWidth = 0.63;
    context.stroke(wireRear);
    context.strokeStyle = front;
    context.globalAlpha = 0.84;
    context.lineWidth = Math.max(0.68, radius * 0.009);
    context.stroke(wireFront);
    context.strokeStyle = rim;
    context.globalAlpha = 1;
    context.lineWidth = 1.2;
    context.stroke(edge);

    if (side * Math.sin(turn) > .03) {
      function rimPoint(angle, radiusFraction) {
        const lat = Math.asin(Math.sin(angle));
        const p = point(lat, Math.cos(angle) > 0 ? halfPi : -halfPi);
        return [ox + (p[0] - ox) * radiusFraction, oy + (p[1] - oy) * radiusFraction];
      }
      function ring(fraction) {
        const path = new Path2D();
        for (let i = 0; i <= 96; i++) {
          const [x,y] = rimPoint(i * tau / 96, fraction);
          if (i) path.lineTo(x,y); else path.moveTo(x,y);
        }
        path.closePath();
        return path;
      }
      const face = ring(1);
      context.fillStyle = side < 0 ? '#7d4a28' : '#795d99';
      context.fill(face);
      context.lineWidth = 1.4;
      context.strokeStyle = rim;
      context.stroke(face);
      context.lineWidth = .7;
      context.globalAlpha = .55;
      for (const fraction of [.9, .84, .7, .65, .50, .45, .3]) context.stroke(ring(fraction));
      context.globalAlpha = 1;
    }
  }
}

export function AllocationMerge() {
  const canvas = useRef(null);
  const elapsed = useRef(0.56);
  const [paused, setPaused] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const update = (event) => setPaused(event.matches);
    motion.addEventListener('change', update);
    return () => motion.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    const element = canvas.current;
    const context = element.getContext('2d');
    if (!context) return;
    let width,
      height,
      frame = 0,
      last = 0,
      onscreen = true;
    function paint() {
      if (width && height) draw(context, width, height, elapsed.current);
    }
    function tick(now) {
      if (!last || now - last >= 1000 / 30) {
        if (last) elapsed.current += Math.min(0.1, (now - last) / 1000);
        last = now;
        paint();
      }
      frame = requestAnimationFrame(tick);
    }
    function schedule() {
      cancelAnimationFrame(frame);
      last = 0;
      paint();
      if (!paused && onscreen && !document.hidden) frame = requestAnimationFrame(tick);
    }
    const resize = new ResizeObserver(() => {
      width = element.clientWidth;
      height = element.clientHeight;
      const dpi = Math.min(2, devicePixelRatio || 1);
      element.width = Math.round(width * dpi);
      element.height = Math.round(height * dpi);
      context.setTransform(dpi, 0, 0, dpi, 0, 0);
      paint();
    });
    resize.observe(element);
    const observer = new IntersectionObserver(([entry]) => {
      onscreen = entry.isIntersecting;
      schedule();
    });
    observer.observe(element);
    document.addEventListener('visibilitychange', schedule);
    schedule();
    return () => {
      resize.disconnect();
      observer.disconnect();
      document.removeEventListener('visibilitychange', schedule);
      cancelAnimationFrame(frame);
    };
  }, [paused]);
  return (
    <div className="ws-merge">
      <canvas
        ref={canvas}
        role="img"
        aria-label="Two wireframe hemispheres merge into one sphere, representing the equal Bitcoin and Solana allocations."
      />
      <button
        type="button"
        className="ws-merge-motion"
        aria-label={paused ? 'Play allocation animation' : 'Pause allocation animation'}
        title={paused ? 'Play animation' : 'Pause animation'}
        onClick={() => setPaused(!paused)}
      >
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor">
          <path d={paused ? 'M5 3l8 5-8 5z' : 'M4 3h3v10H4zM9 3h3v10H9z'} />
        </svg>
      </button>
    </div>
  );
}
