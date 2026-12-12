// A stand-in for supabaseClient in render tests: every export, and every
// chained call on it, answers with an empty result, so nothing reaches
// Supabase. Used as
//   jest.mock('./supabaseClient', () => require('./testSupport/emptySupabase').makeEmptyClient());
export function makeEmptyClient() {
  // Answers are cached, so the same call gets the very same (empty) object
  // each time and effects that depend on it settle.
  const cache = new Map();
  const TEXT_FIELDS = new Set(['name', 'email', 'label', 'title', 'abbreviation', 'coffee_order', 'phone', 'notes']);
  const once = (key, make) => { if (!cache.has(key)) cache.set(key, make()); return cache.get(key); };
  // An empty list that also answers any field it lacks with another empty
  // list, so callers expecting { offers: [] } or a row get something safe.
  const empty = (key) => once(`e:${key}`, () => new Proxy([], {
    get: (t, k) => (k in t || typeof k === 'symbol' ? t[k] : k === 'then' ? undefined : TEXT_FIELDS.has(k) ? '' : empty(`${key}.${k}`)),
  }));
  const result = (key) => once(`r:${key}`, () => new Proxy({ data: empty(key), error: null, count: 0 }, {
    get: (t, k) => (k in t ? t[k] : k === 'then' ? undefined : empty(`${key}.${k}`)),
  }));
  const chain = (key) => once(`c:${key}`, () => new Proxy(function () {}, {
    get: (t, k) => {
      if (k === '__esModule') return true;
      if (k === 'then') return (res) => Promise.resolve(result(key)).then(res);
      if (typeof k === 'symbol') return undefined;
      return chain(`${key}.${k}`);
    },
    apply: () => chain(`${key}()`),
  }));
  return chain('db');
}
