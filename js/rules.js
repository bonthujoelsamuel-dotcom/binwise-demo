/**
 * BinWise.rules — the municipal sorting rules engine.
 *
 * V1 ships with a hardcoded dataset modelled on Toronto's Waste Wizard
 * (https://www.toronto.ca/services-payments/recycling-organics-garbage/waste-wizard/).
 * The engine matches an item's free-text description (product name + material
 * keywords, as produced by BinWise.services) against each rule's keyword list
 * and returns a fully-rendered result: bin color, label, note, and provenance.
 *
 * Public API (attached to window.BinWise.rules):
 *   resolveSortingRule({ query, category }) -> { id, name, bin, binMeta, note, source, matchedBy }
 *   initRules()                             -> Promise — loads rules from Supabase if configured
 *
 * --- Swapping in a real backend (Supabase) ---
 * Create a `waste_rules` table (name, keywords text[], bin, note) and set
 * window.BinWise.config.supabase = { url, anonKey } in js/main.js. initRules()
 * will then fetch and cache the live dataset instead of the local one. The rest
 * of the app is agnostic to where the rules come from.
 */
(function (root) {
  'use strict';

  var NS = (root.BinWise = root.BinWise || {});

  /* ------------------------------------------------------------------ *
   * Bin metadata (the three-color system + a "not sure" fallback)
   * ------------------------------------------------------------------ */

  // NOTE: headerClass uses Tailwind's default palette (blue-600, green-600,
  // slate-800, amber-500) rather than custom config colors, because those same
  // classes are pinned in index.html's bin legend — guaranteeing the vendored
  // Tailwind build generates them at startup for runtime class swapping.
  var BIN_META = {
    recycling: {
      id: 'recycling',
      label: 'Blue Bin',
      title: 'Recycling',
      icon: '♻️',
      tagline: 'Empty, clean & dry',
      headerClass: 'bg-blue-600',
    },
    compost: {
      id: 'compost',
      label: 'Green Bin',
      title: 'Compost',
      icon: '🌱',
      tagline: 'Organic waste',
      headerClass: 'bg-green-600',
    },
    garbage: {
      id: 'garbage',
      label: 'Black Bin',
      title: 'Garbage',
      icon: '🗑️',
      tagline: 'Non-recyclable',
      headerClass: 'bg-slate-800',
    },
    unsure: {
      id: 'unsure',
      label: 'Not sure',
      title: 'Check locally',
      icon: '❓',
      tagline: 'We could not match this item',
      headerClass: 'bg-amber-500',
    },
  };

  /* ------------------------------------------------------------------ *
   * Toronto Waste Wizard dataset (V1 hardcoded)
   * ------------------------------------------------------------------ */

  var TORONTO_RULES = [
    { id: 'cardboard',            name: 'Corrugated Cardboard',        keywords: ['cardboard box', 'corrugated', 'cardboard', 'pizza box clean', 'clean pizza box'], bin: 'recycling', note: 'Flatten boxes so more fits in your Blue Bin. Keep them dry and free of food.' },
    { id: 'paper',                name: 'Paper & Envelopes',           keywords: ['office paper', 'newspaper', 'magazine', 'mail', 'paper', 'envelope'], bin: 'recycling', note: 'Paper goes in the Blue Bin. Wet or heavily-soiled paper moves to the Green Bin.' },
    // Bare 'plastic'/'metal' keywords help real Open Food Facts packaging tags
    // (e.g. 'en:plastic', 'en:metal') resolve; more specific material rules
    // (plastic bag, plastic film, chip bag…) still win via longest-match.
    { id: 'plastic-bottle',       name: 'Plastic Bottle',              keywords: ['plastic bottle', 'plastic', 'water bottle', 'pet bottle', 'juice bottle', 'detergent bottle', 'cleaning bottle'], bin: 'recycling', note: 'Empty and rinse first. Caps can stay on in Toronto.' },
    { id: 'aluminum-can',         name: 'Aluminum Can',                keywords: ['aluminum can', 'aluminum', 'metal', 'tin can', 'metal can', 'canned food', 'soda can', 'soft drink can'], bin: 'recycling', note: 'Rinse cans before recycling. Cans are infinitely recyclable.' },
    { id: 'glass',                name: 'Glass Bottle & Jar',          keywords: ['glass bottle', 'glass jar', 'beer bottle', 'wine bottle', 'glass'], bin: 'recycling', note: 'Rinse and replace lids. Never put broken glass in the Blue Bin — bag it for the Black Bin.' },
    { id: 'yogurt-cup',           name: 'Plastic Yogurt Cup',          keywords: ['yogurt cup', 'plastic cup', 'plastic tub'], bin: 'recycling', note: 'Spoon out the residue — heavily food-soiled plastic belongs in the Black Bin.' },
    { id: 'milk-carton',          name: 'Milk & Juice Carton',         keywords: ['milk carton', 'juice box', 'tetra pak', 'carton'], bin: 'recycling', note: 'Empty and rinse. Fold the top flat to save space.' },
    { id: 'egg-carton',           name: 'Cardboard Egg Carton',        keywords: ['egg carton', 'cardboard carton', 'egg'], bin: 'recycling', note: 'Empty egg cartons are Blue Bin recyclable in Toronto.' },
    { id: 'coffee-cup',           name: 'Disposable Coffee Cup',       keywords: ['coffee cup', 'paper cup', 'disposable cup', 'takeout cup'], bin: 'garbage', note: 'Most paper cups are plastic-lined and go in the Black Bin in Toronto. Cardboard sleeves and clean lids can be recycled.' },
    { id: 'chip-bag',             name: 'Chip & Snack Bag',            keywords: ['chip bag', 'snack bag', 'plastic film', 'candy wrapper', 'snack'], bin: 'garbage', note: 'Multi-layer foil bags are not recyclable in Toronto — Black Bin.' },
    { id: 'styrofoam',            name: 'Styrofoam Container',         keywords: ['styrofoam', 'foam container', 'foam cup', 'takeout container', 'polystyrene'], bin: 'garbage', note: 'Expanded polystyrene goes in the Black Bin in Toronto.' },
    { id: 'plastic-bag',          name: 'Plastic Grocery Bag',         keywords: ['plastic bag', 'grocery bag', 'plastic film bag'], bin: 'garbage', note: 'Plastic bags go in the Black Bin in Toronto (they jam Blue Bin sorting machines).' },
    { id: 'plastic-cutlery',      name: 'Plastic Cutlery',             keywords: ['plastic cutlery', 'plastic fork', 'plastic spoon', 'plastic knife', 'straw'], bin: 'garbage', note: 'Plastic cutlery and straws are too small to recycle — Black Bin.' },
    { id: 'soft-plastic',         name: 'Soft Plastic Wrapper',        keywords: ['soft plastic', 'plastic wrapper', 'plastic wrap', 'wrapper'], bin: 'garbage', note: 'Soft plastic wrappers and films belong in the Black Bin in Toronto — they jam Blue Bin sorting machines.' },
    { id: 'toothpaste-tube',      name: 'Toothpaste Tube',             keywords: ['toothpaste tube', 'toothpaste', 'plastic tube', 'squeeze tube'], bin: 'garbage', note: 'Mixed-material tubes go in the Black Bin.' },
    { id: 'k-cup',                name: 'Coffee Pod (K-Cup)',          keywords: ['k-cup', 'coffee pod', 'plastic pod'], bin: 'garbage', note: 'Single-use coffee pods are Black Bin waste in Toronto.' },
    { id: 'banana-peel',          name: 'Banana Peel',                 keywords: ['banana peel', 'banana'], bin: 'compost', note: 'Fruit and vegetable scraps belong in the Green Bin.' },
    { id: 'apple-core',           name: 'Apple Core',                  keywords: ['apple core', 'apple'], bin: 'compost', note: 'Food scraps — including cores and peels — go in the Green Bin.' },
    { id: 'tea-bag',              name: 'Tea Bag',                     keywords: ['tea bag', 'tea'], bin: 'compost', note: 'Tea bags and loose leaf tea go in the Green Bin.' },
    { id: 'coffee-grounds',       name: 'Coffee Grounds & Filter',     keywords: ['coffee grounds', 'coffee filter', 'grounds'], bin: 'compost', note: 'Grounds and paper filters are Green Bin material.' },
    { id: 'napkin',               name: 'Paper Napkin & Towel',        keywords: ['napkin', 'paper napkin', 'paper towel', 'tissue', 'serviette'], bin: 'compost', note: 'Soiled paper products belong in the Green Bin.' },
    { id: 'pizza-box',            name: 'Pizza Box',                   keywords: ['greasy pizza box', 'pizza box'], bin: 'compost', note: 'Greasy pizza boxes go in the Green Bin in Toronto. Clean, grease-free parts can be recycled.' },
    { id: 'diaper',               name: 'Disposable Diaper',           keywords: ['diaper', 'disposable diaper', 'baby diaper'], bin: 'garbage', note: 'Diapers are Black Bin waste. Please empty solids into the toilet first.' },
    { id: 'battery',              name: 'Household Battery',           keywords: ['battery', 'aa battery', 'aaa battery', 'alkaline battery'], bin: 'garbage', note: 'Single-use batteries go in the Black Bin. Rechargeable batteries are hazardous — take them to a drop-off depot.' },
    { id: 'lightbulb',            name: 'Light Bulb',                  keywords: ['light bulb', 'led bulb', 'incandescent bulb'], bin: 'garbage', note: 'Burned-out LED and incandescent bulbs go in the Black Bin. Fluorescent tubes need special depot drop-off.' },
    { id: 'broken-glass',         name: 'Broken Glass',                keywords: ['broken glass', 'shattered glass', 'shards'], bin: 'garbage', note: 'Wrap broken glass in paper, bag it, and put it in the Black Bin — never the Blue Bin.' },
    { id: 'pet-waste',            name: 'Pet Waste',                   keywords: ['pet waste', 'dog poop', 'cat litter', 'animal waste'], bin: 'garbage', note: 'Pet waste is Black Bin material in Toronto (bag it first).' },
  ];

  /* ------------------------------------------------------------------ *
   * Matching
   * ------------------------------------------------------------------ */

  /**
   * Score a rule against a query string. Longer, more specific keyword
   * matches win; an exact rule-name match is a near-guarantee.
   */
  function scoreRule(rule, query) {
    var best = 0;
    var matchedBy = null;

    if (query.indexOf(rule.name.toLowerCase()) !== -1) {
      return { score: rule.name.length + 50, matchedBy: rule.name };
    }

    rule.keywords.forEach(function (kw) {
      if (query.indexOf(kw) !== -1 && kw.length > best) {
        best = kw.length;
        matchedBy = kw;
      }
    });

    return { score: best, matchedBy: matchedBy };
  }

  /** Generic per-category fallbacks used when no keyword matches. */
  var CATEGORY_FALLBACK = {
    recycling: { name: 'Recyclable Material', note: 'Clean, empty, and dry items go in the Blue Bin. When in doubt, check the Toronto Waste Wizard.' },
    compost: { name: 'Organic Material', note: 'Food scraps and soiled paper products go in the Green Bin.' },
    garbage: { name: 'Non-Recyclable Item', note: 'This item does not belong in the Blue or Green bins — Black Bin it is.' },
  };

  /** Wrap a rule with its full presentation metadata. */
  function buildResult(rule, matchedBy) {
    var meta = BIN_META[rule.bin] || BIN_META.unsure;
    return {
      id: rule.id,
      name: rule.name,
      bin: rule.bin,
      binMeta: meta,
      note: rule.note || meta.tagline,
      source: rule.source || 'Toronto Waste Wizard',
      matchedBy: matchedBy,
    };
  }

  /**
   * Score a whole dataset against a query and return the best rendered
   * match, or null when no keyword hits. Shared by resolveSortingRule
   * (full dataset) and lookupRule (a Supabase-fetched subset).
   */
  function bestMatch(dataset, query) {
    var best = null;
    var bestScore = 0;

    dataset.forEach(function (rule) {
      var s = scoreRule(rule, query);
      if (s.score > bestScore) {
        bestScore = s.score;
        best = { rule: rule, matchedBy: s.matchedBy };
      }
    });

    return best && best.matchedBy ? buildResult(best.rule, best.matchedBy) : null;
  }

  /**
   * Resolve the sorting rule for a free-text description.
   *
   * @param {Object} input
   * @param {string} input.query    Free text, e.g. "Coca-Cola Can 355 mL aluminum can"
   * @param {string} [input.category]  Coarse material hint ('recycling' | 'compost' | 'garbage')
   * @returns {Object} fully-rendered result (see buildResult)
   */
  function resolveSortingRule(input) {
    var query = String(input.query || '').toLowerCase();
    var dataset = NS.rules.dataset || [];

    var hit = bestMatch(dataset, query);
    if (hit) return hit;

    // Fallback 1: coarse category hint from the vision/product mock.
    var category = input.category;
    if (category && CATEGORY_FALLBACK[category]) {
      return buildResult({
        id: 'category-' + category,
        name: CATEGORY_FALLBACK[category].name,
        bin: category,
        note: CATEGORY_FALLBACK[category].note,
        source: 'Toronto Waste Wizard',
      }, 'category:' + category);
    }

    // Fallback 2: genuinely unknown item.
    return buildResult({
      id: 'unsure',
      name: String(input.query || 'Unknown item').trim() || 'Unknown item',
      bin: 'unsure',
      note: 'We could not match this item to a rule yet. Check the Toronto Waste Wizard, or add it to the dataset in js/rules.js.',
      source: 'Toronto Waste Wizard',
    }, null);
  }

  /* ------------------------------------------------------------------ *
   * Per-scan Supabase lookup
   * ------------------------------------------------------------------ */

  /**
   * Query the Supabase `waste_rules` table with the OFF-extracted text
   * (product name + packaging material, from BinWise.services). This is the
   * live, per-scan path: the text becomes a PostgREST `or` filter over the
   * row `name` (each word) and the `keywords` array (cast to text so ilike
   * works), so both item-named rows ('Nutella') and material-named rows
   * ('Plastic Bottle') can be found. The returned rows are scored with the
   * same keyword engine used for the local dataset.
   *
   * Returns a fully-rendered result, or null when Supabase is not
   * configured, the query fails, or nothing matches — callers then fall back
   * to resolveSortingRule() over the boot-loaded dataset (which initRules()
   * already replaced with the live rows).
   */
  async function lookupRule(queryText) {
    var cfg = NS.config && NS.config.supabase;
    if (!cfg || !cfg.url || !cfg.anonKey) return null;

    var term = String(queryText || '').trim();
    if (!term) return null;

    // Word tokens drive the name filter; the full term also runs against the
    // keywords array (cast to text, so ilike substrings work on it).
    var words = term.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(0, 4);
    if (!words.length) return null;
    var clauses = words.map(function (w) { return 'name.ilike.*' + encodeURIComponent(w) + '*'; });
    clauses.push('keywords::text.ilike.*' + encodeURIComponent(term.slice(0, 60)) + '*');

    try {
      var url =
        cfg.url.replace(/\/$/, '') +
        '/rest/v1/waste_rules?select=*&limit=20&or=(' + clauses.join(',') + ')';
      var rows = await NS.services.fetchJson(url, {
        headers: {
          apikey: cfg.anonKey,
          Authorization: 'Bearer ' + cfg.anonKey,
        },
      });
      if (!Array.isArray(rows) || !rows.length) return null;
      return bestMatch(rows.map(rowToRule), term.toLowerCase());
    } catch (err) {
      console.warn('[BinWise] Supabase rule lookup failed, using local dataset:', err.message);
      return null;
    }
  }

  /* ------------------------------------------------------------------ *
   * Data loading (local V1 dataset ⇄ live Supabase)
   * ------------------------------------------------------------------ */

  /** Map a Supabase row into the internal rule shape. */
  function rowToRule(row) {
    return {
      id: String(row.id != null ? row.id : row.name).toLowerCase().replace(/\s+/g, '-'),
      name: row.name,
      keywords: Array.isArray(row.keywords) ? row.keywords.map(String) : [],
      bin: ['recycling', 'compost', 'garbage'].indexOf(row.bin) !== -1 ? row.bin : 'unsure',
      note: row.note || '',
      source: row.source || 'Supabase (live)',
    };
  }

  /**
   * If a Supabase project is configured (window.BinWise.config.supabase),
   * pull the live rules from a `waste_rules` table. Otherwise keep the local
   * Toronto dataset. Never throws — failures fall back to local data.
   */
  async function initRules() {
    var cfg = NS.config && NS.config.supabase;
    if (!cfg || !cfg.url || !cfg.anonKey) return; // V1 mode — local dataset

    try {
      var rows = await NS.services.fetchJson(
        cfg.url + '/rest/v1/waste_rules?select=*&limit=2000',
        {
          headers: {
            apikey: cfg.anonKey,
            Authorization: 'Bearer ' + cfg.anonKey,
          },
        }
      );
      if (Array.isArray(rows) && rows.length) {
        NS.rules.dataset = rows.map(rowToRule);
        console.info('[BinWise] loaded', NS.rules.dataset.length, 'rules from Supabase');
      }
    } catch (err) {
      console.warn('[BinWise] Supabase rules unavailable, using local dataset:', err.message);
    }
  }

  NS.rules = {
    dataset: TORONTO_RULES,
    BIN_META: BIN_META,
    resolveSortingRule: resolveSortingRule,
    lookupRule: lookupRule,
    initRules: initRules,
  };
})(window);
