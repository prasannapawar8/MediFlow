/**
 * Client-side mirror of the POST /api/patients/register rules (docs/API_CONTRACT.md).
 * Each validator returns '' when the value is fine, otherwise a message ready to show.
 */

export const GENDERS = ['Male', 'Female', 'Other'];

/** Strip spaces, hyphens and brackets, exactly like the backend does before matching. */
export function cleanMobile(value) {
  return String(value ?? '').replace(/[\s\-()[\]]/g, '');
}

const MOBILE_RE = /^\+?\d{10,15}$/;

export const validators = {
  name(v) {
    const s = String(v ?? '').trim();
    if (!s) return 'Enter the patient’s full name.';
    if (s.length < 2) return 'Name must be at least 2 characters.';
    if (s.length > 100) return 'Name must be 100 characters or fewer.';
    return '';
  },
  age(v) {
    const s = String(v ?? '').trim();
    if (s === '') return 'Enter the age in years.';
    if (!/^\d+$/.test(s)) return 'Age must be a whole number.';
    const n = Number(s);
    if (n < 0 || n > 120) return 'Age must be between 0 and 120.';
    return '';
  },
  gender(v) {
    return GENDERS.includes(v) ? '' : 'Select a gender.';
  },
  mobile(v) {
    const raw = String(v ?? '').trim();
    if (!raw) return 'Enter a mobile number.';
    const c = cleanMobile(raw);
    if (!/^\+?\d+$/.test(c)) return 'Use digits only, with an optional + at the start.';
    const digits = c.replace('+', '').length;
    if (!MOBILE_RE.test(c)) return digits < 10 ? 'Mobile number needs at least 10 digits.' : 'Mobile number can have at most 15 digits.';
    return '';
  },
  place(v) {
    const s = String(v ?? '').trim();
    if (!s) return 'Enter the town or city.';
    if (s.length < 2) return 'Place must be at least 2 characters.';
    if (s.length > 100) return 'Place must be 100 characters or fewer.';
    return '';
  },
  department(v, known = []) {
    if (!v) return 'Choose a department.';
    if (known.length && !known.includes(v)) return 'Choose a department from the list.';
    return '';
  },
};

export const FIELD_ORDER = ['name', 'age', 'gender', 'mobile', 'place', 'department'];

/**
 * Map a FastAPI 422 `detail` array onto form fields.
 * @returns {Record<string, string>} field → message (unknown fields are dropped)
 */
export function fieldErrorsFromDetail(detail) {
  const out = {};
  if (!Array.isArray(detail)) return out;
  detail.forEach((d) => {
    const loc = Array.isArray(d?.loc) ? d.loc : [];
    const field = loc[loc.length - 1];
    if (!FIELD_ORDER.includes(field) || out[field]) return;
    const msg = String(d.msg || 'Invalid value').replace(/^Value error,\s*/i, '');
    out[field] = friendlyServerMessage(field, msg);
  });
  return out;
}

function friendlyServerMessage(field, msg) {
  if (field === 'mobile' && /pattern/i.test(msg)) return 'Enter 10–15 digits, with an optional + at the start.';
  return msg.charAt(0).toUpperCase() + msg.slice(1);
}
