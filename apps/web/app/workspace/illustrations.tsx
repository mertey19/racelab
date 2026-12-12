// Orthographic pen drawings. Model coordinates are expressed in local grid units.
const line = (
  points: string,
  stroke = "currentColor",
  width = 1.2,
  extra = "",
) =>
  '<path d="' +
  points +
  '" fill="none" stroke="' +
  stroke +
  '" stroke-width="' +
  width +
  '" stroke-linejoin="round" stroke-linecap="round" ' +
  extra +
  "/>";
const nt = (n: number, fn: (index: number) => string) =>
  Array.from({ length: n }, (_, i) => fn(i)).join("");
const g = (x: number, y: number, contents: string) =>
  '<g transform="translate(' + x + " " + y + ')">' + contents + "</g>";
const shape = (d: string, fill: string, stroke = "currentColor", sw = 1.15) =>
  '<path d="' +
  d +
  '" fill="' +
  fill +
  '" stroke="' +
  stroke +
  '" stroke-width="' +
  sw +
  '" stroke-linejoin="round"/>';
const circle = (
  x: number,
  y: number,
  r: number,
  fill: string,
  stroke = "none",
  sw = 1,
) =>
  '<circle cx="' +
  x +
  '" cy="' +
  y +
  '" r="' +
  r +
  '" fill="' +
  fill +
  '" stroke="' +
  stroke +
  '" stroke-width="' +
  sw +
  '"/>';
const ellipse = (
  x: number,
  y: number,
  a: number,
  b: number,
  fill: string,
  str = "currentColor",
  sw = 1.15,
) =>
  '<ellipse cx="' +
  x +
  '" cy="' +
  y +
  '" rx="' +
  a +
  '" ry="' +
  b +
  '" fill="' +
  fill +
  '" stroke="' +
  str +
  '" stroke-width="' +
  sw +
  '"/>';
const ink = "var(--ink)",
  topcoat = "var(--top)",
  edge = "var(--edge)",
  side = "var(--side)",
  dim = "var(--dim)",
  bright = "var(--hot)",
  voidfill = "var(--void)",
  dot = "var(--led)";
const iso = (x: number, z: number, h: number) =>
  [+(x - z).toFixed(2), +(0.49 * (x + z) - h).toFixed(2)].join(",");
const slab = (
  x: number,
  z: number,
  h: number,
  w: number,
  d: number,
  t: number,
  top = topcoat,
  front = edge,
  right = side,
  stroke = ink,
  sw = 1.15,
) => {
  const xy = (a: number, b: number, c: number) => iso(x + a, z + b, h + c);
  const a = xy(0, 0, t),
    b = xy(w, 0, t),
    c = xy(w, d, t),
    e = xy(0, d, t),
    l = xy(0, d, 0),
    r = xy(w, 0, 0),
    m = xy(w, d, 0);
  return (
    shape("M" + e + "L" + l + " " + m + " " + c + "Z", front, stroke, sw) +
    shape("M" + b + "L" + r + " " + m + " " + c + "Z", right, stroke, sw) +
    shape("M" + a + "L" + b + " " + c + " " + e + "Z", top, stroke, sw)
  );
};
const pla = (
  w: number,
  d: number,
  h: number,
  t: number,
  top?: string,
  front?: string,
  right?: string,
) => slab(-w / 2, -d / 2, h, w, d, t, top, front, right);
const pad = (
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  stroke = "none",
  r = 0.4,
  sw = 1,
) =>
  '<rect x="' +
  x +
  '" y="' +
  y +
  '" width="' +
  w +
  '" height="' +
  h +
  '" rx="' +
  r +
  '" fill="' +
  fill +
  '" stroke="' +
  stroke +
  '" stroke-width="' +
  sw +
  '"/>';
const plane = (
  face: "top" | "front" | "right",
  x: number,
  z: number,
  h: number,
  v: string,
) =>
  '<g transform="translate(' +
  iso(x, z, h) +
  ") matrix(" +
  { top: "1 .49 -1 .49", front: "1 .49 0 1", right: "1 -.49 0 1" }[face] +
  ' 0 0)">' +
  v +
  "</g>";
const gridmark = (n: number, w = 12, col = dim) =>
  nt(n, (i) => line("M0 " + i * 2.4 + "h" + w, col, 0.85));
const holes = (w: number, h: number, c = dim) =>
  nt(w, (x) => nt(h, (y) => circle(x * 2.7, y * 2.3, 0.56, c)));
const racks = (focus = false, down = false) => {
  const skin = focus ? bright : topcoat;
  return g(
    0,
    15,
    nt(3, (i) => {
      const h = i * 14;
      return (
        pla(48, 33, h, 11, i === 2 ? skin : side, edge, side) +
        plane(
          "right",
          24,
          16.5,
          h + 10,
          gridmark(4, 22) + pad(24, 1, 5, 6, dim),
        ) +
        plane(
          "front",
          -24,
          16.5,
          h + 11,
          pad(1.5, 1.7, 44.5, 7.5, voidfill, dim, 0.9, 0.7) +
            nt(7, (j) => pad(4 + j * 3, 3, 1.28, 4.7, dim)) +
            pad(28, 3, 6.4, 4.4, side, dim, 0.5, 0.65) +
            pad(36, 3.2, 2.2, 4, down ? bright : dot) +
            circle(42.3, 5.2, 1.45, down ? bright : ink),
        )
      );
    }) +
      plane(
        "top",
        -24,
        -16.5,
        39,
        nt(7, (j) =>
          line("M" + (j * 2.65 + 5) + " 6v16", focus ? voidfill : dim, 1.35),
        ) +
          pad(32, 23, 10, 4, focus ? voidfill : ink) +
          pad(34, 24, 4, 1, focus ? bright : side),
      ),
  );
};
function computer() {
  return g(
    0,
    18,
    slab(-24, -24, 0, 43, 35, 8) +
      plane(
        "front",
        -24,
        11,
        8,
        pad(5, 2, 12, 1, ink) +
          pad(26, 3, 10, 2, voidfill) +
          circle(39, 3.7, 1, dot),
      ) +
      slab(-21, -21, 8, 37, 30, 34, topcoat, edge, side) +
      plane(
        "front",
        -21,
        9,
        42,
        pad(2.7, 3, 31.6, 23, voidfill, ink, 3.5, 1) +
          line("M8 10l3 3-3 3M14 16h6", bright, 1.9) +
          pad(26, 29, 5, 1.3, ink) +
          circle(5, 29, 1.1, dot),
      ) +
      plane(
        "right",
        16,
        9,
        42,
        nt(8, (i) => line("M" + (5 + 2.3 * i) + " 5v8", dim, 1.1)),
      ) +
      plane(
        "top",
        -21,
        -21,
        42,
        nt(6, (i) => line("M7 " + (3 + 1.8 * i) + "h23", dim, 1.2)),
      ) +
      slab(-20, 17, -1, 43, 13, 2.4, topcoat, edge, side) +
      plane(
        "top",
        -20,
        17,
        1.4,
        nt(3, (j) =>
          nt(11, (k) => pad(2 + k * 3.6, 1.4 + j * 2.6, 2.7, 1.8, side)),
        ) + pad(10, 10, 19, 1.9, side),
      ),
  );
}
function router() {
  return g(
    0,
    9,
    pla(48, 32, 0, 13) +
      plane(
        "front",
        -24,
        16,
        13,
        nt(
          4,
          (i) =>
            pad(3 + i * 7.5, 3, 6, 6, voidfill, dim, 0.5, 0.8) +
            pad(4 + i * 7.5, 3, 3.4, 1.3, ink),
        ) +
          circle(38, 6, 1.3, dot) +
          circle(42, 6, 1.3, dim),
      ) +
      plane(
        "right",
        24,
        16,
        13,
        nt(9, (i) => line("M" + (4 + i * 2.7) + " 3v6", dim, 1.1)),
      ) +
      plane(
        "top",
        -24,
        -16,
        13,
        pad(13, 9, 22, 14, edge, ink, 1.4, 0.92) +
          line("M18 16h11m-3-3 3 3-3 3", ink, 1.5),
      ) +
      [-20, 20]
        .map((x) =>
          g(
            x + 12,
            0.49 * (x - 12) - 13,
            ellipse(0, 0, 3.8, 2.3, side) +
              line("M0 -1v-27", ink, 3.9) +
              line("M0 -1v-27", edge, 1.9) +
              line("M0 -23v-4", bright, 2),
          ),
        )
        .join(""),
  );
}
function balancer() {
  const mark =
    line("M6 16H20V6H35M20 16H35M20 16V26H35", ink, 1.85) +
    [
      [6, 16],
      [35, 6],
      [35, 16],
      [35, 26],
    ]
      .map(([x, y]) => pad(x - 2.5, y - 2.5, 5, 5, ink, ink, 1))
      .join("");
  return g(
    0,
    14,
    pla(46, 36, 0, 9, side) +
      plane(
        "front",
        -23,
        18,
        9,
        nt(9, (x) => pad(3 + 4.5 * x, 2.4, 2.4, 4.3, dim)),
      ) +
      pla(46, 36, 12, 14) +
      plane("top", -19, -16, 26, mark) +
      plane(
        "front",
        -23,
        18,
        26,
        pad(3, 3, 24, 7, voidfill, dim, 1, 0.8) +
          nt(4, (i) => pad(5 + i * 5.45, 5, 3.5, 3, ink)) +
          circle(36, 6, 1, dot) +
          circle(40, 6, 1, dot),
      ) +
      plane("right", 23, 18, 26, g(5, 3, holes(10, 4))),
  );
}
function disks() {
  return g(
    0,
    3,
    nt(3, (i) =>
      g(
        0,
        13 - i * 16,
        shape("M-29 -9v12a29 13 0 0 0 58 0v-12Z", side, ink) +
          nt(13, (j) => {
            const a = j * 0.103 + 0.13;
            return line(
              "M" +
                (29 * Math.cos(a)).toFixed(1) +
                " " +
                (3 + 13 * Math.sin(a)).toFixed(1) +
                "v-10",
              dim,
              0.68,
            );
          }) +
          ellipse(0, -9, 29, 13, topcoat, ink) +
          ellipse(0, -9, 24, 10, edge, dim, 0.85) +
          ellipse(0, -9, 9, 4, topcoat, ink, 0.8) +
          circle(-19, 7, 0.99, dot) +
          line("M-15 8l4 1", ink, 1.35),
      ),
    ),
  );
}
function cache() {
  return g(
    0,
    13,
    nt(
      3,
      (i) =>
        pla(38, 38, i * 12, 8, topcoat, edge, side) +
        plane("right", 19, 19, i * 12 + 8, g(6, 2, gridmark(2, 24))) +
        plane(
          "front",
          -19,
          19,
          i * 12 + 8,
          nt(6, (j) => pad(4 + 3.3 * j, 2.4, 1.75, 3.3, ink)),
        ),
    ) +
      plane(
        "top",
        -19,
        -19,
        32,
        pad(7, 7, 9, 9, ink) +
          circle(25, 11.5, 4.5, ink) +
          line("M11 21v9M6.5 25.5h9", ink, 2.2) +
          pad(21, 21, 9, 9, side, dim),
      ),
  );
}
function mq() {
  return g(
    0,
    14,
    pla(49, 28, 0, 5) +
      nt(5, (i) => {
        const x = -22 + i * 9;
        return (
          slab(x, -11, 5, 6.3, 22, 29, topcoat, edge, side) +
          plane(
            "front",
            x,
            11,
            34,
            pad(1, 3, 4.3, 7, i === 0 ? bright : ink) +
              pad(1, 12, 4.3, 1.1, dim) +
              circle(3.15, 24, 1.15, dot),
          ) +
          plane("right", x + 6.3, 11, 34, g(4, 4, gridmark(8, 14)))
        );
      }),
  );
}
function workers() {
  const cube = (x: number, z: number, h: number) =>
    slab(x, z, h, 19, 19, 19) +
    plane("top", x, z, h + 19, pad(5, 5, 9, 9, side, dim)) +
    plane(
      "front",
      x,
      z,
      h + 19,
      nt(3, (i) => pad(3 + i * 3, 5, 1.9, 7, ink)),
    ) +
    plane("right", x + 19, z + 19, h + 19, g(3, 9, holes(5, 3)));
  return g(
    0,
    14,
    cube(-21, -21, 0) +
      cube(-21, 2, 0) +
      cube(2, -21, 0) +
      cube(2, 2, 0) +
      cube(-9.5, -9.5, 21),
  );
}

// Precompute only local vector artwork. No label or API data enters the SVG markup.
const icons = {
  Clients: computer(),
  Gateway: router(),
  Balancer: balancer(),
  Redis: cache(),
  PostgreSQL: disks(),
  RabbitMQ: mq(),
  Workers: workers(),
  Server: racks(),
  Selected: racks(true),
  Down: racks(false, true),
  SelectedDown: racks(true, true),
};
export type Equipment = keyof typeof icons;
export function Illustration({ kind }: { kind: Equipment }) {
  return (
    <g aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons[kind] }} />
  );
}
