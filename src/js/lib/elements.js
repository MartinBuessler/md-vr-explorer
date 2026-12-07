/* Element table — the default look of an atom before any style rule touches it.
   symbol, name, colour (sRGB hex, Jmol palette), covalent radius in Å.
   Zn, O and H carry the values of the original Zn/O2 Blender scene, so an imported
   trajectory looks like that one without any editing. */
const TABLE = `
H,Hydrogen,ffffff,0.32
He,Helium,d9ffff,0.93
Li,Lithium,cc80ff,1.23
Be,Beryllium,c2ff00,0.90
B,Boron,ffb5b5,0.82
C,Carbon,909090,0.77
N,Nitrogen,3050f8,0.75
O,Oxygen,ff3f3f,0.73
F,Fluorine,90e050,0.72
Ne,Neon,b3e3f5,0.71
Na,Sodium,ab5cf2,1.54
Mg,Magnesium,8aff00,1.36
Al,Aluminium,bfa6a6,1.18
Si,Silicon,f0c8a0,1.11
P,Phosphorus,ff8000,1.06
S,Sulfur,ffff30,1.02
Cl,Chlorine,1ff01f,0.99
Ar,Argon,80d1e3,0.98
K,Potassium,8f40d4,2.03
Ca,Calcium,3dff00,1.74
Sc,Scandium,e6e6e6,1.44
Ti,Titanium,bfc2c7,1.32
V,Vanadium,a6a6ab,1.22
Cr,Chromium,8a99c7,1.18
Mn,Manganese,9c7ac7,1.17
Fe,Iron,e06633,1.17
Co,Cobalt,f090a0,1.16
Ni,Nickel,50d050,1.15
Cu,Copper,c88033,1.17
Zn,Zinc,adafca,1.25
Ga,Gallium,c28f8f,1.26
Ge,Germanium,668f8f,1.22
As,Arsenic,bd80e3,1.20
Se,Selenium,ffa100,1.16
Br,Bromine,a62929,1.14
Kr,Krypton,5cb8d1,1.12
Rb,Rubidium,702eb0,2.16
Sr,Strontium,00ff00,1.91
Y,Yttrium,94ffff,1.62
Zr,Zirconium,94e0e0,1.45
Nb,Niobium,73c2c9,1.34
Mo,Molybdenum,54b5b5,1.30
Tc,Technetium,3b9e9e,1.27
Ru,Ruthenium,248f8f,1.25
Rh,Rhodium,0a7d8c,1.25
Pd,Palladium,006985,1.28
Ag,Silver,c0c0c0,1.34
Cd,Cadmium,ffd98f,1.48
In,Indium,a67573,1.44
Sn,Tin,668080,1.41
Sb,Antimony,9e63b5,1.40
Te,Tellurium,d47a00,1.36
I,Iodine,940094,1.33
Xe,Xenon,429eb0,1.31
Cs,Caesium,57178f,2.35
Ba,Barium,00c900,1.98
La,Lanthanum,70d4ff,1.69
Ce,Cerium,ffffc7,1.65
Pr,Praseodymium,d9ffc7,1.65
Nd,Neodymium,c7ffc7,1.64
Pm,Promethium,a3ffc7,1.63
Sm,Samarium,8fffc7,1.62
Eu,Europium,61ffc7,1.85
Gd,Gadolinium,45ffc7,1.61
Tb,Terbium,30ffc7,1.59
Dy,Dysprosium,1fffc7,1.59
Ho,Holmium,00ff9c,1.58
Er,Erbium,00e675,1.57
Tm,Thulium,00d452,1.56
Yb,Ytterbium,00bf38,1.74
Lu,Lutetium,00ab24,1.56
Hf,Hafnium,4dc2ff,1.44
Ta,Tantalum,4da6ff,1.34
W,Tungsten,2194d6,1.30
Re,Rhenium,267dab,1.28
Os,Osmium,266696,1.26
Ir,Iridium,175487,1.27
Pt,Platinum,d0d0e0,1.30
Au,Gold,ffd123,1.34
Hg,Mercury,b8b8d0,1.49
Tl,Thallium,a6544d,1.48
Pb,Lead,575961,1.47
Bi,Bismuth,9e4fb5,1.46
Po,Polonium,ab5c00,1.46
At,Astatine,754f45,1.45
Rn,Radon,428296,1.90
Fr,Francium,420066,2.60
Ra,Radium,007d00,2.21
Ac,Actinium,70abfa,2.15
Th,Thorium,00baff,1.65
Pa,Protactinium,00a1ff,1.61
U,Uranium,008fff,1.42
`;

const NONMETALS = new Set(('H He B C N O F Ne Si P S Cl Ar Ge As Se Br Kr Sb Te I Xe ' +
                           'Po At Rn').split(' '));

/* index = atomic number - 1, so SYMBOLS[29] is Zn */
export const SYMBOLS = [];
const bySymbol = new Map(), byName = new Map();
for(const row of TABLE.trim().split('\n')){
  const [symbol, name, hex, radius] = row.split(',');
  const metal = !NONMETALS.has(symbol);
  const e = { symbol, name, color: '#' + hex, radius: +radius,
              metallic: metal ? 0.9 : 0, roughness: 0.2 };
  SYMBOLS.push(symbol);
  bySymbol.set(symbol, e);
  byName.set(name.toLowerCase(), e);
}

/* "zn", "ZN", "Zinc", "30" and "Zn1" all mean zinc; anything unknown is kept as typed */
export function toSymbol(token){
  const t = String(token).trim();
  if(/^\d+$/.test(t)) return SYMBOLS[+t - 1] || t;
  const named = byName.get(t.toLowerCase());
  if(named) return named.symbol;
  const m = /^[A-Za-z]{1,2}/.exec(t);
  if(m){
    const two = m[0][0].toUpperCase() + m[0].slice(1).toLowerCase();
    if(bySymbol.has(two)) return two;
    if(bySymbol.has(two[0])) return two[0];
  }
  return t;
}

/* ---------- labels of a whole file ---------- */
/* Trajectories of biomolecules written by VMD, CHARMM, GROMACS and the like carry
   atom *names* where an element is expected: CA is the alpha carbon, not calcium;
   HG1 a hydrogen on the gamma carbon, not mercury; NE a nitrogen, not neon. The
   element is the first letter, except for the few names such files give to ions. */
const ORGANIC = new Set('CHNOSP');
const IONS = { FE: 'Fe', ZN: 'Zn', MG: 'Mg', MN: 'Mn', CU: 'Cu', NI: 'Ni', CO: 'Co', SE: 'Se', BR: 'Br',
               CL: 'Cl', NA: 'Na', K: 'K', LI: 'Li',
               SOD: 'Na', POT: 'K', CLA: 'Cl', CAL: 'Ca', LIT: 'Li', RUB: 'Rb', CES: 'Cs', BAR: 'Ba', CAD: 'Cd' };

/* "1HB2" -> "HB", "OD1" -> "OD", "Fe2+" -> "Fe" */
const lettersOf = t => (/[A-Za-z]+/.exec(String(t).trim().replace(/^\d+/, '')) || [''])[0];

/* an element written the way elements are written: "Zn", "C", "30", "Zinc" */
function exact(token){
  const t = String(token).trim();
  if(/^\d+$/.test(t)) return SYMBOLS[+t - 1] || null;
  const named = byName.get(t.toLowerCase());
  if(named) return named.symbol;
  const L = lettersOf(t);
  return L && L[0] === L[0].toUpperCase() && L.slice(1) === L.slice(1).toLowerCase() && bySymbol.has(L) ? L : null;
}

/* the letters as an element symbol whatever their case: "ZN" -> "Zn", "HB" -> null */
function anyCase(L){
  const s = L ? L[0].toUpperCase() + L.slice(1).toLowerCase() : '';
  return bySymbol.has(s) ? s : null;
}

function fromAtomName(token){
  const L = lettersOf(token).toUpperCase();
  return exact(token) || IONS[L] || (ORGANIC.has(L[0]) ? L[0] : null) || anyCase(L) || toSymbol(token);
}

/* a name no element symbol explains, starting like an organic atom: HB, CG, OD, HN, OW */
const isAtomName = token => {
  const L = lettersOf(token).toUpperCase();
  return !exact(token) && L.length >= 2 && ORGANIC.has(L[0]) && !anyCase(L);
};

/* One element per label, for all the atoms of a file.
   convention: 'elements' (labels are element symbols), 'names' (PDB-style atom names),
   or 'auto', which picks 'names' as soon as one label can only be an atom name.
   Returns {symbols, convention, notes}; the notes say what was guessed. */
export function inferSymbols(labels, convention = 'auto'){
  const distinct = [...new Set(labels)];
  const chosen = convention === 'auto' ? (distinct.some(isAtomName) ? 'names' : 'elements') : convention;
  const read = chosen === 'names' ? fromAtomName : toSymbol;
  const map = new Map(distinct.map(l => [l, read(l)]));
  const notes = [];
  if(convention === 'auto'){
    /* labels the two conventions read differently: worth telling the person importing */
    const torn = distinct.filter(l => !exact(l) && fromAtomName(l) !== toSymbol(l));
    const show = list => list.slice(0, 3).map(l => `${l} as ${elementName(map.get(l)).toLowerCase()}`).join(', ');
    if(chosen === 'names' && torn.length)
      notes.push(`The labels look like PDB atom names, so the element is taken from the first letter: ${show(torn)}. ` +
                 'If they are element symbols, import again with "Atom labels: element symbols".');
    if(chosen === 'elements' && torn.length)
      notes.push(`Read ${show(torn)}. If this is a biomolecule with PDB atom names, ` +
                 'import again with "Atom labels: PDB atom names".');
  }
  return { symbols: labels.map(l => map.get(l)), convention: chosen, notes };
}

export function elementStyle(symbol){
  const e = bySymbol.get(symbol);
  return e ? { color: e.color, radius: e.radius, metallic: e.metallic, roughness: e.roughness }
           : { color: '#b0b4bc', radius: 1.2, metallic: 0, roughness: 0.3 };
}

/* standard atomic weights (IUPAC, abridged), in the order of the table */
const MASSES = '1.008 4.0026 6.94 9.0122 10.81 12.011 14.007 15.999 18.998 20.180 22.990 24.305 26.982 28.085 30.974 32.06 35.45 39.948 39.098 40.078 44.956 47.867 50.942 51.996 54.938 55.845 58.933 58.693 63.546 65.38 69.723 72.630 74.922 78.971 79.904 83.798 85.468 87.62 88.906 91.224 92.906 95.95 98 101.07 102.91 106.42 107.87 112.41 114.82 118.71 121.76 127.60 126.90 131.29 132.91 137.33 138.91 140.12 140.91 144.24 145 150.36 151.96 157.25 158.93 162.50 164.93 167.26 168.93 173.05 174.97 178.49 180.95 183.84 186.21 190.23 192.22 195.08 196.97 200.59 204.38 207.2 208.98 209 210 222 223 226 227 232.04 231.04 238.03'.split(' ').map(Number);
export function elementMass(symbol){
  const z = SYMBOLS.indexOf(symbol);
  return z >= 0 ? MASSES[z] : null;
}
export const atomicNumber = symbol => SYMBOLS.indexOf(symbol) + 1 || null;

export function elementName(symbol){
  const e = bySymbol.get(symbol);
  return e ? e.name : symbol;
}
