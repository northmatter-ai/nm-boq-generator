# BOQ Generator

Turns Indian construction drawings into an IS 1200 measured BOQ, priced from a rate library, with an N × L × B × D measurement row behind every line and a drawing element behind every row.

- **Spec:** https://claude.ai/artifact/YSzBMEN1NZUCUwvKNKmUxf (AI BOQ Generator for India: Product & Technical Spec)
- **Design system:** NorthMatter Minimal, Product UI rules: https://claude.ai/artifact/EsMnCb9XuFVGKTSrB3oBk9

This is the spec's **Phase 1**: DXF/DWG, civil and RCC, rule-based recognition, the building model, the quantity engine, rate matching, the review screen and Excel export.

## Run locally

```bash
pnpm install
pnpm db start       # local PostgreSQL 16 on 127.0.0.1:55460 (local binaries, else Docker container boq-devdb)
cp .env.example .env
pnpm dev            # API on :3791, app on http://localhost:5181
```

`pnpm db stop` / `pnpm db status` manage it. The schema is created and migrated on start-up, and the sample rate library is seeded into an empty database.

On the Drawings page, **Try the sample house** downloads `samples/sample-house.dxf` (a 2BHK ground floor) to upload. `pnpm sample` regenerates it.

Production: `pnpm build && pm2 start ecosystem.config.cjs` (one process serves the app and `/api` on :3791).

| Env | | |
|---|---|---|
| `DATABASE_URL` | required | `postgresql://user:pass@host:5432/boq`. The role needs to create tables in its schema on first start (migrations run on boot, under an advisory lock, so several instances can share one database) |
| `PORT` | 3791 | |
| `HOST` | 127.0.0.1 | Keep behind nginx; `0.0.0.0` to listen on every interface |
| `PG_POOL_MAX` | 10 | Connections per process |
| `ODA_CONVERTER` | unset | ODA File Converter for DWG instead of LibreDWG |

Back up with `pg_dump`. Drawings are stored in the database (`sheets.data`, JSONB, ~0.5 MB for a large tower plan).

## Stack

Matches the other NorthMatter apps rather than the spec's Python stack: Node ≥ 22.18 running TypeScript directly, Express 5, PostgreSQL through `pg` with plain SQL (`server/db.ts`; schema changes are appended to `MIGRATIONS`, never edited), React 19 + Vite, plain CSS with the NorthMatter Minimal tokens. DXF is read with `dxf-parser`; DWG with LibreDWG compiled to WebAssembly (`@mlightcad/libredwg-web`, GPL-3.0), so nothing needs installing. Set `ODA_CONVERTER` to use ODA File Converter instead (see `.env.example`). Excel is written with `exceljs`.

## How it works

| Stage | Where | What |
|---|---|---|
| Ingestion | `server/engine/ingest.ts` | DXF or DWG → model-space lines, polylines, arcs, block inserts, text, in mm (reads `$INSUNITS`; flags unitless drawings) |
| Floor area | `server/engine/region.ts` | Optional box per sheet: only entities whose centre lies inside it are recognised and measured. One file can hold several floors, each saved as its own sheet with its own box |
| Recognition | `server/engine/recognise.ts` | Layer mapping (saved and reused), wall line pairs snapped to brick (115/230/300) or block (100/150/200/250) thicknesses, rectangles for columns/footings/beams, closed polylines for rooms/slabs, and rooms from labels such as `MASTER BED ROOM 6030 X 3650` fitted between the wall faces around them (shafts, lifts and O.T.S. skipped). Doors and windows from blocks, or, where a drawing has none, from mark tags (D1, W4, V, S/D/W2 …) matched to gaps in the walls, with sizes read from the door and window schedule drawn on the sheet. Each element has a confidence and its source handles |
| Building model | `server/engine/quantities.ts` · `neededAssumptions` | Anything the drawing doesn't state (slab thickness, floor height, opening heights…) becomes an explicit assumption in the review queue |
| Quantity engine | `server/engine/quantities.ts` · `measure` | Deterministic IS 1200 rules writing measurement rows. No model output reaches a quantity |
| Rules config | `server/engine/rules.ts` | Deduction thresholds, defaults, item catalogue. Bump `RULES_VERSION` on any change; it prints on every BOQ |
| Rate mapping | `server/engine/rates.ts` | TF-IDF match with unit and member checks; confirmations are remembered per library |
| Review + sign-off | `server/services.ts`, `web/src/pages/Review.tsx` | Risk-sorted queue (low confidence, assumptions, unconfirmed rates by value). Sign-off needs an empty queue; any later change voids it. Every edit is stored in `corrections` as training data |
| Output | `server/excel.ts` | Abstract → BOQ → Measurement → Assumptions, with live formulas. Also CSV and `GET /api/projects/:id/boq.json` |

`pnpm test` runs 38 tests: every measurement rule against a hand calculation on the sample house, plus the review workflow on a fresh database per test (in-process PGlite, so no server is needed; set `TEST_DATABASE_URL` to run them on a real PostgreSQL instead, e.g. `postgresql://boq@127.0.0.1:55460/boq_test`, whose public schema is wiped).

## Measurement conventions (in `rules.ts` / `quantities.ts`)

- Walls: long walls out-to-out, short walls in-to-in, so every corner and junction is measured once. Height up to beam soffit (or slab soffit with no beams).
- Masonry (Part 3): openings over 0.1 m² and embedded columns deducted. Block sizes (100/150/200/250 mm) as block masonry in m³; other walls up to 150 mm as half-brick in m²; thicker walls as brick in m³. Where an opening is drawn as a gap, the wall over and under it is added back (gross when the opening is 0.1 m² or less).
- Plaster by space: rooms with a trusted outline are plastered round their perimeter; every other wall face is plastered on its own, as external (outside, or a balcony or terrace) or internal. Outside is what a flood fill from beyond the building reaches, with walls, openings and closed rooms as barriers; if it leaks in through a missed gap, the convex hull of the walls is used instead.
- Flooring, ceiling and skirting from every room; balconies, terraces and wet rooms take anti-skid ceramic tiles.
- Plaster and paint (Parts 12, 13): ≤ 0.5 m² no deduction; 0.5–3 m² one face (the external face when there is one); > 3 m² both faces plus jambs.
- Columns from footing top to slab soffit, beams clear span below the slab, slabs full plan area. Foundations never multiply with typical floors.
- Steel by kg/m³ ratio, labelled estimated, until BBS reading lands in Phase 2.

## Rates

The seeded **Sample library** has illustrative codes and rates only, and the app says so wherever it is used. Import the CPWD DSR or state SOR edition you bid on under **Rates → Import CSV** (columns `code, description, unit, rate`) and select it in project Setup.

## Not in Phase 1

Vector PDF, scans, IFC, LLM sheet classification and schedule reading, BBS, lintels, dado, rate analysis for non-schedule items (market rates can be entered instead), revision compare, PDF export, sign-in and billing. These follow the spec's roadmap phases 2–4.
