// Writes samples/sample-house.dxf: a small 2BHK ground floor drawn the way Indian CAD drawings usually are.
// Walls are line pairs broken at junctions, columns/footings/beams are rectangles on structural layers,
// rooms are closed polylines with a name inside, doors and windows are block inserts named by mark.
// Run: pnpm sample
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type P = [number, number];
let handle = 0x100;
const h = () => (handle++).toString(16).toUpperCase();
const out: string[] = [];
const g = (code: number, value: string | number) => out.push(String(code), String(value));

function line(layer: string, a: P, b: P) {
  g(0, 'LINE'); g(5, h()); g(8, layer); g(10, a[0]); g(20, a[1]); g(30, 0); g(11, b[0]); g(21, b[1]); g(31, 0);
}
function poly(layer: string, pts: P[], closed = true) {
  g(0, 'LWPOLYLINE'); g(5, h()); g(8, layer); g(90, pts.length); g(70, closed ? 1 : 0);
  for (const [x, y] of pts) { g(10, x); g(20, y); }
}
const rect = (layer: string, x0: number, y0: number, x1: number, y1: number) => poly(layer, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
function text(layer: string, at: P, s: string, height = 200) {
  g(0, 'TEXT'); g(5, h()); g(8, layer); g(10, at[0]); g(20, at[1]); g(30, 0); g(40, height); g(1, s);
}
function insert(layer: string, name: string, at: P, rotation = 0) {
  g(0, 'INSERT'); g(5, h()); g(8, layer); g(2, name); g(10, at[0]); g(20, at[1]); g(30, 0); g(41, 1); g(42, 1); g(50, rotation);
}

// ---- header
g(0, 'SECTION'); g(2, 'HEADER'); g(9, '$ACADVER'); g(1, 'AC1015'); g(9, '$INSUNITS'); g(70, 4); g(0, 'ENDSEC');

// ---- blocks: doors (leaf + swing) and windows (three lines across the wall), base point at the opening centre
g(0, 'SECTION'); g(2, 'BLOCKS');
function doorBlock(name: string, w: number) {
  g(0, 'BLOCK'); g(8, '0'); g(2, name); g(70, 0); g(10, 0); g(20, 0); g(30, 0); g(3, name);
  line('0', [-w / 2, 0], [-w / 2, w]);
  g(0, 'ARC'); g(5, h()); g(8, '0'); g(10, -w / 2); g(20, 0); g(30, 0); g(40, w); g(50, 0); g(51, 90);
  g(0, 'ENDBLK'); g(5, h()); g(8, '0');
}
function windowBlock(name: string, w: number, t = 230) {
  g(0, 'BLOCK'); g(8, '0'); g(2, name); g(70, 0); g(10, 0); g(20, 0); g(30, 0); g(3, name);
  for (const y of [-t / 2, 0, t / 2]) line('0', [-w / 2, y], [w / 2, y]);
  g(0, 'ENDBLK'); g(5, h()); g(8, '0');
}
doorBlock('D1', 1000); doorBlock('D2', 900); doorBlock('D3', 750);
windowBlock('W1', 1500); windowBlock('W2', 1200); windowBlock('V1', 600);
g(0, 'ENDSEC');

// ---- entities
g(0, 'SECTION'); g(2, 'ENTITIES');
const X = 10230, Y = 8230, T = 230;
// External walls: outer faces continuous, inner faces broken where internal walls meet them.
line('A-WALL', [0, 0], [X, 0]); line('A-WALL', [X, 0], [X, Y]); line('A-WALL', [X, Y], [0, Y]); line('A-WALL', [0, Y], [0, 0]);
for (const [a, b] of [[230, 5000], [5230, 8000], [8115, 10000]]) line('A-WALL', [a, T], [b, T]);       // bottom inner
for (const [a, b] of [[230, 5000], [5230, 10000]]) line('A-WALL', [a, Y - T], [b, Y - T]);              // top inner
for (const [a, b] of [[230, 4500], [4730, 8000]]) { line('A-WALL', [T, a], [T, b]); line('A-WALL', [X - T, a], [X - T, b]); } // sides
// Internal 230 walls: one spine, one cross wall each side.
for (const [a, b] of [[230, 4500], [4730, 8000]]) { line('A-WALL', [5000, a], [5000, b]); line('A-WALL', [5230, a], [5230, b]); }
for (const [a, b] of [[230, 5000], [5230, 10000]]) { line('A-WALL', [a, 4500], [b, 4500]); line('A-WALL', [a, 4730], [b, 4730]); }
// 115 toilet partition.
line('A-WALL', [8000, 230], [8000, 4500]); line('A-WALL', [8115, 230], [8115, 4500]);

// Rooms along inner faces, with names.
const rooms: [string, number, number, number, number][] = [
  ['LIVING', 230, 230, 5000, 4500], ['KITCHEN', 230, 4730, 5000, 8000], ['BEDROOM 1', 5230, 4730, 10000, 8000],
  ['BEDROOM 2', 5230, 230, 8000, 4500], ['TOILET', 8115, 230, 10000, 4500],
];
for (const [name, x0, y0, x1, y1] of rooms) { rect('A-ROOM', x0, y0, x1, y1); text('A-TEXT', [(x0 + x1) / 2 - 400, (y0 + y1) / 2], name); }

// Doors and windows (blocks named by mark).
insert('A-DOOR', 'D1', [2000, 115]);
insert('A-DOOR', 'D2', [3500, 4615]);
insert('A-DOOR', 'D2', [5115, 1500], 90);
insert('A-DOOR', 'D2', [6200, 4615]);
insert('A-DOOR', 'D3', [8057.5, 3500], 90);
insert('A-WINDOW', 'W1', [3800, 115]);
insert('A-WINDOW', 'W1', [115, 2400], 90);
insert('A-WINDOW', 'W1', [7500, Y - 115]);
insert('A-WINDOW', 'W1', [6600, 115]);
insert('A-WINDOW', 'W2', [2500, Y - 115]);
insert('A-WINDOW', 'V1', [X - 115, 2500], 90);

// Columns 230 x 300 at corners and junctions, footings 1500 x 1500 under them.
const cols: P[] = [[115, 150], [5115, 150], [X - 115, 150], [115, 4615], [5115, 4615], [X - 115, 4615], [115, Y - 150], [5115, Y - 150], [X - 115, Y - 150]];
for (const [cx, cy] of cols) {
  rect('S-COLUMN', cx - 115, cy - 150, cx + 115, cy + 150);
  rect('S-FOOTING', cx - 750, cy - 750, cx + 750, cy + 750);
}
// Beams 230 wide over the main walls, slab over the whole floor.
rect('S-BEAM', 0, 0, X, T); rect('S-BEAM', 0, Y - T, X, Y); rect('S-BEAM', 0, 4500, X, 4730);
rect('S-BEAM', 0, T, T, Y - T); rect('S-BEAM', X - T, T, X, Y - T); rect('S-BEAM', 5000, T, 5230, Y - T);
rect('S-SLAB', 0, 0, X, Y);

// Annotation the engine should ignore.
line('DIM', [0, -800], [X, -800]); text('DIM', [X / 2 - 300, -700], '10230', 180);
text('TITLE', [0, -1600], 'GROUND FLOOR PLAN  1:100', 300);
g(0, 'ENDSEC'); g(0, 'EOF');

const file = resolve(dirname(fileURLToPath(import.meta.url)), '../samples/sample-house.dxf');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, out.join('\n') + '\n');
console.log(`Wrote ${file}`);
