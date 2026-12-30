#!/usr/bin/env node
// Builds firing tables for the "Tactical Flava - BM-21" Grad (server mod) and
// writes them into public/data/weapons.json as weaponSystems[id=TF_BM21].
//
//   node scripts/add-tf-bm21.cjs "<...>/addons/TacticalFlava-BM-21_DEADC0DE00000002/data.pak"
//
// The mod is APL-ND, so nothing from it is stored in the repo: the script reads
// the projectile configs straight from the addon's data.pak and keeps only the
// derived firing numbers.
//
// Where the numbers come from (same sources the game itself uses):
//   * AIBallisticTables/BM21/AIBT_*.conf, InitSpeedCoefficient 1 — rows
//     [distance m, aim height m, time of flight s]. The in-game ballistic table
//     (SCR_BaseBallisticConfig) takes elevation = atan2(aimHeight, distance) and
//     TOF from exactly these rows.
//   * Ammo/WindData/BM21/WindData_*.conf — engine trajectory simulation of the
//     real prefab, 1°..90°: m_aFiringSolution [angle rad, range m, apex m] and
//     m_aValues [lateral impact offset in mrad for a 10 m/s wind blowing to the
//     right, |range change| m for 10 m/s head/tail wind, impact angle °].
//     Direct (low-angle) fire uses entries 0..44, as SCR_ProjectileWindData does.
//   * 9M43 smoke: its AIBT files are byte-copies of the 9M22 ones although the
//     smoke rocket has less thrust (8500 vs 8600 N), so for any variant whose AIBT
//     envelope disagrees with its own wind simulation the elevation is taken from
//     the simulation instead.
//   * Turret LimitsVert 0..46.3° → low angle only. Sight and HUD use 6000 mils.
//   * Wind is NOT taken from WindData: the WIU server stand (docs/bm21-stand) showed the real drift is
//     ~25× larger (rockets weathercock into the wind while the motor burns). Wind columns come from
//     docs/bm21-stand/stand_results.json, interpolated by launch angle. Ranges/elevations were checked
//     on the same stand (720 calm shots: mean error ≤ ±17 m against a 10–60 m shot-to-shot spread).

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const pakPath = process.argv[2];
if (!pakPath || !fs.existsSync(pakPath)) {
  console.error('Usage: node scripts/add-tf-bm21.cjs <path to TacticalFlava-BM-21 data.pak>');
  process.exit(1);
}

const MILS = 6000;
const STEP = 100;

// ─── PAK reader (Enfusion FORM/PAC1: HEAD, DATA, FILE chunks) ────────────────

function readPak(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('latin1', 0, 4) !== 'FORM' || buf.toString('latin1', 8, 12) !== 'PAC1') {
    throw new Error('not an Enfusion PAK file');
  }
  let p = 12;
  let dir = null;
  while (p + 8 <= buf.length) {
    const tag = buf.toString('latin1', p, p + 4);
    const len = buf.readUInt32BE(p + 4);
    if (tag === 'FILE') dir = buf.subarray(p + 8, p + 8 + len);
    p += 8 + len;
  }
  if (!dir) throw new Error('PAK has no FILE chunk');

  const entries = new Map();
  let q = 0;
  const walk = prefix => {
    const type = dir[q];
    const nameLen = dir[q + 1];
    const name = dir.toString('utf8', q + 2, q + 2 + nameLen);
    q += 2 + nameLen;
    if (type === 0) {
      const count = dir.readUInt32LE(q);
      q += 4;
      const next = name ? `${prefix}${name}/` : prefix;
      for (let i = 0; i < count; i++) walk(next);
    } else {
      const offset = dir.readUInt32LE(q);
      const packed = dir.readUInt32LE(q + 4);
      const compressed = dir[q + 18] !== 0;
      q += 24;
      entries.set(prefix + name, { offset, packed, compressed });
    }
  };
  walk('');

  return name => {
    const e = entries.get(name);
    if (!e) throw new Error(`missing in PAK: ${name}`);
    const raw = buf.subarray(e.offset, e.offset + e.packed);
    return (e.compressed ? zlib.inflateSync(raw) : raw).toString('utf8');
  };
}

// ─── Config parsers ──────────────────────────────────────────────────────────

const rows = block => block.trim().split(/\r?\n/).filter(Boolean).map(l => l.trim().split(/\s+/).map(Number));

function parseAibt(text) {
  const re = /InitSpeedCoefficient\s+([\d.]+)\s+"Table data"\s*\{([^}]*)\}/g;
  for (const m of text.matchAll(re)) {
    if (Number(m[1]) === 1) return rows(m[2]);
  }
  throw new Error('AIBT: no InitSpeedCoefficient 1 table');
}

function parseWind(text) {
  const fs_ = /m_aFiringSolution\s*\{([^}]*)\}/.exec(text);
  const vs = /m_aValues\s*\{([^}]*)\}/.exec(text);
  if (!fs_ || !vs) throw new Error('wind table: missing arrays');
  const solution = rows(fs_[1]);
  const values = rows(vs[1]);
  if (solution.length !== 90 || values.length !== 90) throw new Error('wind table: expected 90 entries');
  // Direct fire: first 45 entries (1°..45°), exactly like SCR_ProjectileWindData.
  return solution.slice(0, 45).map((s, i) => ({
    angle: s[0], range: s[1], cross: values[i][0], long: values[i][1], impact: values[i][2],
  }));
}

// ─── Interpolation helpers ───────────────────────────────────────────────────

function lerpBy(list, key, x) {
  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i], b = list[i + 1];
    if (a[key] <= x && x <= b[key]) {
      const t = b[key] === a[key] ? 0 : (x - a[key]) / (b[key] - a[key]);
      const out = {};
      for (const k of Object.keys(a)) out[k] = a[k] + t * (b[k] - a[k]);
      return out;
    }
  }
  return null;
}

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
const radToMils = r => r * MILS / (2 * Math.PI);

// ─── Rocket / ring catalogue (from the mod prefabs) ──────────────────────────

const ROCKETS = [
  { key: '9M22_HE',             name: '9М22 ОФ',          type: 'HE'    },
  { key: '9M43_Smoke',          name: '9М43 Дым',         type: 'SMOKE' },
  { key: '3M16_AP_RemoteMine',  name: '3М16 ПП мины',     type: 'MINE'  },
  { key: '9M28K_AT_RemoteMine', name: '9М28К ПТ мины',    type: 'MINE'  },
];

// charge 1 = large brake ring (shortest), 2 = small ring, 3 = no ring.
// AUTO picks the lowest number that reaches, i.e. the steepest arc.
const RINGS = [
  { charge: 1, suffix: '_LR' },
  { charge: 2, suffix: '_SR' },
  { charge: 3, suffix: ''    },
];

// First range shown on the mod's in-game ballistic table pages.
const MIN_RANGE = {
  '9M22_HE':             { 1: 1600, 2: 2400, 3: 4600 },
  '9M43_Smoke':          { 1: 1600, 2: 2400, 3: 4800 },
  '3M16_AP_RemoteMine':  { 1: 1400, 2: 2000, 3: 3800 },
  '9M28K_AT_RemoteMine': { 1: 1400, 2: 2000, 3: 3800 },
};

// ─── Build ───────────────────────────────────────────────────────────────────

const read = readPak(pakPath);
// Firing-stand measurements (our own data, docs/bm21-stand/README.md).
const STAND = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'docs/bm21-stand/stand_results.json'), 'utf8'));
const AZIMUTH = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'docs/bm21-stand/azimuth_effect.json'), 'utf8'));
const WIND = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'docs/bm21-stand/wind_effect.json'), 'utf8'));
const projectileTypes = [];
const report = [];

for (const rocket of ROCKETS) {
  for (const ring of RINGS) {
    const base = `Ammo_Rocket_${rocket.key}${ring.suffix}`;
    const aibtRows = parseAibt(read(`Configs/Weapons/AIBallisticTables/BM21/AIBT_${base}.conf`));
    const wind = parseWind(read(`Configs/Weapons/Ammo/WindData/BM21/WindData_${base}.conf`));
    const stand = STAND.rockets[`${rocket.key}_c${ring.charge}`];
    if (!stand) throw new Error(`${base}: no stand data`);

    // AIBT ascending branch up to its maximum range.
    let peak = 0;
    aibtRows.forEach((r, i) => { if (r[0] > aibtRows[peak][0]) peak = i; });
    const aibt = aibtRows.slice(0, peak + 1).map(([d, h, t]) => ({
      range: d, angle: Math.atan2(h, d), tof: t,
    }));

    const windMax = Math.max(...wind.map(w => w.range));
    const aibtMax = aibt[aibt.length - 1].range;
    const aibtValid = Math.abs(aibtMax - windMax) / windMax < 0.002;
    const maxRange = Math.floor(Math.min(windMax, aibtValid ? aibtMax : windMax));
    const minRange = MIN_RANGE[rocket.key][ring.charge];

    // Wind table is monotonic in range only up to its maximum.
    let wPeak = 0;
    wind.forEach((w, i) => { if (w.range > wind[wPeak].range) wPeak = i; });
    const windAsc = wind.slice(0, wPeak + 1);

    const ranges = [];
    for (let r = minRange; r < maxRange; r += STEP) ranges.push(r);
    ranges.push(maxRange);

    const table = ranges.map(range => {
      const sim = lerpBy(windAsc, 'range', range);
      if (!sim) throw new Error(`${base}: ${range} m outside wind simulation`);
      let angle;
      let tof;
      if (aibtValid) {
        const a = lerpBy(aibt, 'range', range);
        angle = a.angle;
        tof = a.tof;
      } else {
        angle = sim.angle;
        // TOF only: measured on the stand at the same launch angle.
        const s = lerpBy(stand, 'angle', angle * 180 / Math.PI);
        const a = lerpBy(aibt, 'angle', angle);
        tof = s ? s.tof : a ? a.tof : null;
      }
      const w = lerpBy(wind, 'angle', angle) ?? sim;
      // Wind: measured on the server stand. The mod's WindData windage is ~25×
      // too small for these rockets (they turn into the wind while burning).
      const s = lerpBy(stand, 'angle', angle * 180 / Math.PI);
      if (!s) throw new Error(`${base}: ${range} m outside the stand angles`);
      return {
        range,
        elevation: round(radToMils(angle), 1),
        tof: tof == null ? null : round(tof, 1),
        // Lateral drift, mils for 10 m/s blowing to the right (+ = right).
        // Rockets weathercock into the wind, so these are negative.
        windCross: round(s.cross1, 2),
        windCross2: round(s.cross2, 3),
        // Range shortfall per 10 m/s headwind.
        windLong: round(s.L10, 1),
        // Range change per (10 m/s crosswind)², negative = falls short.
        windCrossRange: round(s.crossRange100, 1),
        angleOfImpact: round(w.impact, 1),
      };
    });

    projectileTypes.push({
      id: `tf_bm21_${rocket.key.toLowerCase()}_c${ring.charge}_low`,
      name: `${rocket.name} Charge ${ring.charge} Low Angle`,
      type: rocket.type,
      variant: 'low_angle',
      charge: ring.charge,
      minRange,
      maxRange,
      ballisticTable: table,
      // Missile physics differs between map east-west and north-south (stand data).
      azimuthEffect: (() => {
        const rows = AZIMUTH.rockets[`${rocket.key}_c${ring.charge}`];
        if (!rows) throw new Error(`${base}: no azimuth data`);
        return {
          azimuths: AZIMUTH.azimuths,
          elevations: rows.map(r => r.el),
          dRange: rows.map(r => r.dRange),
          cross: rows.map(r => r.cross),
        };
      })(),
      // Wind shift of the impact point, by elevation × heading × wind direction (stand data).
      windEffect: (() => {
        const g = WIND.rockets[`${rocket.key}_c${ring.charge}`];
        if (!g) throw new Error(`${base}: no wind data`);
        return {
          elevations: WIND.elevations,
          headings: WIND.headings,
          windTo: WIND.windTo,
          along1: g.along1, along2: g.along2, cross1: g.cross1, cross2: g.cross2,
        };
      })(),
    });
    report.push(`${base.padEnd(38)} ${String(minRange).padStart(5)}–${String(maxRange).padEnd(6)} ${aibtValid ? 'AIBT' : 'wind-sim'} rows=${table.length}`);
  }
}

const weapon = {
  id: 'TF_BM21',
  name: 'Tactical Flava BM-21 Grad 122mm (сервер)',
  caliber: 122,
  systemType: 'mlrs',
  milSystem: { name: 'WP', milsPerCircle: MILS, milsPerDegree: round(MILS / 360, 4) },
  hasCharges: true,
  chargeName: 'ТК',
  chargeLabels: { 1: 'БТК', 2: 'МТК', 3: 'БЕЗ' },
  chargeTitles: { 1: 'Большое тормозное кольцо', 2: 'Малое тормозное кольцо', 3: 'Без тормозного кольца' },
  usesHeightCorrection: true,
  supportsWindCorrection: true,
  projectileTypes,
};

const file = path.resolve(__dirname, '..', 'public/data/weapons.json');
const db = JSON.parse(fs.readFileSync(file, 'utf8'));

db.weaponSystems = db.weaponSystems.filter(w => w.id !== weapon.id);
let insertAt = db.weaponSystems.findIndex(w => w.id === 'M777');
if (insertAt === -1) insertAt = db.weaponSystems.length - 1;
db.weaponSystems.splice(insertAt + 1, 0, weapon);

const sourceName = 'Tactical Flava - BM-21 (server mod)';
db.sources = (db.sources ?? []).filter(s => s.name !== sourceName);
db.sources.push({
  name: sourceName,
  covers: 'BM-21 Grad: 9М22, 9М43, 3М16, 9М28К × без кольца / МТК / БТК; elevation, TOF, wind, impact angle',
  note: 'Elevation/TOF from the mod 1.6.4 AIBallisticTables (as the in-game table), impact angle from WindData; verified on the WIU server stand 30.12.2026 (720 calm shots). Direction-of-fire effect and wind measured by firing on the stand (docs/bm21-stand): the missile physics differs along map E-W vs N-S, and the mod WindData windage is ~25× too small. On Krynki WIU zeroes wind for all projectiles.',
});

db.mods = db.mods ?? {};
db.mods.tf_bm21 = {
  id: 'TF_BM21',
  name: 'Tactical Flava - BM-21',
  systemType: 'mlrs',
  caliber: 122,
  milsPerCircle: MILS,
  version: '1.6.4',
  usesHeightCorrection: true,
  supportsWindCorrection: true,
  status: 'complete',
  note: 'Brake rings are exposed as charges 1 (БТК), 2 (МТК), 3 (без кольца). Low angle only (turret 0–46.3°).',
};

// Keep the file readable but small: arrays of plain numbers stay on one line.
const text = JSON.stringify(db, null, 2).replace(
  /\[\s*(-?[\d.e+-]+(?:,\s*-?[\d.e+-]+)*)\s*\]/g,
  (_, inner) => `[${inner.replace(/\s+/g, '')}]`,
);
fs.writeFileSync(file, text + '\n', 'utf8');
console.log(report.join('\n'));
console.log(`Inserted TF_BM21: ${projectileTypes.length} tables, ${projectileTypes.reduce((n, p) => n + p.ballisticTable.length, 0)} rows.`);
