/**
 * Department identity: colour + icon key used on chips, cards, bars and the display board.
 *
 *   deptMeta('Cardiology') → { name, color: '#E11D48', icon: 'heart-pulse', short: 'CARD' }
 *   html`<div class="card" style="${deptStyle(name)}">`   // sets --dept for CSS
 *
 * In CSS use var(--dept) and a tint: color-mix(in srgb, var(--dept) 12%, transparent).
 */

export const DEPARTMENTS = Object.freeze([
  { name: 'General Medicine', color: '#1660E8', icon: 'stethoscope', short: 'GEN' },
  { name: 'Cardiology', color: '#E11D48', icon: 'heart-pulse', short: 'CARD' },
  { name: 'Orthopedics', color: '#D97706', icon: 'bone', short: 'ORTH' },
  { name: 'Dermatology', color: '#DB2777', icon: 'sparkles', short: 'DERM' },
  { name: 'Pediatrics', color: '#0E9F6E', icon: 'baby', short: 'PED' },
  { name: 'Neurology', color: '#7C3AED', icon: 'brain', short: 'NEURO' },
  { name: 'ENT', color: '#0891B2', icon: 'ear', short: 'ENT' },
]);

const BY_NAME = new Map(DEPARTMENTS.map((d) => [d.name.toLowerCase(), d]));

const FALLBACK = Object.freeze({ color: '#64748B', icon: 'building' });

/** Metadata for a department name; unknown names get a neutral slate colour + building icon. */
export function deptMeta(name) {
  const key = String(name ?? '').trim().toLowerCase();
  const found = BY_NAME.get(key);
  if (found) return { ...found };
  const label = String(name ?? '').trim() || 'Unknown';
  return { name: label, ...FALLBACK, short: label.slice(0, 4).toUpperCase() };
}

/** Inline style string that sets the --dept custom property. Safe to interpolate in html``. */
export function deptStyle(name) {
  return `--dept: ${deptMeta(name).color}`;
}

export default deptMeta;
