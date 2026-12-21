/**
 * BERVIS Doklady → FLOWii  (Google Apps Script)
 *
 * Celý server aplikácie: rozpozná doklad (Google Gemini, voliteľne Claude), zapíše výdavok do FLOWii,
 * fotku uloží do Google Drive (Doklady/rok/mesiac/zákazka) a vedie históriu v tabuľke.
 * Heslá a kľúče sa zadávajú v aplikácii (⚙️ Nastavenia) a ukladajú sa do
 * vlastností skriptu vo vašom Google účte. V tomto kóde nie sú žiadne heslá.
 */

var MODEL = 'claude-opus-5-5';
var ROOT_FOLDER = 'Doklady';
var CATEGORIES = { material: 'Materiál', rezia: 'Réžia', mzdy: 'Mzdy' };
var SECRET_FIELDS = ['flowiiApiKey', 'flowiiPassword', 'geminiApiKey', 'anthropicApiKey', 'appPin'];
var PLAIN_FIELDS = ['flowiiUser', 'flowiiCompanyId', 'geminiModel', 'rules', 'categoryMap', 'carMap', 'invoiceMode'];
var GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
var FLOWII_BASE = 'https://api.flowii.com';
var JSONAPI = 'application/vnd.api+json';

// ---------------------------------------------------------------- vstupy

/** Webová stránka aplikácie (mobil aj hromadné nahratie). */
function doGet(e) {
  var page = (e && e.parameter && e.parameter.page) === 'hromadne' ? 'Hromadne' : 'Index';
  var t = HtmlService.createTemplateFromFile(page);
  t.appUrl = ScriptApp.getService().getUrl();
  return t.evaluate()
    .setTitle(page === 'Hromadne' ? 'Doklady · hromadné nahratie' : 'BERVIS Doklady')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setFaviconUrl('https://www.bervis.sk/favicon.ico');
}

/** API pre stránku hostenú mimo Google (fetch POST, text/plain). */
function doPost(e) {
  var out;
  try {
    var req = JSON.parse(e.postData.contents);
    out = api(req.action, req.payload || {}, req.pin || '');
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/** Volanie zo stránky servírovanej týmto skriptom (google.script.run). */
function api(action, payload, pin) {
  try {
    var handler = ACTIONS[action];
    if (!handler) return { ok: false, error: 'Neznáma akcia' };
    if (action !== 'status') {
      var p = checkPin_(pin, action === 'saveSettings' ? payload : null);
      if (p) return p;
    }
    return { ok: true, data: handler(payload || {}) };
  } catch (err) {
    console.error(action, err && err.stack || err);
    return { ok: false, error: String(err && err.message || err) };
  }
}

var ACTIONS = {
  status: function () {
    var c = cfg_();
    return {
      pinRequired: true,
      pinSet: !!c.appPin,
      flowiiReady: !!(c.flowiiApiKey && c.flowiiUser && c.flowiiPassword),
      aiReady: !!(c.geminiApiKey || c.anthropicApiKey),
      aiProvider: c.geminiApiKey ? 'Gemini' : c.anthropicApiKey ? 'Claude' : null,
    };
  },
  getSettings: function () { return publicCfg_(cfg_()); },
  saveSettings: function (body) {
    var props = PropertiesService.getScriptProperties();
    SECRET_FIELDS.concat(PLAIN_FIELDS).forEach(function (k) {
      if (!(k in body)) return;
      var v = body[k];
      if (k === 'categoryMap') { props.setProperty(k, JSON.stringify(v || {})); return; }
      v = typeof v === 'string' ? v.trim() : v;
      if (SECRET_FIELDS.indexOf(k) >= 0 && !v) return; // prázdne = nemeniť
      if (k === 'appPin') v = hashPin_(v);
      props.setProperty(k, v == null ? '' : String(v));
    });
    CacheService.getScriptCache().removeAll(['flowii_token', 'flowii_lookups', 'flowii_company']);
    props.deleteProperty('geminiAutoModel');
    props.deleteProperty('expenseCatsCache');
    props.deleteProperty('flowiiUserId');
    return publicCfg_(cfg_());
  },
  test: function () {
    var f = flowii_();
    var companies = f.companies();
    var l = lookups_(true);
    var mapped = {};
    Object.keys(CATEGORIES).forEach(function (k) { mapped[k] = categoryId_(k, l.categories); });
    return { companies: companies, companyId: f.companyId(), orders: l.orders.length, categories: l.categories || [], categoriesLoaded: l.categories !== null, mapped: mapped };
  },
  testAi: function () {
    var r = ai_({ text: 'Odpovedz JSON-om: {"ok": true}.', schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' } }, required: ['ok'] }, maxTokens: 200 });
    return { ok: r.ok === true, provider: cfg_().geminiApiKey ? 'Gemini' : 'Claude', model: cfg_().geminiApiKey ? (GEMINI_USED || geminiModel_(cfg_())) : MODEL };
  },
  testDrive: function () {
    var f = rootFolder_();
    return { ok: true, url: f.getUrl() };
  },
  lookups: function (p) {
    var l = lookups_(p && p.refresh);
    return { orders: l.orders, categories: CATEGORIES, cars: (l.cars || []).map(function (x) { return { plate: x.plate, label: x.label || '' }; }) };
  },
  analyze: function (p) { return analyze_(p); },
  voice: function (p) { return voice_(p); },
  submit: function (p) { return submit_(p); },
  history: function () {
    return history_().slice(0, 100).map(function (h) {
      return { id: h.id, createdAt: h.createdAt, sentAt: h.sentAt || null, uploadedBy: h.uploadedBy || '', sentBy: h.sentBy || '', status: h.status, kind: h.kind || null, supplier: h.supplier, category: h.category, orderName: h.orderName, total: h.total, driveUrl: h.driveUrl || null };
    });
  },
};

// ---------------------------------------------------------------- nastavenia a PIN

function cfg_() {
  var p = PropertiesService.getScriptProperties().getProperties();
  var map = {};
  try { map = JSON.parse(p.categoryMap || '{}'); } catch (e) { map = {}; }
  p.categoryMap = map;
  p.rules = p.rules || '';
  return p;
}

function publicCfg_(c) {
  var out = {};
  SECRET_FIELDS.forEach(function (k) { out[k] = c[k] ? 'nastavené ••••' : ''; });
  out.flowiiUser = c.flowiiUser || '';
  out.flowiiCompanyId = c.flowiiCompanyId || '';
  out.geminiModel = c.geminiModel || '';
  out.rules = c.rules || '';
  out.carMap = c.carMap || DEFAULT_CARS;
  out.invoiceMode = c.invoiceMode || 'doklad';
  out.categoryMap = c.categoryMap || {};
  return out;
}

function hashPin_(pin) {
  var salt = PropertiesService.getScriptProperties().getProperty('pinSalt');
  if (!salt) { salt = Utilities.getUuid(); PropertiesService.getScriptProperties().setProperty('pinSalt', salt); }
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pin, Utilities.Charset.UTF_8);
  return 'sha256:' + Utilities.base64Encode(d);
}

/** Vráti null, ak je PIN v poriadku; inak chybovú odpoveď. Pri prvom spustení sa PIN dá nastaviť. */
function checkPin_(pin, settingsBody) {
  var c = cfg_();
  if (!c.appPin) {
    // Prvé spustenie: kým nie je PIN, dá sa iba nastaviť PIN (nič iné).
    if (settingsBody && settingsBody.appPin && String(settingsBody.appPin).trim().length >= 4) return null;
    return { ok: false, needSetup: true, error: 'Najprv nastavte PIN (aspoň 4 číslice).' };
  }
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('pin_fails') || 0);
  if (fails >= 8) return { ok: false, error: 'Priveľa nesprávnych pokusov. Skúste o 10 minút.' };
  if (pin && hashPin_(String(pin)) === c.appPin) return null;
  cache.put('pin_fails', String(fails + 1), 600);
  return { ok: false, needPin: true, error: 'Nesprávny PIN' };
}

// ---------------------------------------------------------------- FLOWii

function flowii_() {
  var c = cfg_();
  if (!c.flowiiApiKey || !c.flowiiUser || !c.flowiiPassword) throw new Error('FLOWii nie je nastavené. Otvorte ⚙️ Nastavenia.');
  var cache = CacheService.getScriptCache();

  function token(force) {
    var t = !force && cache.get('flowii_token');
    if (t) return t;
    var res = UrlFetchApp.fetch(FLOWII_BASE + '/token', {
      method: 'post',
      headers: { 'Api-Key': c.flowiiApiKey },
      payload: { grant_type: 'password', username: c.flowiiUser, password: c.flowiiPassword },
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() >= 300) throw new Error('Prihlásenie do FLOWii zlyhalo (' + res.getResponseCode() + '). Skontrolujte API kľúč, e-mail a heslo.');
    var d = JSON.parse(res.getContentText());
    var ttl = Math.max(30, Math.min(21600, Number(d.expires_in || 300) - 30));
    cache.put('flowii_token', d.access_token, ttl);
    return d.access_token;
  }

  function request(method, path, opt) {
    opt = opt || {};
    var needsCompany = opt.needsCompany !== false;
    var q = opt.query || {};
    if (needsCompany) q.companyId = companyId();
    var qs = Object.keys(q).filter(function (k) { return q[k] !== null && q[k] !== undefined; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(q[k]); }).join('&');
    var url = FLOWII_BASE + path + (qs ? '?' + qs : '');
    for (var attempt = 0; attempt < 2; attempt++) {
      var params = {
        method: method.toLowerCase(),
        headers: { 'Api-Key': c.flowiiApiKey, Authorization: 'Bearer ' + token(attempt > 0), Accept: JSONAPI },
        muteHttpExceptions: true,
      };
      if (opt.body) { params.contentType = JSONAPI; params.payload = JSON.stringify(opt.body); }
      var res = UrlFetchApp.fetch(url, params);
      var code = res.getResponseCode();
      if (code === 401 && attempt === 0) continue;
      var text = res.getContentText();
      if (code >= 300) {
        var e = new Error('FLOWii ' + method + ' ' + path + ' vrátil chybu ' + code + (text ? ': ' + text.slice(0, 300) : ''));
        e.status = code;
        throw e;
      }
      return text ? JSON.parse(text) : null;
    }
  }

  function companies() {
    var r = request('GET', '/companies', { needsCompany: false });
    return ((r && r.data) || []).map(function (x) {
      var a = x.attributes || {};
      return { id: Number(x.id), name: a.name || a['company-name'] || ('Firma ' + x.id) };
    });
  }

  function companyId() {
    if (c.flowiiCompanyId) return Number(c.flowiiCompanyId);
    var cached = cache.get('flowii_company');
    if (cached) return Number(cached);
    var list = companies();
    if (!list.length) throw new Error('Účet nemá prístup k žiadnej firme vo FLOWii');
    cache.put('flowii_company', String(list[0].id), 21600);
    return list[0].id;
  }

  function listAll(path, query) {
    var data = [], included = [];
    for (var page = 0; page < 20; page++) {
      var q = {}; Object.keys(query || {}).forEach(function (k) { q[k] = query[k]; });
      q['page[number]'] = page;
      var r = request('GET', path, { query: q });
      var d = (r && r.data) || [];
      data = data.concat(d);
      included = included.concat((r && r.included) || []);
      if (!d.length || !(r.links && r.links.next)) break;
    }
    return { data: data, included: included };
  }

  function orders() {
    var all = listAll('/orders', {});
    function inc(type, id) {
      for (var i = 0; i < all.included.length; i++) if (all.included[i].type === type && String(all.included[i].id) === String(id)) return all.included[i];
      return null;
    }
    return all.data.map(function (o) {
      var rel = o.relationships || {};
      var st = rel.state && rel.state.data ? inc('order-state', rel.state.data.id) : null;
      var pa = rel.partner && rel.partner.data ? inc('partner', rel.partner.data.id) : null;
      return {
        id: String(o.id),
        name: (o.attributes && o.attributes.name) || ('Zákazka ' + o.id),
        partner: pa && pa.attributes ? pa.attributes.name || null : null,
        state: st && st.attributes ? st.attributes.name || null : null,
        stateType: st && st.attributes && st.attributes.type != null ? st.attributes.type : null,
      };
    }).filter(function (o) { return o.stateType !== 4; }); // 4 = zrušená
  }

  // FLOWii nemá zdokumentovaný zoznam kategórií výdavkov. Skúsime /cashflowcategories,
  // inak kategórie vyčítame z existujúcich výdavkov (detail výdavku obsahuje názov kategórie).
  function expenseCategories() {
    var tries = [{ type: 2 }, {}];
    for (var i = 0; i < tries.length; i++) {
      try {
        var r = request('GET', '/cashflowcategories', { query: tries[i] });
        var list = ((r && r.data) || []).map(function (x) {
          var a = x.attributes || {};
          return { id: String(x.id), name: a.name || ('Kategória ' + x.id), type: a.type != null ? a.type : null };
        }).filter(function (x) { return x.type === null || x.type === 2; });
        if (list.length) return list;
      } catch (e) {}
    }
    try { return categoriesFromExpenses(); } catch (e) { console.error('categoriesFromExpenses', e && e.stack || e); return null; }
  }

  function categoriesFromExpenses() {
    var props = PropertiesService.getScriptProperties();
    var cached = props.getProperty('expenseCatsCache');
    if (cached) { try { var cc = JSON.parse(cached); if (cc.t > Date.now() - 30 * 24 * 3600 * 1000 && cc.list.length && cc.subs) return cc.list; } catch (e) {} }
    var ids = [];
    for (var page = 0; page < 2 && ids.length < 40; page++) {
      var r = request('GET', '/cashflow', { query: { 'filter[type]': 2, 'page[number]': page } });
      var data = (r && r.data) || [];
      data.forEach(function (x) { if (String((x.attributes || {}).type) === '2') ids.push(String(x.id)); });
      if (!data.length) break;
    }
    ids = ids.slice(0, 40);
    var cid = companyId();
    var reqs = ids.map(function (id) {
      return { url: FLOWII_BASE + '/cashflow/' + id + '?companyId=' + cid, method: 'get', muteHttpExceptions: true,
        headers: { 'Api-Key': c.flowiiApiKey, Authorization: 'Bearer ' + token(false), Accept: JSONAPI } };
    });
    var seen = {}, list = [], subs = [];
    var responses = [];
    for (var b = 0; b < reqs.length; b += 50) responses = responses.concat(UrlFetchApp.fetchAll(reqs.slice(b, b + 50)));
    responses.forEach(function (res) {
      if (res.getResponseCode() >= 300) return;
      var j = JSON.parse(res.getContentText() || '{}');
      var catId = (((j.data || {}).relationships || {}).category || {}).data;
      (j.included || []).forEach(function (inc) {
        if (inc.type !== 'cash-flow-category' || seen[inc.id]) return;
        seen[inc.id] = true;
        // podkategórie (napr. EČV auta pri RÉŽII) si odložíme zvlášť
        if (inc.relationships && inc.relationships.parent && inc.relationships.parent.data) {
          subs.push({ id: String(inc.id), name: (inc.attributes || {}).name || '', parentId: String(inc.relationships.parent.data.id) });
          return;
        }
        list.push({ id: String(inc.id), name: (inc.attributes || {}).name || ('Kategória ' + inc.id), type: 2 });
      });
    });
    list.sort(function (a, b) { return a.name.localeCompare(b.name, 'sk'); });
    subs.sort(function (a, b) { return a.name.localeCompare(b.name, 'sk'); });
    if (list.length) props.setProperty('expenseCatsCache', JSON.stringify({ t: Date.now(), list: list, subs: subs }));
    return list.length ? list : null;
  }

  function currencyId(code) {
    try {
      var r = request('GET', '/currencies', { needsCompany: false });
      var list = (r && r.data) || [];
      for (var i = 0; i < list.length; i++) if (String((list[i].attributes || {})['alpha-code'] || '').toUpperCase() === code) return String(list[i].id);
    } catch (e) {}
    return null;
  }

  function createExpense(x) {
    var cid = companyId();
    var attributes = {
      'company-id': cid,
      type: 2,
      'created-date': x.date ? x.date + 'T00:00:00' : undefined,
      'payment-date': x.paid && (x.paymentDate || x.date) ? (x.paymentDate || x.date) + 'T00:00:00' : undefined,
      'due-date': !x.paid && x.dueDate ? x.dueDate + 'T00:00:00' : undefined,
      amount: x.amount != null ? x.amount : undefined,
      'taxed-amount': x.taxedAmount != null ? x.taxedAmount : undefined,
      'vat-rate': x.vatRate != null ? x.vatRate : undefined,
      purpose: x.purpose,
      note: x.note,
    };
    Object.keys(attributes).forEach(function (k) { if (attributes[k] === undefined) delete attributes[k]; });
    // zosúladiť sumu bez DPH so sumou s DPH (na cent), ak sa dá
    if (attributes.amount != null && attributes['taxed-amount'] != null && attributes['vat-rate'] != null) {
      var k1 = 1 + Number(attributes['vat-rate']) / 100, tx = Math.round(Number(attributes['taxed-amount']) * 100);
      var b0 = Math.round(Number(attributes['taxed-amount']) / k1 * 100);
      for (var dlt = 0; dlt <= 3; dlt++) {
        var hitB = [b0 + dlt, b0 - dlt].filter(function (b) { return Math.round(b * k1) === tx; })[0];
        if (hitB != null) { attributes.amount = hitB / 100; break; }
      }
    }
    var relationships = {};
    if (x.currencyId) relationships.currency = { data: { type: 'currency', id: String(x.currencyId) } };
    if (x.categoryId) relationships.category = { data: { type: 'cash-flow-category', id: String(x.categoryId) } };
    if (x.partnerId) relationships.partner = { data: { type: 'partner', id: String(x.partnerId) } };
    // bez firmy (company-data) sa výdavok vo FLOWii pri filtri na BERVIS s.r.o. nezobrazí
    var cdE = x.companyDataId || (function () { try { return companyDataId(); } catch (e) { return null; } })();
    if (cdE) relationships['company-data'] = { data: { type: 'company-data', id: String(cdE) } };
    if (x.orderId) relationships['order-allocations'] = { data: [{ type: 'order-allocation', attributes: { proportion: 100 }, relationships: { order: { data: { type: 'order', id: String(x.orderId) } } } }] };
    if (x.invoiceId) relationships.invoice = { data: { type: 'invoice', id: Number(x.invoiceId) } };
    // FLOWii odmietne sumy, ak bez DPH × sadzba nesedí na cent s DPH → skúsime ďalšie kombinácie
    var variants = [['amount', 'taxed-amount', 'vat-rate'], ['taxed-amount', 'vat-rate'], ['amount', 'vat-rate'], ['taxed-amount'], ['amount']];
    var lastErr = null;
    for (var vi = 0; vi < variants.length; vi++) {
      var a2 = {};
      Object.keys(attributes).forEach(function (k) { if (['amount', 'taxed-amount', 'vat-rate'].indexOf(k) < 0 || variants[vi].indexOf(k) >= 0) a2[k] = attributes[k]; });
      if (vi > 0 && !variants[vi].some(function (k) { return k in attributes; })) continue;
      try {
        var r = request('POST', '/cashflow', { body: { data: { type: 'cash-flow', attributes: a2, relationships: relationships } } });
        return r && r.data && r.data.id ? String(r.data.id) : null;
      } catch (e) {
        lastErr = e;
        if (e.status !== 400 || !/Amount|VatRate/i.test(e.message)) throw e;
      }
    }
    throw lastErr;
  }


  // ---- Prijatá faktúra (documents type 7)
  function companyDataId() {
    var c2 = cfg_();
    if (c2.flowiiCompanyDataId) return c2.flowiiCompanyDataId;
    var r = request('GET', '/companydata');
    var list = (r && r.data) || [];
    var pick = list.filter(function (x) { return /bervis/i.test((x.attributes || {}).name || ''); })[0] || list[0];
    if (!pick) return null;
    PropertiesService.getScriptProperties().setProperty('flowiiCompanyDataId', String(pick.id));
    return String(pick.id);
  }

  function selfUserId() {
    var props = PropertiesService.getScriptProperties();
    var u = props.getProperty('flowiiUserId');
    if (u) return u;
    var r = request('GET', '/users/self');
    u = r && r.data && r.data.id ? String(r.data.id) : null;
    if (u) props.setProperty('flowiiUserId', u);
    return u;
  }

  function unitId(name) {
    var props = PropertiesService.getScriptProperties();
    var map = null;
    try { map = JSON.parse(props.getProperty('flowiiUnits') || 'null'); } catch (e) {}
    if (!map) {
      map = {};
      try {
        var r = request('GET', '/units');
        ((r && r.data) || []).forEach(function (x) { map[norm_((x.attributes || {}).name).replace(/[^a-z0-9]/g, '')] = String(x.id); });
      } catch (e) {}
      props.setProperty('flowiiUnits', JSON.stringify(map));
    }
    var k = norm_(name || 'ks').replace(/[^a-z0-9]/g, '');
    var alias = { m2: ['m2', 'mm2', 'm'], ks: ['ks', 'kus', 'kusy', 'pc', 'pcs'], bal: ['bal', 'balenie'], hod: ['hod', 'h', 'hodina'], kg: ['kg'], l: ['l', 'liter'] };
    if (map[k]) return map[k];
    for (var a in alias) if (alias[a].indexOf(k) >= 0) { for (var i = 0; i < alias[a].length; i++) if (map[alias[a][i]]) return map[alias[a][i]]; }
    return map.ks || map.kus || Object.keys(map).map(function (x) { return map[x]; })[0] || null;
  }

  function documentSubCategories() {
    var r = request('GET', '/documentcategories', { query: { documentType: 7 } });
    return ((r && r.data) || []).filter(function (x) { return x.relationships && x.relationships.parent && x.relationships.parent.data; })
      .map(function (x) { return { id: String(x.id), name: (x.attributes || {}).name || '', parentId: String(x.relationships.parent.data.id) }; });
  }

  function documentCategories() {
    var r = request('GET', '/documentcategories', { query: { documentType: 7 } });
    return ((r && r.data) || []).filter(function (x) { return !(x.relationships && x.relationships.parent && x.relationships.parent.data); })
      .map(function (x) { return { id: String(x.id), name: (x.attributes || {}).name || '' }; });
  }

  function numberingSequence(cdId) {
    try {
      var r = request('GET', '/numberingsequences/documents', { query: { documentType: 7, companyDataId: cdId } });
      var d = (r && r.data) || [];
      return d.length ? String(d[0].id) : null;
    } catch (e) { return null; }
  }

  function findPartner(ico, name) {
    var tries = [ico, name].filter(Boolean);
    for (var i = 0; i < tries.length; i++) {
      var r = request('GET', '/partners', { query: { 'filter[search-text]': tries[i], 'page[number]': 0 } });
      var d = (r && r.data) || [];
      if (d.length === 1 || (d.length && i === 0)) return String(d[0].id);
      var nn = norm_(name).replace(/[^a-z0-9]/g, '');
      for (var j = 0; j < d.length; j++) if (norm_((d[j].attributes || {}).name).replace(/[^a-z0-9]/g, '') === nn) return String(d[j].id);
    }
    return null;
  }

  function createPartner(x) {
    var attrs = { name: x.name, type: 1 };
    if (x.ico) attrs.ico = x.ico;
    if (x.dic) attrs.dic = x.dic;
    if (x.icDph) attrs['ic-dph'] = x.icDph;
    var r = request('POST', '/partners', { body: { data: { type: 'partner', attributes: attrs } } });
    return r && r.data && r.data.id ? String(r.data.id) : null;
  }

  function partnerInvoices(partnerId) {
    try {
      var r = request('GET', '/partners/' + partnerId + '/documents', { query: { 'page[number]': 0 } });
      return ((r && r.data) || []).filter(function (x) { return String((x.attributes || {}).type) === '7'; }).map(function (x) { return x.attributes || {}; });
    } catch (e) { return []; }
  }

  function createInvoice(x) {
    var day = function (d) { return d ? d + 'T00:00:00' : undefined; };
    var attributes = {
      type: 7,
      'issue-date': day(x.issueDate), 'delivery-date': day(x.deliveryDate || x.issueDate), maturity: day(x.dueDate || x.issueDate),
      'variable-symbol': x.variableSymbol || undefined,
    };
    Object.keys(attributes).forEach(function (k) { if (attributes[k] === undefined) delete attributes[k]; });
    var rel = {};
    if (x.currencyId) rel.currency = { data: { type: 'currency', id: String(x.currencyId) } };
    if (x.userId) rel.user = { data: { type: 'user', id: String(x.userId) } };
    if (x.companyDataId) rel['company-data'] = { data: { type: 'company-data', id: String(x.companyDataId) } };
    if (x.numberingId) rel['numbering-sequence'] = { data: { type: 'numbering-sequence', id: String(x.numberingId) } };
    if (x.partnerId) rel.partner = { data: { type: 'partner', id: String(x.partnerId) } };
    if (x.categoryId) rel.category = { data: { type: 'document-category', id: String(x.categoryId) } };
    var lines = (x.items && x.items.length) ? x.items : [{ name: x.itemName, quantity: 1, unit: 'ks', unitPrice: x.amount, priceWithVat: x.priceWithVat, vatRate: x.vatRate }];
    rel.items = { data: lines.map(function (it) {
      var item = { type: 'item', attributes: { name: String(it.name || 'Položka').slice(0, 250), quantity: Number(it.quantity) || 1, 'unit-price': Number(it.unitPrice) || 0, 'unit-price-type': it.priceWithVat ? 0 : 1, 'vat-rate': it.vatRate != null ? Number(it.vatRate) : 23 } };
      var uid = unitId(it.unit);
      if (uid) item.relationships = { 'unit-of-measure': { data: { type: 'unit-of-measure', id: uid } } };
      return item;
    }) };
    if (x.orderId) rel['order-allocations'] = { data: [{ type: 'order-allocation', attributes: { proportion: 100 }, relationships: { order: { data: { type: 'order', id: String(x.orderId) } } } }] };
    if (x.serialNr) attributes['serial-nr'] = String(x.serialNr).slice(0, 40);
    var r;
    try {
      r = request('POST', '/documents', { body: { data: { type: 'document', attributes: attributes, relationships: rel } } });
    } catch (e) {
      if (!attributes['serial-nr'] || e.status !== 400 || !/serial/i.test(e.message)) throw e;
      delete attributes['serial-nr'];
      r = request('POST', '/documents', { body: { data: { type: 'document', attributes: attributes, relationships: rel } } });
    }
    return { id: r && r.data && r.data.id ? String(r.data.id) : null, serial: r && r.data && r.data.attributes ? r.data.attributes['serial-nr'] : null };
  }

  return { request: request, companies: companies, companyId: companyId, orders: orders, expenseCategories: expenseCategories, currencyId: currencyId, createExpense: createExpense,
    companyDataId: companyDataId, selfUserId: selfUserId, unitId: unitId, documentCategories: documentCategories, documentSubCategories: documentSubCategories, numberingSequence: numberingSequence, findPartner: findPartner, createPartner: createPartner, partnerInvoices: partnerInvoices, createInvoice: createInvoice };
}

function lookups_(force) {
  var cache = CacheService.getScriptCache();
  if (!force) {
    var hit = cache.get('flowii_lookups');
    if (hit) { var parsed = JSON.parse(hit); if (parsed.cars) return parsed; }
  }
  var c = cfg_();
  if (!c.flowiiApiKey || !c.flowiiUser || !c.flowiiPassword) return { orders: [], categories: [], currencyId: null };
  var f = flowii_();
  var l = { orders: f.orders(), categories: f.expenseCategories(), currencyId: f.currencyId('EUR') };
  l.cars = cars_(l.categories);
  var s = JSON.stringify(l);
  if (s.length < 95000) cache.put('flowii_lookups', s, 300);
  return l;
}

/** Firemné autá = podkategórie RÉŽIE vo FLOWii (EČV). Ručne sa dajú doplniť v Nastaveniach riadkami „EČV“ alebo „EČV=ID podkategórie“. */
var DEFAULT_CARS = 'AA610XR Toyota Proace City Verso\nAA054TI Toyota Proace MAX = 487406\nAA062TI Toyota Corolla = 487404';

function cars_(categories) {
  var c = cfg_(), out = [], seen = {};
  var subs = [];
  try { subs = (JSON.parse(PropertiesService.getScriptProperties().getProperty('expenseCatsCache') || '{}').subs) || []; } catch (e) {}
  var rezId = categoryId_('rezia', categories);
  var key = function (x) { return norm_(x).replace(/[^a-z0-9]/g, ''); };
  String(c.carMap || DEFAULT_CARS).split(/[\n;]+/).forEach(function (line) {
    var parts = line.split('='), left = (parts[0] || '').trim().split(/\s+/), plate = left.shift() || '', label = left.join(' '), id = (parts[1] || '').trim();
    if (!plate || seen[key(plate)]) return;
    if (!id) subs.forEach(function (sc) { if (!id && key(sc.name).indexOf(key(plate)) >= 0) id = sc.id; });
    seen[key(plate)] = true; out.push({ plate: plate.toUpperCase(), label: label, id: id || null });
  });
  subs.forEach(function (sc) {
    if (rezId && sc.parentId !== String(rezId)) return;
    var plate = (String(sc.name).match(/[A-Z]{2}\s?\d{3}\s?[A-Z]{2}/i) || [sc.name])[0].replace(/\s/g, '').toUpperCase();
    if (seen[key(plate)]) return;
    seen[key(plate)] = true; out.push({ plate: plate, label: '', id: sc.id });
  });
  return out;
}

function car_(l, plate) {
  if (!plate) return null;
  var k = norm_(plate).replace(/[^a-z0-9]/g, '');
  var hit = null;
  (l.cars || []).forEach(function (x) { if (!hit && norm_(x.plate).replace(/[^a-z0-9]/g, '') === k) hit = x; });
  return hit || { plate: String(plate).toUpperCase(), label: '', id: null };
}

/** Podkategória prijatej faktúry pre auto (podľa EČV v názve), inak null. */
function docCarCategoryId_(plate, f) {
  var props = PropertiesService.getScriptProperties();
  var map = {};
  try { map = JSON.parse(props.getProperty('docCarMap') || '{}'); } catch (e) {}
  var k = norm_(plate).replace(/[^a-z0-9]/g, '');
  if (map[k]) return map[k];
  var hit = null;
  f.documentSubCategories().forEach(function (x) { if (!hit && norm_(x.name).replace(/[^a-z0-9]/g, '').indexOf(k) >= 0) hit = x.id; });
  if (hit) { map[k] = hit; props.setProperty('docCarMap', JSON.stringify(map)); }
  return hit;
}

function norm_(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }

/** Položky faktúry z rozpoznania; ak nesedia so súčtom, použije sa jedna súhrnná položka. */
function invoiceItems_(d, total, base) {
  var items = (d.items || []).filter(function (it) { return it && it.name && it.unit_price != null; }).map(function (it) {
    return { name: it.name, quantity: Number(it.quantity) || 1, unit: it.unit || 'ks', unitPrice: Math.round(Number(it.unit_price) * 10000) / 10000, vatRate: it.vat_rate != null ? Number(it.vat_rate) : (d.main_vat_rate != null ? Number(d.main_vat_rate) : 23), priceWithVat: false };
  });
  if (!items.length) return null;
  var sumBase = 0, sumTotal = 0;
  items.forEach(function (it) { var b = it.quantity * it.unitPrice; sumBase += b; sumTotal += b * (1 + it.vatRate / 100); });
  var ref = total != null ? total : null;
  if (ref != null && Math.abs(sumTotal - ref) > Math.max(0.05, ref * 0.002)) {
    var diff = Math.round((ref - sumTotal) * 100) / 100;
    if (Math.abs(diff) <= Math.max(1, ref * 0.01)) {
      items.push({ name: 'Zaokrúhlenie', quantity: 1, unit: 'ks', unitPrice: diff, vatRate: 0, priceWithVat: true });
    } else {
      return null; // položky nesedia so sumou faktúry – radšej jedna súhrnná položka so správnou sumou
    }
  }
  return items;
}

function docCategoryId_(key, f) {
  var props = PropertiesService.getScriptProperties();
  var map = {};
  try { map = JSON.parse(props.getProperty('docCategoryMap') || '{}'); } catch (e) {}
  if (map[key]) return map[key];
  var pattern = { material: /materi/, rezia: /rezi/, mzdy: /mzd|vypla/ }[key];
  var list = f.documentCategories();
  list.forEach(function (c) {
    ['material', 'rezia', 'mzdy'].forEach(function (k) { var pt = { material: /materi/, rezia: /rezi/, mzdy: /mzd|vypla/ }[k]; if (!map[k] && pt.test(norm_(c.name))) map[k] = c.id; });
  });
  props.setProperty('docCategoryMap', JSON.stringify(map));
  return map[key] || null;
}

function categoryId_(key, categories) {
  var c = cfg_();
  if (c.categoryMap && c.categoryMap[key]) return c.categoryMap[key];
  var pattern = { material: /materi/, rezia: /rezi/, mzdy: /mzd|vypla/ }[key];
  var list = categories || [];
  for (var i = 0; i < list.length; i++) if (pattern && pattern.test(norm_(list[i].name))) return list[i].id;
  return null;
}

// ---------------------------------------------------------------- Claude

/** Spoločné volanie AI: req = { system, text, file: { mediaType, data } | null, schema, maxTokens }. */
function ai_(req) {
  var c = cfg_();
  if (c.geminiApiKey) return gemini_(req, c);
  if (c.anthropicApiKey) return claude_(req, c);
  throw new Error('Chýba kľúč k rozpoznávaniu (Gemini) v Nastaveniach.');
}

// ---- Google Gemini (bezplatný limit v Google AI Studio)

/** Zoznam modelov na skúšanie: z Nastavení, inak „flash“ modely, ktoré kľúč ponúka (najnovší prvý). */
function geminiModels_(c) {
  if (c.geminiModel) return [c.geminiModel.replace(/^models\//, '')];
  var props = PropertiesService.getScriptProperties();
  var saved = props.getProperty('geminiAutoModel');
  if (saved && saved.charAt(0) === '[' && saved.indexOf('lite') > 0) { try { return JSON.parse(saved); } catch (e) {} }
  var res = UrlFetchApp.fetch(GEMINI_BASE + '/models?pageSize=200', { headers: { 'x-goog-api-key': c.geminiApiKey }, muteHttpExceptions: true });
  if (res.getResponseCode() >= 300) throw new Error('Gemini kľúč nefunguje (' + res.getResponseCode() + '). Skontrolujte ho v Nastaveniach.');
  var all = (JSON.parse(res.getContentText()).models || []).filter(function (m) {
    return (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0;
  }).map(function (m) {
    var n = m.name.replace(/^models\//, '');
    var v = (n.match(/gemini-(\d+(?:\.\d+)?)/) || [0, '0'])[1];
    return { name: n, v: Number(v), preview: /preview/.test(n) ? 1 : 0, lite: /lite/.test(n) ? 1 : 0, len: n.length };
  }).filter(function (m) { return m.v > 0 && /flash/.test(m.name) && !/tts|live|image|audio|transcribe|embed|thinking|exp|omni|robotics|computer/.test(m.name); });
  if (!all.length) throw new Error('Gemini nenašiel vhodný model. Zadajte názov modelu v Nastaveniach.');
  // Bezplatný limit: „lite“ modely odpovedajú spoľahlivo, plné flash modely bývajú preťažené (503) alebo dlho visia.
  all.sort(function (a, b) { return b.lite - a.lite || a.preview - b.preview || b.v - a.v || a.len - b.len; });
  var list = all.slice(0, 4).map(function (m) { return m.name; });
  props.setProperty('geminiAutoModel', JSON.stringify(list));
  return list;
}
function geminiModel_(c) { return geminiModels_(c)[0]; }

var GEMINI_USED = null;
function gemini_(req, c) {
  var models = geminiModels_(c);
  var lastErr, start = Date.now();
  for (var m = 0; m < models.length && Date.now() - start < 60000; m++) {
    for (var attempt = 0; attempt < 2; attempt++) {
      try { var out = geminiCall_(req, c, models[m]); GEMINI_USED = models[m]; return out; } catch (e) {
        lastErr = e;
        if (!e.busy) throw e;
        if (attempt === 0) Utilities.sleep(1500);
      }
    }
  }
  throw new Error('Google Gemini je momentálne preťažený. Skúste o chvíľu znova. (' + (lastErr && lastErr.message || '') + ')');
}

function geminiCall_(req, c, model) {
  var parts = [];
  if (req.file) parts.push({ inlineData: { mimeType: req.file.mediaType, data: req.file.data } });
  parts.push({ text: req.text });
  var base = { contents: [{ role: 'user', parts: parts }] };
  if (req.system) base.systemInstruction = { parts: [{ text: req.system }] };
  // Rôzne verzie API pomenúvajú štruktúrovaný výstup inak; skúsime ich postupne.
  var variants = [
    { responseMimeType: 'application/json', responseJsonSchema: req.schema },
    { responseFormat: { text: { mimeType: 'application/json', schema: req.schema } } },
    { responseMimeType: 'application/json' },
  ];
  var lastErr = '';
  for (var i = 0; i < variants.length; i++) {
    var body = JSON.parse(JSON.stringify(base));
    body.generationConfig = variants[i];
    if (i === 2) body.contents[0].parts.push({ text: 'Odpovedz iba JSON objektom presne podľa tejto JSON schémy: ' + JSON.stringify(req.schema) });
    var res = UrlFetchApp.fetch(GEMINI_BASE + '/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': c.geminiApiKey },
      payload: JSON.stringify(body), muteHttpExceptions: true,
    });
    var code = res.getResponseCode();
    var text = res.getContentText();
    if (code === 400 && i < variants.length - 1 && /generation_?config|response_?json_?schema|response_?format|responseJsonSchema|responseFormat|Unknown name|schema/i.test(text)) { lastErr = text; continue; }
    if (code === 404 && !c.geminiModel) PropertiesService.getScriptProperties().deleteProperty('geminiAutoModel');
    if (code >= 300) {
      var msg = text;
      try { msg = JSON.parse(text).error.message; } catch (e) {}
      var err = new Error(code === 429 ? 'Bezplatný limit Gemini je na chvíľu vyčerpaný (' + model + ').' : 'Rozpoznávanie (Gemini ' + model + ') zlyhalo: ' + code + ' ' + String(msg).slice(0, 200));
      err.busy = code === 429 || code === 500 || code === 503 || code === 504 || code === 404;
      throw err;
    }
    var r = JSON.parse(text);
    var cand = (r.candidates || [])[0];
    if (!cand) throw new Error('Rozpoznanie bolo zablokované. Vyplňte údaje ručne.');
    var out = ((cand.content && cand.content.parts) || []).map(function (p) { return p.text || ''; }).join('');
    out = out.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
    try { return fillSchema_(JSON.parse(out), req.schema); } catch (e) { throw new Error('Doklad sa nepodarilo prečítať. Skúste lepšiu fotku.'); }
  }
  throw new Error('Gemini neprijal požiadavku: ' + String(lastErr).slice(0, 200));
}

/** Doplní chýbajúce polia (null / prázdne), aby zvyšok aplikácie dostal vždy rovnaký tvar. */
function fillSchema_(obj, schema) {
  if (!obj || typeof obj !== 'object') throw new Error('bad');
  Object.keys(schema.properties || {}).forEach(function (k) {
    if (obj[k] !== undefined) return;
    var t = schema.properties[k].type;
    obj[k] = t === 'array' ? [] : t === 'string' ? '' : t === 'boolean' ? false : null;
  });
  return obj;
}

// ---- Anthropic Claude (nepovinná alternatíva)

function claude_(req, c) {
  var content = req.file ? [
    req.file.mediaType === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: req.file.data } }
      : { type: 'image', source: { type: 'base64', media_type: req.file.mediaType, data: req.file.data } },
    { type: 'text', text: req.text }] : req.text;
  var body = {
    model: MODEL,
    max_tokens: req.maxTokens || 8000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: req.schema } },
    fallbacks: 'default',
    messages: [{ role: 'user', content: content }],
  };
  if (req.system) body.system = req.system;
  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-api-key': c.anthropicApiKey, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
    payload: JSON.stringify(body),
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  var text = res.getContentText();
  if (code >= 300) {
    var msg = text;
    try { msg = JSON.parse(text).error.message; } catch (e) {}
    throw new Error('Rozpoznávanie (Claude) zlyhalo: ' + code + ' ' + String(msg).slice(0, 200));
  }
  var r = JSON.parse(text);
  if (r.stop_reason === 'refusal') throw new Error('Rozpoznanie bolo odmietnuté. Vyplňte údaje ručne.');
  var t = (r.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  try { return JSON.parse(t); } catch (e) { throw new Error('Doklad sa nepodarilo prečítať. Skúste lepšiu fotku.'); }
}

function nullable_(type, description) {
  var s = { type: [type, 'null'] };
  if (description) s.description = description;
  return s;
}

var EXTRACTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    doc_type: { type: 'string', enum: ['faktura', 'blocek', 'mzdy', 'ine'], description: 'faktura = faktúra, blocek = pokladničný doklad / eKasa, mzdy = výplatná páska alebo odvody' },
    supplier_name: nullable_('string'),
    supplier_ico: nullable_('string'),
    supplier_dic: nullable_('string', 'DIČ dodávateľa'),
    supplier_ic_dph: nullable_('string', 'IČ DPH dodávateľa, napr. SK2020...'),
    document_number: nullable_('string'),
    variable_symbol: nullable_('string'),
    issue_date: nullable_('string', 'YYYY-MM-DD'),
    due_date: nullable_('string', 'YYYY-MM-DD'),
    taxable_date: nullable_('string', 'dátum dodania / zdaniteľného plnenia YYYY-MM-DD'),
    payment_date: nullable_('string', 'dátum úhrady YYYY-MM-DD, ak je na doklade (bloček = dátum nákupu)'),
    paid: { type: ['boolean', 'null'], description: 'true = bloček alebo na doklade je uvedené uhradené/zaplatené (hotovosť, karta, záloha); false = na doklade je výslovne neuhradené; null = z dokladu sa to nedá zistiť (bežná faktúra na prevod)' },
    total_with_vat: nullable_('number'),
    total_without_vat: nullable_('number'),
    vat_amount: nullable_('number'),
    main_vat_rate: nullable_('number', 'hlavná sadzba DPH v %, napr. 23'),
    currency: { type: 'string', description: 'napr. EUR' },
    description: { type: 'string', description: 'krátko čo sa kúpilo, max 80 znakov, po slovensky' },
    category: { type: 'string', enum: ['material', 'rezia', 'mzdy'] },
    is_fuel: { type: 'boolean', description: 'true = doklad je za PHM (nafta, benzín, AdBlue, tankovanie)' },
    vehicle_plate: nullable_('string', 'EČV/ŠPZ auta, ak je na doklade (napr. pri tankovaní), bez medzier'),
    order_id: nullable_('string', 'ID zákazky zo zoznamu alebo null'),
    order_candidates: { type: 'array', items: { type: 'string' }, description: 'ID max 3 najpravdepodobnejších zákaziek zo zoznamu, od najlepšej; aj keď si nie si istý' },
    items: {
      type: 'array', description: 'VŠETKY položky z dokladu v poradí ako na doklade, aj pri bločku (pri palive druh paliva, litre a cena za liter)',
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          name: { type: 'string', description: 'názov položky presne ako na doklade' },
          quantity: { type: 'number' },
          unit: nullable_('string', 'merná jednotka ako na doklade, napr. ks, m2, kg, bal, hod'),
          unit_price: { type: 'number', description: 'jednotková cena BEZ DPH (po zľave)' },
          vat_rate: { type: 'number', description: 'sadzba DPH v %, napr. 23' },
          unit_price_with_vat: nullable_('number', 'jednotková cena S DPH presne ako na doklade (napr. cena za liter na bločku)'),
          line_total_with_vat: nullable_('number', 'suma riadku S DPH presne ako na doklade'),
        },
        required: ['name', 'quantity', 'unit', 'unit_price', 'vat_rate', 'unit_price_with_vat', 'line_total_with_vat'],
      },
    },
    reason: { type: 'string', description: 'jedna veta prečo táto kategória a zákazka' },
    confidence: { type: 'string', enum: ['vysoka', 'stredna', 'nizka'] },
  },
  required: ['doc_type', 'supplier_name', 'supplier_ico', 'supplier_dic', 'supplier_ic_dph', 'document_number', 'variable_symbol', 'issue_date', 'due_date', 'taxable_date', 'payment_date', 'paid', 'total_with_vat', 'total_without_vat', 'vat_amount', 'main_vat_rate', 'currency', 'description', 'category', 'is_fuel', 'vehicle_plate', 'order_id', 'order_candidates', 'items', 'reason', 'confidence'],
};

var VOICE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    category: { type: 'string', enum: ['', 'material', 'rezia', 'mzdy'], description: 'prázdne, ak sa nemení' },
    order_id: nullable_('string', 'ID zákazky, "none" ak používateľ chce bez zákazky, inak null'),
    total_with_vat: nullable_('number'),
    note: nullable_('string'),
    action: { type: 'string', enum: ['', 'odoslat', 'zrusit', 'odfotit'], description: 'prázdne, ak žiadna akcia' },
    reply: { type: 'string', description: 'krátka odpoveď po slovensky, čo sa zmenilo' },
  },
  required: ['category', 'order_id', 'total_with_vat', 'note', 'action', 'reply'],
};

var SYSTEM_PROMPT = 'Si účtovný asistent slovenskej stavebnej firmy BERVIS (zatepľovanie domov). Z fotky alebo skenu daňového dokladu vyčítaš údaje a zatriedíš náklad.\n' +
  'doc_type: faktura = faktúra od dodávateľa (má číslo faktúry, splatnosť, IČO, často VS a bankový účet); blocek = pokladničný doklad, eKasa bloček, potvrdenie o platbe v hotovosti alebo kartou; mzdy = výplatná páska alebo odvody; ine = iné.\n' +
  'Kategórie (pravidlá firmy):\n' +
  '- mzdy: platba IBA za prácu – faktúry subdodávateľov za prácu/montáž zateplenia, odvody do poisťovní, výplaty a hotovostné platby brigádnikom.\n' +
  '- material: všetok materiál (izolanty, polystyrén, minerálna vlna, kotvy, hmoždinky, lepidlá, omietky, sieťky, stavebniny, farby) a tiež dodávatelia lešenia – prenájom a montáž lešenia.\n' +
  '- rezia: všetko ostatné – leasingy, telefóny, internet, právne a marketingové služby, tonery, papier, kopírovanie, PHM a servis áut, poštovné, živnostenské a iné poplatky, kancelária, softvér, poistenie.\n' +
  'PHM (nafta, benzín, AdBlue, tankovanie) = rezia a is_fuel = true; ak je na doklade EČV/ŠPZ auta, daj ju do vehicle_plate.\n' +
  'Pri faktúre aj bločku vypíš do items VŠETKY položky (názov, množstvo, jednotka, jednotková cena bez DPH po zľave, sadzba DPH, jednotková cena s DPH a suma riadku s DPH presne ako na doklade). Pri palive: druh paliva, litre, cena za liter. Nevynechaj žiadnu.\n' +
  'Ak faktúra obsahuje prácu aj materiál, rozhodni podľa väčšej časti sumy. Do reason napíš krátko prečo.\n' +
  'Zákazku priraď len vtedy, keď to z dokladu alebo z doterajších rozhodnutí rozumne vyplýva (adresa stavby, meno klienta, poznámka, rovnaký dodávateľ ako predtým). Inak order_id = null.\n' +
  'Dátumy vráť ako YYYY-MM-DD. Sumy ako čísla s bodkou. Ak údaj nevidno, daj null. Nevymýšľaj si.';

function ordersText_(orders) {
  if (!orders.length) return '(žiadne zákazky)';
  return orders.map(function (o) { return '- id=' + o.id + ': ' + o.name + (o.partner ? ' (klient: ' + o.partner + ')' : '') + (o.state ? ' [' + o.state + ']' : ''); }).join('\n');
}

function historyText_(history) {
  var items = history.filter(function (h) { return h.status === 'odoslane' && h.supplier; }).slice(0, 40);
  if (!items.length) return '(zatiaľ žiadne)';
  return items.map(function (h) {
    return '- ' + h.supplier + ': ' + (CATEGORIES[h.category] || h.category) + (h.orderName ? ', zákazka "' + h.orderName + '"' : ', bez zákazky') + (h.description ? ' (' + h.description + ')' : '');
  }).join('\n');
}

// ---------------------------------------------------------------- hlavné kroky

function analyze_(p) {
  var mediaType = p.mediaType || '';
  if (!p.fileBase64 || !/^(image\/(jpeg|png|webp|gif)|application\/pdf)$/.test(mediaType)) throw new Error('Pošlite fotku (JPG/PNG) alebo PDF.');
  var c = cfg_();
  var id = Utilities.getUuid();
  var ext = mediaType === 'application/pdf' ? 'pdf' : mediaType.split('/')[1].replace('jpeg', 'jpg');

  // Fotka sa hneď uloží do Google Drive (priečinok _rozpracovane), po odoslaní sa presunie.
  var tmp = subFolder_(rootFolder_(), '_rozpracovane');
  var file = tmp.createFile(Utilities.newBlob(Utilities.base64Decode(p.fileBase64), mediaType, id + '.' + ext));

  var l = lookups_(false);
  var history = history_();
  var extraction;
  if (c.geminiApiKey || c.anthropicApiKey) {
    var text = 'Zákazky vo FLOWii:\n' + ordersText_(l.orders) + '\n\n' + ((l.cars || []).length ? 'Firemné autá (EČV): ' + l.cars.map(function (x) { return x.plate + (x.label ? ' ' + x.label : ''); }).join(', ') + '\n\n' : '') + 'Doterajšie rozhodnutia používateľa (uč sa z nich):\n' + historyText_(history) + '\n\n' +
      (c.rules ? 'Pravidlá od používateľa:\n' + c.rules + '\n\n' : '') +
      'Dnešný dátum: ' + Utilities.formatDate(new Date(), 'Europe/Bratislava', 'yyyy-MM-dd') + '. Vyčítaj doklad a zatrieď ho.';
    try {
      extraction = ai_({ system: SYSTEM_PROMPT, text: text, file: { mediaType: mediaType, data: p.fileBase64 }, schema: EXTRACTION_SCHEMA, maxTokens: 8000 });
    } catch (e) {
      file.setTrashed(true); // pri ďalšom pokuse sa fotka nahrá znova
      throw e;
    }
    if (['material', 'rezia', 'mzdy'].indexOf(extraction.category) < 0) extraction.category = 'material';
    if (extraction.order_id != null) extraction.order_id = String(extraction.order_id);
    extraction.order_candidates = (extraction.order_candidates || []).map(String);
    var ids = {}; l.orders.forEach(function (o) { ids[o.id] = true; });
    if (extraction.order_id && !ids[extraction.order_id]) extraction.order_id = null;
    var seen = {};
    extraction.order_candidates = [extraction.order_id].concat(extraction.order_candidates || [])
      .filter(function (x) { if (!x || !ids[x] || seen[x]) return false; seen[x] = true; return true; }).slice(0, 3);
  } else {
    extraction = { doc_type: 'ine', supplier_name: null, total_with_vat: null, category: 'material', order_id: null, order_candidates: [], paid: true, currency: 'EUR', description: '', reason: 'Rozpoznávanie nie je zapnuté (chýba kľúč Gemini v Nastaveniach).', confidence: 'nizka' };
  }

  var n = function (x) { return String(x || '').toLowerCase().replace(/[^a-z0-9]/g, ''); };
  var dup = null;
  if (extraction.total_with_vat != null) {
    for (var i = 0; i < history.length; i++) {
      var h = history[i];
      if (h.status === 'odoslane' && Number(h.total) === Number(extraction.total_with_vat) && (h.issueDate || null) === (extraction.issue_date || null) && n(h.supplier) === n(extraction.supplier_name)) { dup = h; break; }
    }
  }
  addHistory_({ id: id, createdAt: new Date().toISOString(), uploadedBy: who_(p), status: 'rozpracovane', fileId: file.getId(), mediaType: mediaType, ext: ext, extraction: extraction, supplier: extraction.supplier_name, category: extraction.category, description: extraction.description, total: extraction.total_with_vat, issueDate: extraction.issue_date || null });
  return { id: id, extraction: extraction, duplicate: dup ? { id: dup.id, sentAt: dup.sentAt, orderName: dup.orderName } : null };
}

function voice_(p) {
  var text = String(p.text || '').trim();
  if (!text) throw new Error('Prázdny pokyn');
  var draft = p.draft || {};
  var l = lookups_(false);
  var c = cfg_();
  if (!c.geminiApiKey && !c.anthropicApiKey) return voiceLocal_(text, l.orders);
  var prompt = 'Používateľ v mobilnej aplikácii na doklady povedal: "' + text.replace(/"/g, "'") + '"\n' +
    'Aktuálny doklad: kategória=' + (draft.category || '-') + ', zákazka id=' + (draft.order_id || '-') + ', suma s DPH=' + (draft.total_with_vat != null ? draft.total_with_vat : '-') + ', dodávateľ=' + (draft.supplier_name || '-') + '.\n' +
    'Zákazky:\n' + ordersText_(l.orders) + '\n' +
    'Kategórie: material (materiál), rezia (réžia), mzdy (mzdy).\n' +
    'Vráť iba to, čo chce zmeniť (ostatné null). "odošli/potvrď/ulož" = action odoslat, "zruš/zahoď" = zrusit, "odfoť/ďalší" = odfotit.';
  var r = ai_({ text: prompt, schema: VOICE_SCHEMA, maxTokens: 2000 });
  if (r.order_id != null) r.order_id = String(r.order_id);
  if (r.order_id && r.order_id !== 'none' && !l.orders.some(function (o) { return o.id === r.order_id; })) r.order_id = null;
  return r;
}

function voiceLocal_(text, orders) {
  var t = norm_(text);
  var p = { category: null, order_id: null, total_with_vat: null, note: null, action: null, reply: 'Upravené.' };
  if (/materi/.test(t)) p.category = 'material'; else if (/rezi/.test(t)) p.category = 'rezia'; else if (/mzd|vypla/.test(t)) p.category = 'mzdy';
  if (/odosl|potvrd|uloz/.test(t)) p.action = 'odoslat';
  if (/zrus|zahod/.test(t)) p.action = 'zrusit';
  if (/bez zakazk/.test(t)) p.order_id = 'none';
  else {
    var best = null, bestScore = 0;
    orders.forEach(function (o) {
      var words = norm_(o.name + ' ' + (o.partner || '')).split(/[^a-z0-9]+/).filter(function (w) { return w.length > 2; });
      var score = words.filter(function (w) { return t.indexOf(w) >= 0; }).length;
      if (score > bestScore) { best = o; bestScore = score; }
    });
    if (best) p.order_id = best.id;
  }
  var m = t.match(/(\d+[.,]?\d*)\s*(eur|e\b|€)/);
  if (m) p.total_with_vat = Number(m[1].replace(',', '.'));
  return p;
}

function submit_(p) {
  var lock = LockService.getScriptLock();
  var entry = findHistory_(p.id);
  if (!entry) throw new Error('Doklad sa nenašiel');
  if (entry.status === 'odoslane') return { ok: true, already: true, flowiiId: entry.flowiiId, orderName: entry.orderName };
  var f = flowii_();
  var l = lookups_(false);
  var d = {};
  Object.keys(entry.extraction || {}).forEach(function (k) { d[k] = entry.extraction[k]; });
  Object.keys(p.draft || {}).forEach(function (k) { d[k] = p.draft[k]; });
  var orderId = d.order_id && d.order_id !== 'none' ? String(d.order_id) : null;
  var order = null;
  l.orders.forEach(function (o) { if (o.id === orderId) order = o; });
  var catId = categoryId_(d.category, l.categories);
  // PHM / autá: podkategória RÉŽIE podľa EČV
  var car = null;
  if (d.category === 'rezia') {
    var plate = d.car != null ? String(d.car) : null;
    if (plate === null && d.vehicle_plate && (l.cars || []).some(function (x) { return norm_(x.plate) === norm_(String(d.vehicle_plate).replace(/\s/g, '')); })) plate = String(d.vehicle_plate).replace(/\s/g, '');
    if (plate === null && d.is_fuel && (l.cars || []).length) throw new Error('Vyberte, ktoré auto (PHM).');
    if (plate) { car = car_(l, plate); if (car.id) catId = car.id; }
  }

  var total = d.total_with_vat != null && d.total_with_vat !== '' ? Number(d.total_with_vat) : null;
  var base = d.total_without_vat != null ? Number(d.total_without_vat) : null;
  var rate = d.main_vat_rate != null ? Number(d.main_vat_rate) : null;
  if (base == null && total != null) base = rate != null ? Math.round((total / (1 + rate / 100)) * 100) / 100 : total;

  var docLabel = { faktura: 'Faktúra', blocek: 'Bloček', mzdy: 'Mzdy', ine: 'Doklad' }[d.doc_type] || 'Doklad';
  var purpose = (d.is_fuel
    ? ['PHM', car ? car.plate : null, d.supplier_name ? '– ' + d.supplier_name : null]
    : [docLabel, d.document_number, d.supplier_name, car ? 'auto ' + car.plate : null]).filter(Boolean).join(' ').slice(0, 250) || 'Doklad z mobilu';
  var receiptItems = receiptItemsText_(d);
  var note = [receiptItems ? 'Položky: ' + receiptItems : null, d.document_number ? 'Doklad č. ' + d.document_number : null, d.description, car ? 'Auto: ' + car.plate + (car.label ? ' ' + car.label : '') : null, d.supplier_ico ? 'IČO: ' + d.supplier_ico : null, d.variable_symbol ? 'VS: ' + d.variable_symbol : null,
    'Kategória: ' + (CATEGORIES[d.category] || d.category), d.note || null, 'Zapísané aplikáciou Doklady'].filter(Boolean).join(' | ');

  // Zámok bráni dvojitému zápisu pri rýchlom dvojkliku
  lock.waitLock(30000);
  try {
    entry = findHistory_(p.id);
    if (entry.status === 'odoslane') return { ok: true, already: true, flowiiId: entry.flowiiId, orderName: entry.orderName };
    updateHistory_(p.id, { status: 'odosiela_sa' });
  } finally { lock.releaseLock(); }

  var target = d.target || (d.doc_type === 'faktura' ? 'faktura' : 'vydavok');
  // Faktúry idú do Fakturácie (prijatá faktúra); voliteľne ako výdavok (API FLOWii pri type 7 neukladá sumu)
  var invoiceAsDoc = target === 'faktura' && cfg_().invoiceMode !== 'vydavok';
  var flowiiId, extra = {};
  try {
    if (target === 'faktura' && !invoiceAsDoc) {
      if (d.paid !== true && d.paid !== false) { updateHistory_(p.id, { status: 'rozpracovane' }); throw new Error('Potvrďte, či je faktúra zaplatená.'); }
      var money2 = function (n) { return n == null ? '' : Number(n).toFixed(2).replace('.', ',') + ' €'; };
      var itemsTxt = (d.items || []).map(function (it) { return it.name + ' ' + (it.quantity || 1) + ' ' + (it.unit || 'ks') + ' × ' + money2(it.unit_price) + ' bez DPH, DPH ' + (it.vat_rate != null ? it.vat_rate : d.main_vat_rate) + ' %'; }).join('; ');
      var invNote = [
        d.description, car ? 'Auto: ' + car.plate + (car.label ? ' ' + car.label : '') : null,
        'Dodávateľ: ' + (d.supplier_name || '?'), d.supplier_ico ? 'IČO: ' + d.supplier_ico : null, d.supplier_dic ? 'DIČ: ' + d.supplier_dic : null, d.supplier_ic_dph ? 'IČ DPH: ' + d.supplier_ic_dph : null,
        d.document_number ? 'Číslo faktúry: ' + d.document_number : null, d.variable_symbol ? 'VS: ' + d.variable_symbol : null,
        d.issue_date ? 'Vystavená: ' + d.issue_date : null, d.taxable_date ? 'DUZP: ' + d.taxable_date : null, d.due_date ? 'Splatná: ' + d.due_date : null,
        'Bez DPH: ' + money2(base) + ', DPH: ' + money2(d.vat_amount != null ? d.vat_amount : (total != null && base != null ? total - base : null)) + ', s DPH: ' + money2(total),
        d.paid ? 'Zaplatená ' + (d.payment_date || '') : 'Nezaplatená',
        itemsTxt ? 'Položky: ' + itemsTxt : null, d.note || null, 'Zapísané aplikáciou Doklady',
      ].filter(Boolean).join(' | ').slice(0, 2000);
      // dodávateľ ako partner výdavku: podľa IČO, inak založiť (len keď IČO poznáme)
      var icoE = d.supplier_ico ? String(d.supplier_ico).replace(/\s+/g, '') : null, partnerE = null;
      try {
        if (icoE) {
          partnerE = f.findPartner(icoE, null);
          if (!partnerE) { partnerE = f.createPartner({ name: d.supplier_name || ('IČO ' + icoE), ico: icoE, dic: d.supplier_dic, icDph: d.supplier_ic_dph }); extra.partnerCreated = !!partnerE; }
        }
      } catch (e) { partnerE = null; }
      flowiiId = f.createExpense({
        date: d.issue_date || Utilities.formatDate(new Date(), 'Europe/Bratislava', 'yyyy-MM-dd'),
        dueDate: d.due_date, paid: d.paid === true, paymentDate: d.payment_date || null,
        amount: base, taxedAmount: total, vatRate: rate, purpose: purpose, note: invNote,
        categoryId: catId, orderId: orderId, currencyId: l.currencyId, partnerId: partnerE,
      });
      extra.invoiceAsExpense = true;
    } else if (invoiceAsDoc) {
      var ico = d.supplier_ico ? String(d.supplier_ico).replace(/\s+/g, '') : null;
      var partnerId = d.supplier_name || ico ? f.findPartner(ico, d.supplier_name) : null;
      if (partnerId && !p.allowDuplicate && total != null) {
        var same = f.partnerInvoices(partnerId).filter(function (a) { return Math.abs(Number(a['taxed-gross-amount']) - total) < 0.01; });
        if (same.length) {
          updateHistory_(p.id, { status: 'rozpracovane' });
          return { ok: false, needConfirm: true, message: 'Od dodávateľa ' + (d.supplier_name || '') + ' už vo FLOWii je prijatá faktúra na ' + total.toFixed(2) + ' € (č. ' + (same[0]['serial-nr'] || '?') + '). Zapísať aj tak?' };
        }
      }
      if (d.paid !== true && d.paid !== false) { updateHistory_(p.id, { status: 'rozpracovane' }); throw new Error('Potvrďte, či je faktúra zaplatená.'); }
      if (!partnerId && (d.supplier_name || ico)) { partnerId = f.createPartner({ name: d.supplier_name || ('IČO ' + ico), ico: ico, dic: d.supplier_dic, icDph: d.supplier_ic_dph }); extra.partnerCreated = true; }
      var cdId = f.companyDataId();
      var inv = f.createInvoice({
        issueDate: d.issue_date || Utilities.formatDate(new Date(), 'Europe/Bratislava', 'yyyy-MM-dd'), dueDate: d.due_date, deliveryDate: d.taxable_date || null,
        variableSymbol: d.variable_symbol || d.document_number || null,
        currencyId: l.currencyId, companyDataId: cdId, userId: f.selfUserId(), numberingId: cdId ? f.numberingSequence(cdId) : null, partnerId: partnerId,
        categoryId: (car && docCarCategoryId_(car.plate, f)) || docCategoryId_(d.category, f), orderId: orderId,
        itemName: ([d.description, d.document_number ? 'faktúra č. ' + d.document_number : null].filter(Boolean).join(', ') || 'Prijatá faktúra').slice(0, 200),
        amount: total != null ? total : base, priceWithVat: total != null, vatRate: rate,
        items: invoiceItems_(d, total, base), serialNr: d.document_number || null,
      });
      flowiiId = inv.id; extra.serial = inv.serial;
      // Kontrola sumy: API FLOWii pri prijatej faktúre zatiaľ neukladá položky → bez sumy nezapisujeme ani úhradu
      var amountOk = true;
      if (partnerId && total) {
        var check = f.partnerInvoices(partnerId).filter(function (a) { return Math.abs(Number(a['taxed-gross-amount']) - total) < 0.01; });
        if (!check.length) {
          amountOk = false;
          extra.amountWarning = 'Prijatá faktúra je vo FLOWii (Fakturácia → Prijaté faktúry), ale FLOWii cez API neuložil sumu. Doplňte vo FLOWii položku ' + total.toFixed(2).replace('.', ',') + ' € s DPH' + (d.paid === true ? ' a úhradu ' + (d.payment_date || '') : '') + '.';
        }
      }
      if (d.paid === true && flowiiId && amountOk) {
        try {
          extra.paymentId = f.createExpense({
            date: d.payment_date || d.issue_date, paymentDate: d.payment_date || d.issue_date, paid: true,
            amount: base, taxedAmount: total, vatRate: rate, purpose: ('Úhrada faktúry ' + (d.document_number || '') + ' ' + (d.supplier_name || '')).trim().slice(0, 250),
            note: 'Zapísané aplikáciou Doklady', categoryId: catId, orderId: orderId, currencyId: l.currencyId, invoiceId: flowiiId, partnerId: partnerId,
          });
        } catch (e) { extra.paymentError = 'Faktúra je zapísaná, ale úhradu sa nepodarilo zapísať: ' + e.message; }
      }
    } else {
      var icoB = d.supplier_ico ? String(d.supplier_ico).replace(/\s+/g, '') : null, partnerB = null;
      try { if (icoB) partnerB = f.findPartner(icoB, null); } catch (e) { partnerB = null; }
      flowiiId = f.createExpense({
        date: d.issue_date || Utilities.formatDate(new Date(), 'Europe/Bratislava', 'yyyy-MM-dd'),
        dueDate: d.due_date, paid: d.doc_type === 'blocek' || d.paid !== false, paymentDate: d.payment_date || null,
        amount: base, taxedAmount: total, vatRate: rate, purpose: purpose, note: note,
        categoryId: catId, orderId: orderId, currencyId: l.currencyId, partnerId: partnerB,
      });
    }
  } catch (e) {
    updateHistory_(p.id, { status: 'rozpracovane' });
    throw e;
  }

  // Fotka sa NEUKLADÁ do FLOWii, presunie sa v Google Drive do Doklady/rok/mesiac/zákazka
  var driveUrl = null, drivePath = null, fileError = null;
  try {
    var r = archive_(entry, d, order, purpose);
    driveUrl = r.url; drivePath = r.path;
  } catch (e) { fileError = String(e.message || e); }

  updateHistory_(p.id, {
    status: 'odoslane', sentAt: new Date().toISOString(), sentBy: who_(p), flowiiId: flowiiId, driveUrl: driveUrl, drivePath: drivePath, fileError: fileError,
    final: d, kind: target, supplier: d.supplier_name, category: d.category, orderId: orderId, orderName: order ? order.name : null, description: d.description, total: total, issueDate: d.issue_date || null, categoryMissing: !catId,
  });
  return { ok: true, kind: invoiceAsDoc ? 'faktura' : 'vydavok', invoiceAsExpense: !!extra.invoiceAsExpense, serial: extra.serial || null, partnerCreated: !!extra.partnerCreated, duplicateWarning: [extra.amountWarning, extra.paymentError].filter(Boolean).join(' ') || null, paymentId: extra.paymentId || null, flowiiId: flowiiId, archivePath: drivePath, driveUrl: driveUrl, fileError: fileError, categoryMissing: !invoiceAsDoc && !catId, orderName: order ? order.name : null };
}

// ---------------------------------------------------------------- Google Drive

function rootFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('rootFolderId');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  var f = subFolder_(DriveApp.getRootFolder(), ROOT_FOLDER);
  props.setProperty('rootFolderId', f.getId());
  return f;
}

function subFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

/** Položky bločku do poznámky: „Natural 95: 25,5 l × 1,589 € = 40,52 €“ (ceny s DPH ako na doklade). */
function receiptItemsText_(d) {
  var eur = function (n, dec) { return Number(n).toFixed(dec || 2).replace('.', ',') + ' €'; };
  var num = function (n) { return String(Math.round(Number(n) * 1000) / 1000).replace('.', ','); };
  return (d.items || []).filter(function (it) { return it && it.name; }).map(function (it) {
    var q = Number(it.quantity) || 1;
    var rate = it.vat_rate != null ? Number(it.vat_rate) : (d.main_vat_rate != null ? Number(d.main_vat_rate) : 0);
    var unit = it.unit_price_with_vat != null ? Number(it.unit_price_with_vat) : (it.unit_price != null ? Number(it.unit_price) * (1 + rate / 100) : null);
    var tot = it.line_total_with_vat != null ? Number(it.line_total_with_vat) : (unit != null ? q * unit : null);
    var unitDec = unit != null && Math.round(unit * 100) !== Math.round(unit * 1000) / 10 ? 3 : 2;
    return it.name + ': ' + num(q) + ' ' + (it.unit || 'ks') + (unit != null ? ' × ' + eur(unit, unitDec) : '') + (tot != null ? ' = ' + eur(tot) : '');
  }).join('; ');
}

function archive_(entry, d, order, purpose) {
  var clean = function (s) { return String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60); };
  var day = d.issue_date || Utilities.formatDate(new Date(), 'Europe/Bratislava', 'yyyy-MM-dd');
  var parts = day.split('-');
  var folderName = order ? clean(order.name) : (CATEGORIES[d.category] || 'Ostatné') + ' (bez zákazky)';
  var amount = d.total_with_vat != null ? Number(d.total_with_vat).toFixed(2) + 'EUR' : '';
  var base = [day, clean(d.supplier_name) || 'doklad', amount].filter(Boolean).join('_').replace(/ /g, '-');
  var folder = rootFolder_();
  [parts[0] || 'nezaradene', parts[1] || '00', folderName].forEach(function (n) { folder = subFolder_(folder, n); });
  var file = DriveApp.getFileById(entry.fileId);
  file.setName(base + '.' + entry.ext);
  if (purpose) file.setDescription(String(purpose).slice(0, 500));
  file.moveTo(folder);
  return { url: file.getUrl(), path: [ROOT_FOLDER, parts[0], parts[1], folderName, base + '.' + entry.ext].join('/') };
}

// ---------------------------------------------------------------- história (Google tabuľka)

var HISTORY_HEADERS = ['id', 'vytvorené', 'stav', 'dodávateľ', 'dátum dokladu', 'suma s DPH', 'kategória', 'zákazka', 'FLOWii ID', 'fotka', 'údaje (JSON)', 'nahral', 'odoslané', 'odoslal'];

/** Meno toho, kto doklad nahral (zadané v telefóne / počítači; aplikácia beží pod účtom majiteľa). */
function who_(p) {
  var w = p && p.who ? String(p.who).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 60) : '';
  return w || 'neuvedené';
}

/** Dátum a čas v slovenskom čase pre tabuľku. */
function skTime_(iso) {
  return iso ? Utilities.formatDate(new Date(iso), 'Europe/Bratislava', 'd.M.yyyy HH:mm:ss') : '';
}

function sheet_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('historySheetId');
  if (id) { try { return SpreadsheetApp.openById(id).getSheets()[0]; } catch (e) {} }
  var ss = SpreadsheetApp.create('Doklady – história');
  DriveApp.getFileById(ss.getId()).moveTo(rootFolder_());
  var sh = ss.getSheets()[0];
  sh.setName('Doklady');
  sh.getRange(1, 1, 1, HISTORY_HEADERS.length).setValues([HISTORY_HEADERS]).setFontWeight('bold');
  sh.setFrozenRows(1);
  props.setProperty('historySheetId', ss.getId());
  return sh;
}

function rowOf_(h) {
  return [h.id, skTime_(h.createdAt), h.status, h.supplier || '', h.issueDate || '', h.total != null ? h.total : '', CATEGORIES[h.category] || h.category || '', h.orderName || '', h.flowiiId || '', h.driveUrl || '', JSON.stringify(h), h.uploadedBy || '', skTime_(h.sentAt), h.sentBy || ''];
}

/** Všetky záznamy, najnovšie prvé (najviac posledných 2000). */
function history_() {
  var sh = sheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  var from = Math.max(2, last - 1999);
  var vals = sh.getRange(from, 11, last - from + 1, 1).getValues();
  var out = [];
  for (var i = vals.length - 1; i >= 0; i--) { try { out.push(JSON.parse(vals[i][0])); } catch (e) {} }
  return out;
}

function findHistory_(id) {
  var sh = sheet_();
  var f = sh.getRange('A:A').createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (!f) return null;
  return JSON.parse(sh.getRange(f.getRow(), 11).getValue());
}

function addHistory_(h) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = sheet_();
    if (sh.getLastColumn() < HISTORY_HEADERS.length) sh.getRange(1, 1, 1, HISTORY_HEADERS.length).setValues([HISTORY_HEADERS]).setFontWeight('bold');
    sh.appendRow(rowOf_(h));
  } finally { lock.releaseLock(); }
}

function updateHistory_(id, patch) {
  var lock = LockService.getScriptLock();
  var hadLock = lock.hasLock();
  if (!hadLock) lock.waitLock(30000);
  try {
    var sh = sheet_();
    var f = sh.getRange('A:A').createTextFinder(String(id)).matchEntireCell(true).findNext();
    if (!f) return null;
    var h = JSON.parse(sh.getRange(f.getRow(), 11).getValue());
    Object.keys(patch).forEach(function (k) { h[k] = patch[k]; });
    sh.getRange(f.getRow(), 1, 1, HISTORY_HEADERS.length).setValues([rowOf_(h)]);
    return h;
  } finally { if (!hadLock) lock.releaseLock(); }
}

/** Spustite raz ručne v editore (▶ Spustiť), aby Google vypýtal povolenia. */
function nastavenie() {
  var f = rootFolder_();
  sheet_();
  UrlFetchApp.fetch(GEMINI_BASE + '/models', { muteHttpExceptions: true });
  console.log('Hotovo. Priečinok: ' + f.getUrl());
}

function include_(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }
