// Measurement rules config. IS 1200 interpretations and company conventions live here, not in code paths,
// so they can change without touching the engine. Bump RULES_VERSION whenever a value changes:
// every BOQ records the version it was measured with.
import type { LayerTarget, QuantityItem } from './types.ts';

export const RULES_VERSION = 'IS1200-NM-3';

export const RULES = {
  /** IS 1200 Part 3 (masonry): openings up to this area are not deducted. */
  masonryOpeningNoDeductM2: 0.1,
  /** IS 1200 Part 12 (plastering), also used for painting (Part 13). */
  plaster: {
    noDeductUptoM2: 0.5,     // ≤ 0.5 m²: no deduction, no addition for jambs
    oneFaceUptoM2: 3,        // 0.5–3 m²: deduct from one face only (the external face when there is one)
    // > 3 m²: deduct both faces; add jambs, soffit and sill (2H + W) × wall thickness once
  },
  /** Standard wall thicknesses (mm): brick 115/230/300 and block 100/150/200/250. Measured thicknesses snap to the nearest within the tolerance. */
  standardWalls: [100, 115, 150, 200, 230, 250, 300],
  wallSnapTol: 15,
  wallThicknessRange: [75, 450] as [number, number],
  beamWidthRange: [150, 600] as [number, number],
  /** Block wall thicknesses: measured as block masonry in m³. */
  blockWalls: [100, 150, 200, 250],
  /** Other walls at or under this thickness are half-brick and measured in m² (IS 1200 Part 3). */
  halfBrickMaxMm: 150,
  /** Lines shorter than this are ignored when pairing wall lines (hatching, ticks). */
  minPairOverlapMm: 200,
  /** How far a wall may be extended past its overlap to pick up a corner (mm). */
  cornerExtendMaxMm: 450,
  /** Openings drawn as a gap in the wall: gap widths that count, and how far a tag may sit from its gap (mm). */
  openingGapMm: [300, 5000] as [number, number],
  tagSearchMm: 3000,
  /** A gap within this much of the schedule width is a match (mm, or the fraction of the width if larger). */
  gapWidthTolMm: 150,
  gapWidthTolFrac: 0.2,
  /** Confidence below which an element joins the review queue. */
  reviewConfidence: 0.8,
  /** Room names that get a ceramic anti-skid floor instead of vitrified tiles. */
  wetRooms: /toilet|bath|wc|wash|utility|powder|balcony|terrace|sit[- ]?out|verandah?/i,
  /** Rooms open to the air: their wall faces take external plaster and paint. */
  openRooms: /balcony|terrace|sit[- ]?out|verandah?|deck/i,
};

/** Project-level parameters. Each starts as an explicit assumption until an engineer confirms it. */
export const PARAMS: { key: string; label: string; value: number; unit: string; reason: string }[] = [
  { key: 'slab.thickness', label: 'Slab thickness', value: 125, unit: 'mm', reason: 'No section read; typical residential slab' },
  { key: 'beam.depth', label: 'Beam overall depth', value: 450, unit: 'mm', reason: 'No beam schedule read' },
  { key: 'footing.depth', label: 'Footing depth', value: 450, unit: 'mm', reason: 'No footing schedule read' },
  { key: 'excavation.depth', label: 'Excavation depth below GL', value: 1500, unit: 'mm', reason: 'No foundation section read' },
  { key: 'plinth.height', label: 'Plinth height above GL', value: 450, unit: 'mm', reason: 'No section read' },
  { key: 'pcc.thickness', label: 'PCC bed thickness', value: 100, unit: 'mm', reason: 'Standard practice' },
  { key: 'pcc.offset', label: 'PCC projection beyond footing', value: 150, unit: 'mm', reason: 'Standard practice' },
  { key: 'excavation.workingSpace', label: 'Working space each side', value: 300, unit: 'mm', reason: 'Standard practice' },
  { key: 'steel.footing', label: 'Steel in footings', value: 80, unit: 'kg/m³', reason: 'No BBS; ratio estimate' },
  { key: 'steel.column', label: 'Steel in columns', value: 180, unit: 'kg/m³', reason: 'No BBS; ratio estimate' },
  { key: 'steel.beam', label: 'Steel in beams', value: 150, unit: 'kg/m³', reason: 'No BBS; ratio estimate' },
  { key: 'steel.slab', label: 'Steel in slabs', value: 90, unit: 'kg/m³', reason: 'No BBS; ratio estimate' },
];

export const DEFAULT_FLOOR_HEIGHT = 3000;
export const DEFAULT_OPENING_HEIGHT = { door: 2100, window: 1200 };

/** Default layer → element mapping, tried in order. Saved mappings always win. */
export const LAYER_RULES: [RegExp, LayerTarget][] = [
  [/dim|grid|axis|anno|furn|hatch|text|title|border|defpoints/i, 'ignore'],
  [/foot|ftg|fdn|found/i, 'footing'],
  [/col/i, 'column'],
  [/beam|bm\b/i, 'beam'],
  [/slab/i, 'slab'],
  [/door|\bdr\b/i, 'door'],
  [/win|wdw|vent/i, 'window'],
  [/wall|brick|mason|blk/i, 'wall'],
  [/room|space|area|zone/i, 'room'],
];

export const ITEMS: QuantityItem[] = [
  { key: 'EW-EXC', trade: 'Earthwork', unit: 'cum', description: 'Earthwork in excavation for foundations in all kinds of soil, including disposal of surplus earth' },
  { key: 'EW-BF', trade: 'Earthwork', unit: 'cum', description: 'Filling available excavated earth in trenches and sides of foundations in layers, consolidated' },
  { key: 'PCC-FDN', trade: 'Concrete', unit: 'cum', description: 'Plain cement concrete 1:4:8 below footings' },
  { key: 'RCC-FTG', element: 'footing', trade: 'Concrete', unit: 'cum', description: 'Reinforced cement concrete M25 in footings, excluding reinforcement and formwork' },
  { key: 'RCC-COL', element: 'column', trade: 'Concrete', unit: 'cum', description: 'Reinforced cement concrete M25 in columns, excluding reinforcement and formwork' },
  { key: 'RCC-BM', element: 'beam', trade: 'Concrete', unit: 'cum', description: 'Reinforced cement concrete M25 in beams, excluding reinforcement and formwork' },
  { key: 'RCC-SLB', element: 'slab', trade: 'Concrete', unit: 'cum', description: 'Reinforced cement concrete M25 in slabs, excluding reinforcement and formwork' },
  { key: 'FW-FTG', element: 'footing', trade: 'Formwork', unit: 'sqm', description: 'Centering and shuttering for foundations and footings' },
  { key: 'FW-COL', element: 'column', trade: 'Formwork', unit: 'sqm', description: 'Centering and shuttering for columns' },
  { key: 'FW-BM', element: 'beam', trade: 'Formwork', unit: 'sqm', description: 'Centering and shuttering for beams' },
  { key: 'FW-SLB', element: 'slab', trade: 'Formwork', unit: 'sqm', description: 'Centering and shuttering for suspended floor slabs' },
  { key: 'STL', trade: 'Reinforcement', unit: 'kg', estimated: true, description: 'Steel reinforcement Fe500D for RCC work, including cutting, bending and binding (estimated by ratio)' },
  { key: 'BW-230', trade: 'Masonry', unit: 'cum', description: 'Brick work with common burnt clay bricks in cement mortar 1:6 in superstructure' },
  { key: 'BLK', trade: 'Masonry', unit: 'cum', description: 'Autoclaved aerated concrete block masonry 100 to 250 mm thick in cement mortar 1:6 in superstructure' },
  { key: 'BW-115', trade: 'Masonry', unit: 'sqm', description: 'Half brick masonry 115 mm thick in cement mortar 1:4 in superstructure' },
  { key: 'PL-INT', trade: 'Plaster', unit: 'sqm', description: '12 mm cement plaster 1:6 on internal brick walls' },
  { key: 'PL-EXT', trade: 'Plaster', unit: 'sqm', description: '18 mm cement plaster in two coats 1:4 on external walls' },
  { key: 'PL-CEIL', trade: 'Plaster', unit: 'sqm', description: '6 mm cement plaster 1:3 on ceilings' },
  { key: 'PT-INT', trade: 'Painting', unit: 'sqm', description: 'Acrylic emulsion paint two coats on walls and ceilings over primer' },
  { key: 'PT-EXT', trade: 'Painting', unit: 'sqm', description: 'Exterior acrylic paint two coats over primer on external walls' },
  { key: 'FL-VIT', trade: 'Flooring', unit: 'sqm', description: 'Vitrified tile flooring 600 x 600 mm in cement mortar bed' },
  { key: 'FL-CER', trade: 'Flooring', unit: 'sqm', description: 'Ceramic anti-skid tile flooring 300 x 300 mm in wet areas' },
  { key: 'SK', trade: 'Flooring', unit: 'rm', description: 'Skirting 100 mm high in vitrified tile matching flooring' },
];

/** Door and window items are created per mark (D1, W2 …) at run time. */
export function openingItem(kind: 'door' | 'window', mark: string, w: number, h: number): QuantityItem {
  return {
    key: `${kind === 'door' ? 'DR' : 'WN'}-${mark}`,
    trade: 'Doors and windows',
    unit: 'each',
    description: kind === 'door'
      ? /^(S\/D|D\/W|SD)/i.test(mark)
        ? `Aluminium sliding door-window, ${mark}, ${w} x ${h} mm, with glazing and fittings`
        : `Flush door shutter with frame, ${mark}, ${w} x ${h} mm, complete with fittings`
      : `Aluminium sliding window, ${mark}, ${w} x ${h} mm, with glazing and fittings`,
  };
}
