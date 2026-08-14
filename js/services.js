/**
 * BinWise.services — backend data layer (live APIs + offline mocks).
 *
 * This module is the ONLY place that talks to "the network".
 *
 *  - Barcode → product: queries the real Open Food Facts API (CORS-enabled,
 *    free, no key). If the request fails (offline, timeout, product not
 *    indexed) it falls back to the local mock catalog so scanning always
 *    works. Live responses set isMock: false; fallbacks set isMock: true so
 *    the UI can label data provenance honestly.
 *  - Object → label: queries the real Google Cloud Vision API (label
 *    detection) when an API key is configured (see NS.config.googleVision),
 *    and falls back to the local mock model when no key is set or the call
 *    fails. Live responses set isMock: false; fallbacks set isMock: true.
 *  - Sorting rules come from BinWise.rules (see js/rules.js for Supabase wiring).
 *
 * Public API (attached to window.BinWise.services):
 *   lookupProductByBarcode(barcode)  -> Promise<{ name, brand, query, category, source, isMock }>
 *   identifyObject(imageDataUrl)     -> Promise<{ label, confidence, query, category, source, isMock }>
 *   fetchJson(url, options)          -> raw fetch helper (used by the Supabase rules loader)
 */
(function (root) {
  'use strict';

  var NS = (root.BinWise = root.BinWise || {});

  /** Global app configuration — set this once at boot (see README). */
  NS.config = NS.config || {
    /** Example: { url: 'https://abc.supabase.co', anonKey: 'eyJ...' } — leave null for V1 mocks. */
    supabase: null,
    /**
     * Open Food Facts. `baseUrl` can point at a regional mirror
     * (e.g. 'https://ca.openfoodfacts.org'). Set enabled:false to force the
     * mock catalog always.
     */
    openFoodFacts: {
      baseUrl: 'https://world.openfoodfacts.org',
      enabled: true,
    },
    /**
     * Google vision (object recognition) — implemented with the Gemini
     * generateContent API so a text prompt can be sent alongside the image
     * (legacy LABEL_DETECTION has no prompt support). Live calls only happen
     * when `apiKey` is set; otherwise the simulated model is used. NOTE:
     * shipping a Google API key in client code is fine for a demo, but proxy
     * this call through a backend for production.
     */
    googleVision: {
      apiKey: null,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent',
      enabled: true,
    },
  };

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */

  /** Resolve after [min, max] ms to simulate network + model latency. */
  function simulateLatency(min, max) {
    var delay = min + Math.floor(Math.random() * (max - min));
    return new Promise(function (resolve) { setTimeout(resolve, delay); });
  }

  /** djb2 string hash — used to pick deterministic-but-varied mock results. */
  function hashString(str) {
    var h = 5381;
    for (var i = 0; i < str.length; i++) {
      h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    }
    return Math.abs(h);
  }

  /**
   * Generic fetch helper for a real backend. Works as-is against any
   * Supabase REST endpoint (the /rest/v1 pattern BinWise expects):
   *
   *   fetchJson(cfg.url + '/rest/v1/waste_rules?select=*', {
   *     headers: { apikey: cfg.anonKey, Authorization: 'Bearer ' + cfg.anonKey },
   *   })
   */
  async function fetchJson(url, options) {
    var res = await fetch(url, options || {});
    if (!res.ok) {
      throw new Error('Request failed (' + res.status + '): ' + res.statusText);
    }
    return res.json();
  }

  /**
   * fetch() with a hard timeout and a no-throw contract: resolves to the
   * parsed JSON on success, or null on any failure (offline, timeout, HTTP
   * error, CORS). Callers treat null as "use the mock fallback".
   */
  async function fetchWithTimeout(url, options, timeoutMs) {
    // Fast path for known-offline clients — skip the doomed network call.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs || 4000);
    try {
      var res = await fetch(url, Object.assign({ signal: controller.signal }, options || {}));
      if (!res.ok) return null;
      return await res.json();
    } catch (err) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /* ------------------------------------------------------------------ *
   * Mock product catalog (stands in for Open Food Facts)
   * ------------------------------------------------------------------ */

  /**
   * A few well-known barcodes map to fixed products so demos are reproducible;
   * everything else resolves deterministically via hash so any scanned code
   * still produces a sensible result. `keywords` feed the municipal rules
   * engine; `category` is a fallback when no keyword matches.
   */
  var MOCK_PRODUCTS = [
    { barcode: '0068820073150', name: 'Dasani Water Bottle 500 mL', brand: 'Dasani', keywords: ['plastic bottle', 'water bottle', 'pet'], category: 'recycling' },
    { barcode: '0044900003046', name: 'Coca-Cola Can 355 mL', brand: 'Coca-Cola', keywords: ['aluminum can', 'soft drink can', 'can'], category: 'recycling' },
    { barcode: '0057000017911', name: 'Kraft Dinner Original 225 g', brand: 'Kraft', keywords: ['cardboard box', 'pasta box'], category: 'recycling' },
    { barcode: '0077448158792', name: 'Yoplait Yogurt Cup 100 g', brand: 'Yoplait', keywords: ['yogurt cup', 'plastic cup'], category: 'recycling' },
    { barcode: '0028400130572', name: "Lay's Classic Potato Chips 180 g", brand: 'Lay’s', keywords: ['chip bag', 'snack bag', 'plastic film'], category: 'garbage' },
    { barcode: '0062884201054', name: 'Tim Hortons Coffee Cup 400 mL', brand: 'Tim Hortons', keywords: ['coffee cup', 'paper cup', 'disposable cup'], category: 'garbage' },
    { barcode: '00650000', name: 'Heinz Tomato Ketchup 400 mL', brand: 'Heinz', keywords: ['glass bottle', 'glass jar', 'glass'], category: 'recycling' },
    { barcode: '0058582013047', name: 'Tetley Tea Bags 72 Count', brand: 'Tetley', keywords: ['tea bag', 'tea'], category: 'compost' },
    { barcode: '0066400000286', name: 'Molson Canadian Beer Bottle 473 mL', brand: 'Molson', keywords: ['glass bottle', 'beer bottle', 'glass'], category: 'recycling' },
    { barcode: '0069000055025', name: 'Colgate Toothpaste 100 mL', brand: 'Colgate', keywords: ['toothpaste tube', 'plastic tube'], category: 'garbage' },
    { barcode: '0003100004197', name: 'Large Eggs 12 Pack', brand: 'Generic', keywords: ['egg carton', 'cardboard carton'], category: 'recycling' },
    { barcode: '0042590029430', name: 'Minute Maid Orange Juice 1.75 L', brand: 'Minute Maid', keywords: ['juice bottle', 'plastic bottle'], category: 'recycling' },
    { barcode: '0059409014135', name: 'Dunkin’ Donuts Coffee K-Cup 12 Pack', brand: 'Dunkin’', keywords: ['k-cup', 'coffee pod', 'plastic pod'], category: 'garbage' },
    { barcode: '0089860000108', name: 'Dove Bar Soap 3 Pack', brand: 'Dove', keywords: ['soap bar', 'cardboard box'], category: 'recycling' },
    { barcode: '0032980013259', name: 'Ruffles Sour Cream & Onion 235 g', brand: 'Ruffles', keywords: ['chip bag', 'snack bag'], category: 'garbage' },
    { barcode: '0013000000187', name: 'Clorox Bleach 1.89 L', brand: 'Clorox', keywords: ['plastic bottle', 'detergent bottle', 'cleaning bottle'], category: 'recycling' },
  ];

  /* ------------------------------------------------------------------ *
   * Open Food Facts (live API) with mock fallback
   * ------------------------------------------------------------------ */

  /**
   * Map a real Open Food Facts response into the app's product shape.
   * The rules engine searches `query`, so every useful text field is folded
   * in — especially packaging material tags ('en:plastic-bottle' →
   * 'plastic bottle'), which is what actually determines the right bin.
   * `searchText` is a focused subset (name + packaging materials) used to
   * query the Supabase waste_rules table (see BinWise.rules.lookupRule).
   */
  function mapOpenFoodFacts(data) {
    var product = (data && data.product) || {};
    var name =
      product.product_name ||
      product.product_name_en ||
      product.generic_name ||
      product.generic_name_en ||
      'Product ' + (data.code || '');
    var brand = product.brands || product.brand_owner || '';

    var parts = [name, brand, product.categories, product.packaging];
    var materials = [];
    (product.packaging_tags || []).forEach(function (tag) {
      var clean = String(tag)
        .replace(/^[a-z]{2}:/, '') // 'en:plastic-bottle' → 'plastic-bottle'
        .replace(/-/g, ' ')
        .replace(/aluminium/g, 'aluminum');
      parts.push(clean);
      materials.push(clean);
    });

    return {
      name: name,
      brand: brand,
      // `query` is what the rules engine searches (see js/rules.js).
      query: parts.filter(Boolean).join(' '),
      // `searchText` is the OFF-extracted product name + packaging material
      // text sent to the Supabase waste_rules query (see rules.js lookupRule).
      searchText: ([name].concat(materials)).filter(Boolean).join(' '),
      // No reliable coarse bin hint exists in OFF data; keyword matching
      // against packaging/categories does the work. Unknown → 'Not sure'.
      category: undefined,
      barcode: String(data.code || ''),
      source: 'Open Food Facts',
      isMock: false,
    };
  }

  /**
   * Live lookup against the Open Food Facts API; null on any failure.
   * Uses the v0 product endpoint (https://world.openfoodfacts.org/api/v0/
   * product/<barcode>.json) — same product shape as v2, and CORS-enabled.
   */
  async function lookupProductLive(barcode) {
    var cfg = NS.config.openFoodFacts || {};
    if (cfg.enabled === false) return null;

    var base = (cfg.baseUrl || 'https://world.openfoodfacts.org').replace(/\/$/, '');
    var url = base + '/api/v0/product/' + encodeURIComponent(barcode) + '.json';
    var data = await fetchWithTimeout(url, null, 4000);

    // status === 1 means the product exists in the database.
    if (!data || data.status !== 1 || !data.product) return null;
    return mapOpenFoodFacts(data);
  }

  /** Mock catalog lookup — the offline / not-indexed fallback. */
  async function lookupProductMock(barcode) {
    await simulateLatency(450, 1000);

    var code = String(barcode || '').trim();
    var exact = MOCK_PRODUCTS.find(function (p) { return p.barcode === code; });
    var product = exact || MOCK_PRODUCTS[hashString(code) % MOCK_PRODUCTS.length];

    return {
      name: product.name,
      brand: product.brand,
      // `query` is what the rules engine searches (name + material keywords).
      query: product.name + ' ' + product.keywords.join(' '),
      // `searchText` mirrors query for mocks (name + material keywords).
      searchText: product.name + ' ' + product.keywords.join(' '),
      category: product.category,
      barcode: code,
      source: 'Open Food Facts (simulated)',
      isMock: true,
    };
  }

  /**
   * Barcode → product. Tries the live Open Food Facts API first and falls
   * back to the mock catalog on any failure (offline, timeout, unknown code)
   * so scanning always produces a result. `isMock` tells the UI which path
   * was taken.
   */
  async function lookupProductByBarcode(barcode) {
    var code = String(barcode || '').trim();
    var live = await lookupProductLive(code);
    return live || lookupProductMock(code);
  }

  /* ------------------------------------------------------------------ *
   * Google Cloud Vision (live API) with mock fallback
   * ------------------------------------------------------------------ */

  /**
   * Curated trash items the mock "vision model" can recognize. Each entry
   * mirrors what a real label-detection response would provide: a label,
   * a confidence score, and material keywords for the rules engine.
   */
  var VISION_LABELS = [
    { label: 'Pizza Box', confidence: 0.94, keywords: ['pizza box', 'cardboard', 'greasy'], category: 'compost' },
    { label: 'Corrugated Cardboard Box', confidence: 0.97, keywords: ['cardboard box', 'cardboard', 'corrugated'], category: 'recycling' },
    { label: 'Plastic Water Bottle', confidence: 0.96, keywords: ['plastic bottle', 'water bottle', 'pet'], category: 'recycling' },
    { label: 'Aluminum Can', confidence: 0.95, keywords: ['aluminum can', 'can', 'soda can'], category: 'recycling' },
    { label: 'Banana Peel', confidence: 0.93, keywords: ['banana peel', 'banana', 'fruit'], category: 'compost' },
    { label: 'Coffee Cup', confidence: 0.92, keywords: ['coffee cup', 'paper cup', 'disposable cup'], category: 'garbage' },
    { label: 'Glass Jar', confidence: 0.95, keywords: ['glass jar', 'glass bottle', 'glass'], category: 'recycling' },
    { label: 'Plastic Yogurt Cup', confidence: 0.91, keywords: ['yogurt cup', 'plastic cup'], category: 'recycling' },
    { label: 'Styrofoam Takeout Container', confidence: 0.90, keywords: ['styrofoam', 'takeout container', 'foam'], category: 'garbage' },
    { label: 'Apple Core', confidence: 0.92, keywords: ['apple core', 'apple', 'fruit'], category: 'compost' },
    { label: 'Empty Chip Bag', confidence: 0.89, keywords: ['chip bag', 'snack bag', 'plastic film'], category: 'garbage' },
    { label: 'Cardboard Egg Carton', confidence: 0.94, keywords: ['egg carton', 'cardboard carton'], category: 'recycling' },
    { label: 'Plastic Grocery Bag', confidence: 0.90, keywords: ['plastic bag', 'grocery bag', 'film'], category: 'garbage' },
    { label: 'Glass Beer Bottle', confidence: 0.95, keywords: ['glass bottle', 'beer bottle', 'glass'], category: 'recycling' },
    { label: 'Paper Napkin', confidence: 0.88, keywords: ['napkin', 'paper napkin', 'paper towel'], category: 'compost' },
    { label: 'Tin Can', confidence: 0.93, keywords: ['tin can', 'metal can', 'canned food'], category: 'recycling' },
    { label: 'Plastic Cutlery', confidence: 0.90, keywords: ['plastic cutlery', 'plastic fork', 'plastic spoon'], category: 'garbage' },
    { label: 'Disposable Diaper', confidence: 0.91, keywords: ['diaper', 'disposable diaper', 'baby'], category: 'garbage' },
    { label: 'Milk Carton', confidence: 0.95, keywords: ['milk carton', 'carton', 'tetra pak'], category: 'recycling' },
    { label: 'Tea Bag', confidence: 0.89, keywords: ['tea bag', 'tea'], category: 'compost' },
  ];

  /** Counter so consecutive mock captures return different (but repeatable) labels. */
  var visionAttempt = 0;

  /** Exact instruction sent with every captured frame (see README). */
  var VISION_PROMPT =
    'Analyze this image and identify ONLY the generic physical packaging material. ' +
    'Ignore all brand names, logos, text, or liquids inside. ' +
    'Classify the item into one of the following exact categories: ' +
    '[Plastic Bottle, Aluminum Can, Cardboard Box, Glass Jar, Paper Cup, Styrofoam, Soft Plastic Wrapper]. ' +
    'Return only the category name, nothing else.';

  /**
   * The categories the prompt constrains the model to, each with the material
   * keywords the rules engine searches. `aliases` covers near-miss phrasings
   * the model may still emit despite the instruction.
   */
  var VISION_CATEGORIES = [
    // NOTE: aliases must be matched against the WHOLE cleaned response (never
    // as substrings) — a loose alias like 'plastic' would otherwise hijack
    // 'soft plastic wrapper' before the Soft Plastic Wrapper check runs.
    { name: 'Plastic Bottle', keywords: ['plastic bottle', 'pet bottle'], aliases: ['plasticbottle', 'plastic', 'bottle'] },
    { name: 'Aluminum Can', keywords: ['aluminum can'], aliases: ['aluminium can', 'aluminumcan', 'can'] },
    { name: 'Cardboard Box', keywords: ['cardboard box', 'cardboard'], aliases: ['cardboardbox', 'cardboard', 'box'] },
    { name: 'Glass Jar', keywords: ['glass jar', 'glass bottle'], aliases: ['glassjar', 'glass'] },
    { name: 'Paper Cup', keywords: ['paper cup', 'coffee cup'], aliases: ['papercup', 'cup'] },
    { name: 'Styrofoam', keywords: ['styrofoam'], aliases: ['foam', 'polystyrene', 'expanded'] },
    { name: 'Soft Plastic Wrapper', keywords: ['soft plastic', 'plastic film', 'plastic wrapper'], aliases: ['softplasticwrapper', 'soft plastic', 'wrapper', 'plastic wrap'] },
  ];

  /**
   * Clean a model response: strip punctuation, collapse whitespace, and map
   * it onto the canonical category list (case-insensitive). Falls back to the
   * cleaned text, title-cased, when nothing canonical matches.
   */
  function cleanVisionLabel(raw) {
    var text = String(raw || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ') // strip punctuation
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    for (var i = 0; i < VISION_CATEGORIES.length; i++) {
      var cat = VISION_CATEGORIES[i];
      // Exact category name, or contained in a longer response
      // ('The material is a plastic bottle' → 'Plastic Bottle').
      if (text === cat.name.toLowerCase() || text.indexOf(cat.name.toLowerCase()) !== -1) {
        return cat.name;
      }
      // Aliases only match the whole response (see VISION_CATEGORIES note).
      for (var j = 0; j < cat.aliases.length; j++) {
        if (text === cat.aliases[j]) {
          return cat.name;
        }
      }
    }

    // Best effort: return the cleaned text, title-cased.
    return text.replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }

  /** Look up the canonical category entry for a cleaned label (if any). */
  function categoryFor(label) {
    for (var i = 0; i < VISION_CATEGORIES.length; i++) {
      if (VISION_CATEGORIES[i].name === label) return VISION_CATEGORIES[i];
    }
    return null;
  }

  /**
   * Live object recognition: Gemini generateContent with the captured frame
   * and the VISION_PROMPT instruction. Returns the app's vision shape, or
   * null on any failure so the caller falls back to the mock.
   */
  async function identifyObjectLive(imageDataUrl) {
    var cfg = NS.config.googleVision || {};
    if (cfg.enabled === false || !cfg.apiKey) return null;

    var content = String(imageDataUrl || '').replace(/^data:image\/[a-z0-9.+-]+;base64,/, '');

    var data = await fetchWithTimeout(
      cfg.baseUrl || 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': cfg.apiKey,
        },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: VISION_PROMPT },
              { inline_data: { mime_type: 'image/jpeg', data: content } },
            ],
          }],
        }),
      },
      6000
    );

    var parts = data && data.candidates && data.candidates[0] &&
      data.candidates[0].content && data.candidates[0].content.parts;
    if (!parts || !parts.length) return null;

    var raw = '';
    parts.forEach(function (p) { if (p && typeof p.text === 'string') raw += p.text; });
    raw = raw.trim();
    if (!raw) return null;

    var label = cleanVisionLabel(raw);
    var cat = categoryFor(label);

    return {
      label: label,
      confidence: undefined, // Gemini returns no score; the UI omits it
      query: (label + ' ' + (cat ? cat.keywords.join(' ') : '')).trim(),
      category: undefined, // label + keywords drive the rules match
      source: 'Google Cloud Vision',
      isMock: false,
    };
  }

  /** Mock label detection — the offline / no-key fallback. */
  async function identifyObjectMock(imageDataUrl) {
    await simulateLatency(700, 1500);

    // Deterministic pick: same image size + attempt order → same label.
    var seed = hashString(String((imageDataUrl || '').length) + ':' + visionAttempt);
    visionAttempt += 1;
    var hit = VISION_LABELS[seed % VISION_LABELS.length];

    return {
      label: hit.label,
      confidence: hit.confidence,
      query: hit.label + ' ' + hit.keywords.join(' '),
      category: hit.category,
      source: 'Google Cloud Vision (simulated)',
      isMock: true,
    };
  }

  /**
   * Object → label: live Google Cloud Vision when an API key is configured,
   * otherwise the simulated model. Any live failure falls back to the mock.
   */
  async function identifyObject(imageDataUrl) {
    var live = await identifyObjectLive(imageDataUrl);
    return live || identifyObjectMock(imageDataUrl);
  }

  NS.services = {
    lookupProductByBarcode: lookupProductByBarcode,
    identifyObject: identifyObject,
    fetchJson: fetchJson,
  };
})(window);
