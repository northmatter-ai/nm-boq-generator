// A small sample library so a new install can price a BOQ end to end.
// These are NOT CPWD DSR codes or rates. Import the DSR or state SOR edition you bid on (Rates → Import CSV)
// and select it on the project before using any figure.
export const SAMPLE_LIBRARY = {
  name: 'Sample library',
  edition: 'Sample, not DSR',
  note: 'Illustrative codes and rates for trying the app. Replace with the CPWD DSR or state SOR edition you bid on.',
};

export const SAMPLE_ITEMS: [code: string, description: string, unit: string, rate: number][] = [
  ['S-2.1', 'Earth work in excavation by mechanical means over areas, foundation trenches and drains, all kinds of soil, including disposal of excavated earth', 'cum', 250],
  ['S-2.2', 'Earth work in excavation by manual means in foundation trenches in ordinary soil', 'cum', 330],
  ['S-2.3', 'Filling available excavated earth in trenches, plinth, sides of foundations in layers not exceeding 20 cm, consolidating each layer', 'cum', 160],
  ['S-2.4', 'Supplying and filling local sand under floors', 'cum', 1450],
  ['S-4.1', 'Providing and laying plain cement concrete 1:4:8 (1 cement : 4 coarse sand : 8 graded stone aggregate 40 mm nominal size) in foundation', 'cum', 6200],
  ['S-4.2', 'Providing and laying plain cement concrete 1:2:4 in lintels and sills', 'cum', 7600],
  ['S-5.1', 'Providing and laying design mix reinforced cement concrete M25 in foundations, footings, bases of columns, excluding cost of reinforcement and centering', 'cum', 7900],
  ['S-5.2', 'Providing and laying design mix reinforced cement concrete M25 in columns, pillars, piers, abutments up to floor five level, excluding reinforcement and centering', 'cum', 8900],
  ['S-5.3', 'Providing and laying design mix reinforced cement concrete M25 in beams, suspended floors, roofs, landings, balconies, shelves, lintels, girders, excluding reinforcement and centering', 'cum', 8700],
  ['S-5.4', 'Providing and laying design mix reinforced cement concrete M25 in slabs up to floor five level, excluding reinforcement and centering', 'cum', 8600],
  ['S-5.9', 'Centering and shuttering including strutting and removal of form for foundations, footings, bases of columns and mass concrete', 'sqm', 320],
  ['S-5.10', 'Centering and shuttering including strutting and removal of form for columns, pillars, piers, abutments, posts and struts', 'sqm', 720],
  ['S-5.11', 'Centering and shuttering including strutting and removal of form for suspended floors, roofs, landings, balconies and access platform slabs', 'sqm', 650],
  ['S-5.12', 'Centering and shuttering including strutting and removal of form for lintels, beams, plinth beams, girders, bressumers and cantilevers', 'sqm', 610],
  ['S-5.22', 'Steel reinforcement for RCC work including straightening, cutting, bending, placing in position and binding, thermo-mechanically treated bars Fe500D', 'kg', 92],
  ['S-6.1', 'Brick work with common burnt clay F.P.S. bricks of class designation 7.5 in superstructure above plinth level up to floor five level in cement mortar 1:6', 'cum', 7400],
  ['S-6.2', 'Brick work with common burnt clay bricks in foundation and plinth in cement mortar 1:6', 'cum', 6900],
  ['S-6.3', 'Half brick masonry with common burnt clay bricks in superstructure above plinth level in cement mortar 1:4', 'sqm', 980],
  ['S-6.4', 'Autoclaved aerated concrete block masonry 100 to 250 mm thick in superstructure above plinth level in cement mortar 1:6', 'cum', 6100],
  ['S-13.1', '12 mm cement plaster of mix 1:6 (1 cement : 6 fine sand) on brick work, internal walls', 'sqm', 290],
  ['S-13.2', '18 mm cement plaster in two coats under layer 12 mm 1:5 and top layer 6 mm 1:3 on external walls', 'sqm', 410],
  ['S-13.3', '6 mm cement plaster of mix 1:3 on ceiling and underside of slabs', 'sqm', 230],
  ['S-13.4', 'Wall painting with acrylic emulsion paint of interior grade, two or more coats, over and including priming coat on new work', 'sqm', 150],
  ['S-13.5', 'Finishing walls with exterior acrylic paint of approved brand and shade, two or more coats, over and including priming coat on new work', 'sqm', 185],
  ['S-11.1', 'Providing and laying vitrified floor tiles 600 x 600 mm in cement mortar 1:4, including grouting the joints with white cement and matching pigment', 'sqm', 1550],
  ['S-11.2', 'Providing and laying ceramic glazed anti-skid floor tiles 300 x 300 mm in cement mortar 1:4 in toilets and wet areas', 'sqm', 1150],
  ['S-11.3', 'Providing and fixing vitrified tile skirting 100 mm high in cement mortar 1:3 matching the flooring', 'rm', 210],
  ['S-11.4', 'Providing and fixing ceramic glazed wall tiles dado in toilets and kitchen', 'sqm', 1250],
  ['S-9.1', 'Providing and fixing flush door shutter with hardwood frame, including butt hinges, tower bolts, handles and fittings, complete', 'each', 14500],
  ['S-9.2', 'Providing and fixing aluminium sliding window with powder coated sections, 5 mm clear glazing, rollers and fittings, complete', 'each', 11800],
  ['S-9.3', 'Providing and fixing M.S. grill of required pattern to windows', 'sqm', 2900],
];
