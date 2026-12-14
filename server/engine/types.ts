// Shared shapes for the BOQ pipeline. All geometry is in real-world millimetres.

export type Pt = { x: number; y: number };

/** One drawing sheet after ingestion: vector entities plus text, in mm. */
export type SheetData = {
  units: 'mm' | 'cm' | 'm' | 'in' | 'ft';
  unitsAssumed: boolean;
  extents: { min: Pt; max: Pt };
  layers: { name: string; count: number }[];
  lines: { h: string; layer: string; a: Pt; b: Pt }[];
  polylines: { h: string; layer: string; pts: Pt[]; closed: boolean }[];
  arcs: { h: string; layer: string; c: Pt; r: number; start: number; end: number }[];
  inserts: { h: string; layer: string; block: string; pos: Pt; rotation: number; sx: number; sy: number; w: number; d: number }[];
  texts: { h: string; layer: string; text: string; pos: Pt; height: number }[];
  /** Block definitions in local mm coordinates, used to draw inserts. */
  blocks: Record<string, BlockGeom>;
};

export type BlockGeom = {
  lines: { a: Pt; b: Pt }[];
  polylines: { pts: Pt[]; closed: boolean }[];
  arcs: { c: Pt; r: number; start: number; end: number }[];
};

export const ELEMENT_TYPES = ['wall', 'column', 'beam', 'slab', 'footing', 'door', 'window', 'room'] as const;
export type ElementType = (typeof ELEMENT_TYPES)[number];
export type LayerTarget = ElementType | 'ignore';

/** A recognised building element with its geometry, properties, confidence and source. */
export type Element = {
  id: string;
  sheetId: number;
  type: ElementType;
  /** wall/beam: centreline a→b plus thickness. column/footing: rect. slab/room: polygon. door/window: insert point. */
  geom: {
    a?: Pt; b?: Pt;          // centreline
    poly?: Pt[];             // outline (rect for column/footing/beam/wall, polygon for slab/room)
    pos?: Pt;                // openings
    angle?: number;          // openings, radians
  };
  props: {
    thickness?: number;      // wall / beam width (mm)
    length?: number;         // wall / beam length along centreline (mm)
    w?: number; d?: number;  // column / footing plan size (mm)
    width?: number; height?: number; // openings (mm)
    mark?: string;           // D1, W2 …
    name?: string;           // room name
    finish?: string;         // room floor finish
    heightOverride?: number; // wall height set by the engineer (mm)
    hostWall?: string;       // opening → wall element id
    inGap?: boolean;         // opening sits in a gap between wall lines, not inside a wall
  };
  confidence: number;
  notes: string[];
  source: { handles: string[]; layer: string };
  verified: boolean;
};

/** One row of the measurement sheet. Quantity = N × L × B × D (blank factors are skipped), negated for deductions. */
export type MeasurementRow = {
  item: string;            // quantity item key, e.g. RCC-COL
  elementId: string | null;
  sheetId: number | null;
  ref: string;             // drawing reference shown in exports: "GF plan · C3"
  description: string;
  n: number;
  l: number | null;        // metres
  b: number | null;
  d: number | null;
  deduction: boolean;
  qty: number;
};

export type QuantityItem = {
  key: string;
  trade: Trade;
  description: string;     // used for rate matching and printed on the BOQ
  unit: 'cum' | 'sqm' | 'rm' | 'kg' | 'each';
  estimated?: boolean;     // e.g. steel by ratio
  element?: 'footing' | 'column' | 'beam' | 'slab'; // structural member, sharpens rate matching
};

export const TRADES = ['Earthwork', 'Concrete', 'Formwork', 'Reinforcement', 'Masonry', 'Plaster', 'Painting', 'Flooring', 'Doors and windows'] as const;
export type Trade = (typeof TRADES)[number];

export type Assumption = {
  key: string;             // e.g. slab.thickness, sheet:3:floorHeight, opening:D1:height
  label: string;
  value: number;
  unit: string;
  reason: string;
  sheetId: number | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
};
