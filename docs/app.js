const { $, api, setPin, setApiUrl, getApiUrl, prepareFile, money, date, dateTime, esc, CAT, IN_GAS, pageUrl, getWho, setWho } = window.Doklady;

const state = { orders: [], cars: [], current: null, lastFile: null, status: null };
const screens = ['pinScreen', 'home', 'busy', 'assign', 'done', 'error', 'settings'];

function show(id) {
  for (const s of screens) $('#' + s).hidden = s !== id;
  window.scrollTo(0, 0);
  if (id === 'home') loadRecent();
  if (id === 'settings') loadSettings();
}
function busy(text) { $('#busyText').textContent = text; show('busy'); }
function fail(e, retry) {
  if (e.needPin || e.needSetup || e.needUrl) return showPin(e);
  $('#errorText').textContent = e.message;
  state.retry = retry;
  show('error');
}
function say(text) {
  try {
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'sk-SK';
    speechSynthesis.speak(u);
  } catch {}
}

// ---------- Štart ----------
async function init() {
  document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => show(b.dataset.go)));
  $('#homeBtn').addEventListener('click', () => show('home'));
  $('#whoOk').addEventListener('click', saveWho);
  $('#whoInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveWho(); });
  $('#whoEdit').addEventListener('click', () => { $('#whoInput').value = getWho(); renderWho(true); });
  renderWho();
  $('#settingsBtn').addEventListener('click', () => show('settings'));
  $('#bulkLink').href = pageUrl('hromadne');
  $('#pinOk').addEventListener('click', pinOk);
  for (const id of ['#cameraInput', '#cameraInput2', '#fileInput']) {
    $(id).addEventListener('change', (ev) => { const f = ev.target.files[0]; ev.target.value = ''; if (f) handleFile(f); });
  }
  $('#retryBtn').addEventListener('click', () => (state.retry ? state.retry() : show('home')));
  setupAssign();
  setupSettings();
  if (!IN_GAS && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  start();
}

// PIN (pri prvom spustení sa PIN nastavuje; pri samostatnej stránke aj adresa servera)
function showPin(e) {
  const setup = state.status && !state.status.pinSet;
  $('#pinTitle').textContent = setup ? 'Nastavte si PIN' : 'Zadajte PIN';
  $('#pinHelp').textContent = setup ? 'Prvé spustenie: zvoľte PIN (aspoň 4 číslice). Budete ho zadávať na každom zariadení.' : '';
  $('#apiUrlRow').hidden = IN_GAS;
  $('#apiUrlInput').value = getApiUrl();
  $('#pinErr').textContent = e && e.needPin && $('#pinInput').value ? 'Nesprávny PIN' : (e && !e.needPin && !e.needSetup && !e.needUrl ? e.message : '');
  show('pinScreen');
}
async function pinOk() {
  const p = $('#pinInput').value.trim();
  if (!IN_GAS) setApiUrl($('#apiUrlInput').value);
  try {
    if (!state.status) state.status = await api('status');
    if (!state.status.pinSet) {
      if (p.length < 4) { $('#pinErr').textContent = 'PIN musí mať aspoň 4 číslice.'; return; }
      await api('saveSettings', { appPin: p });
    }
    setPin(p);
    await api('getSettings');
    $('#pinErr').textContent = '';
    $('#pinInput').value = '';
    start();
  } catch (e) { $('#pinErr').textContent = e.needPin ? 'Nesprávny PIN' : e.message; }
}

async function start() {
  try {
    state.status = await api('status');
    try { await api('getSettings'); } catch (e) { if (e.needPin || e.needSetup) return showPin(e); throw e; }
    $('#setupHint').hidden = state.status.flowiiReady && state.status.aiReady;
    show('home');
    api('lookups').then((l) => { state.orders = l.orders; state.cars = l.cars || []; }).catch(() => {});
  } catch (e) { fail(e, start); }
}

function renderWho(edit) {
  const w = getWho();
  $('#whoAsk').hidden = !!w && !edit;
  $('#whoRow').hidden = !w || !!edit;
  $('#whoName').textContent = w;
}
function saveWho() {
  const w = $('#whoInput').value.trim();
  if (!w) { $('#whoInput').focus(); return; }
  setWho(w); renderWho();
}

async function loadRecent() {
  try {
    const h = await api('history');
    $('#recent').innerHTML = h.slice(0, 8).map((e) => `
      <li><div><b>${esc(e.supplier || 'Doklad')}</b><br><span class="muted">${esc(e.orderName || (e.status === 'odoslane' ? CAT[e.category] || '' : ''))}</span>
      <br><span class="who">Nahral: <b>${esc(e.uploadedBy || 'neuvedené')}</b> · ${esc(dateTime(e.createdAt))}</span>${e.sentAt && e.sentBy && e.sentBy !== e.uploadedBy ? `<br><span class="who">Odoslal: ${esc(e.sentBy)} · ${esc(dateTime(e.sentAt))}</span>` : ''}</div>
      <div style="text-align:right"><b>${money(e.total)}</b><br><span class="st ${e.status === 'odoslane' ? 'ok' : 'wip'}">${e.status === 'odoslane' ? 'vo FLOWii' : 'neodoslané'}</span></div></li>`).join('') || '<li class="muted">Zatiaľ žiadne doklady.</li>';
  } catch {}
}

// ---------- Fotka -> rozpoznanie ----------
async function handleFile(file) {
  state.lastFile = file;
  try {
    busy('Pripravujem fotku…');
    const prepared = await prepareFile(file);
    busy('Čítam doklad…');
    const [r, l] = await Promise.all([Doklady.analyzeRetry({ fileBase64: prepared.fileBase64, mediaType: prepared.mediaType }, (sec, n) => busy(`Google je preťažený, skúšam znova o ${sec} s (pokus ${n + 1})…`)), api('lookups').catch(() => null)]);
    if (l) { state.orders = l.orders; state.cars = l.cars || []; }
    state.current = { id: r.id, draft: { ...r.extraction } };
    renderAssign();
    show('assign');
    say('Pridel zákazku');
    if (state.status?.aiReady && !r.extraction.order_candidates?.length) setTimeout(() => startListening(), 1200);
  } catch (e) { fail(e, () => handleFile(file)); }
}

// ---------- Pridelenie zákazky ----------
function renderAssign() {
  const d = state.current.draft;
  $('#sSupplier').textContent = d.supplier_name || 'Neznámy dodávateľ';
  $('#sTotal').textContent = money(d.total_with_vat);
  $('#sDate').textContent = d.issue_date ? date(d.issue_date) : '';
  $('#sDesc').textContent = d.description || '';
  if (!d.target) d.target = d.doc_type === 'faktura' ? 'faktura' : 'vydavok';
  document.querySelectorAll('.kind').forEach((b) => b.classList.toggle('on', b.dataset.kind === d.target));
  document.querySelectorAll('.cat').forEach((b) => b.classList.toggle('on', b.dataset.cat === d.category));
  const cands = (d.order_candidates || []).map((id) => state.orders.find((o) => o.id === id)).filter(Boolean);
  $('#candidates').innerHTML = cands.map((o, i) => `
    <button class="btn order ${i === 0 ? 'best' : ''}" data-order="${esc(o.id)}">
      ${i === 0 ? '<span class="tag">Navrhujem</span>' : ''}
      <span>${esc(o.name)}</span>${o.partner ? `<small>${esc(o.partner)}</small>` : ''}
    </button>`).join('');
  $('#candidates').querySelectorAll('[data-order]').forEach((b) => b.addEventListener('click', () => submit(b.dataset.order)));
  $('#eTotal').value = d.total_with_vat ?? '';
  $('#eDate').value = d.issue_date || '';
  $('#eSupplier').value = d.supplier_name || '';
  $('#eNote').value = d.note || '';
  const fa = d.target === 'faktura';
  const plate = (x) => String(x || '').replace(/\s/g, '').toUpperCase();
  if (d.car === undefined && d.vehicle_plate && state.cars.some((c) => c.plate === plate(d.vehicle_plate))) d.car = plate(d.vehicle_plate);
  const showCars = d.category === 'rezia' && state.cars.length > 0;
  $('#carBox').hidden = !showCars;
  $('#carBox').classList.toggle('ask', showCars && d.is_fuel && d.car === undefined);
  $('#carQ').textContent = d.is_fuel ? 'PHM – ktoré auto?' : 'Týka sa to auta?';
  $('#carBtns').innerHTML = state.cars.map((c) => `<button class="carb ${d.car === c.plate ? 'on' : ''}" data-car="${esc(c.plate)}"><b>${esc(c.plate)}</b>${c.label ? `<small>${esc(c.label)}</small>` : ''}</button>`).join('')
    + `<button class="carb ${d.car === '' ? 'on' : ''}" data-car="">Žiadne auto</button>`;
  $('#carBtns').querySelectorAll('[data-car]').forEach((b) => b.addEventListener('click', () => { d.car = b.dataset.car; renderAssign(); }));
  $('#paidBox').hidden = !fa;
  $('#paidBox').classList.toggle('ask', fa && typeof d.paid !== 'boolean');
  document.querySelectorAll('.paid').forEach((b) => b.classList.toggle('on', (b.dataset.paid === 'yes' && d.paid === true) || (b.dataset.paid === 'no' && d.paid === false)));
  $('#paidDateRow').hidden = d.paid !== true;
  $('#ePaidDate').value = d.payment_date || '';
  $('#eIco').value = d.supplier_ico || ''; $('#eDic').value = d.supplier_dic || ''; $('#eIcDph').value = d.supplier_ic_dph || '';
  $('#eNumber').value = d.document_number || ''; $('#eVs').value = d.variable_symbol || '';
  $('#eTaxDate').value = d.taxable_date || ''; $('#eDue').value = d.due_date || '';
  $('#eBase').value = d.total_without_vat ?? ''; $('#eVat').value = d.vat_amount ?? '';
  $('#eItems').textContent = (d.items || []).length ? `Položky (${d.items.length}): ` + d.items.map((i) => `${i.name} ${i.quantity} ${i.unit || ''} × ${i.unit_price} €`).join('; ') : '';
  $('#otherPanel').hidden = true;
  $('#voiceText').textContent = d.reason ? `💡 ${d.reason}` : '';
}

function renderOther(filter = '') {
  const f = filter.toLowerCase();
  const list = state.orders.filter((o) => `${o.name} ${o.partner || ''}`.toLowerCase().includes(f)).slice(0, 30);
  $('#otherList').innerHTML = list.map((o) => `<button class="btn order" data-order="${esc(o.id)}"><span>${esc(o.name)}</span>${o.partner ? `<small>${esc(o.partner)}</small>` : ''}</button>`).join('') || '<p class="muted">Nič sa nenašlo.</p>';
  $('#otherList').querySelectorAll('[data-order]').forEach((b) => b.addEventListener('click', () => submit(b.dataset.order)));
}

function setupAssign() {
  document.querySelectorAll('.cat').forEach((b) => b.addEventListener('click', () => { state.current.draft.category = b.dataset.cat; renderAssign(); }));
  document.querySelectorAll('.kind').forEach((b) => b.addEventListener('click', () => { state.current.draft.target = b.dataset.kind; renderAssign(); }));
  $('#noOrderBtn').addEventListener('click', () => submit('none'));
  $('#otherBtn').addEventListener('click', () => { $('#otherPanel').hidden = false; renderOther(); $('#orderFilter').focus(); });
  $('#orderFilter').addEventListener('input', (e) => renderOther(e.target.value));
  $('#cancelBtn').addEventListener('click', () => { state.current = null; show('home'); });
  $('#micBtn').addEventListener('click', () => startListening());
  const bind = (sel, key, conv = (v) => v) => $(sel).addEventListener('change', (e) => { state.current.draft[key] = conv(e.target.value); renderAssign(); });
  bind('#eTotal', 'total_with_vat', (v) => (v === '' ? null : Number(v)));
  bind('#eDate', 'issue_date', (v) => v || null);
  bind('#eSupplier', 'supplier_name');
  bind('#eNote', 'note');
  bind('#eIco', 'supplier_ico'); bind('#eDic', 'supplier_dic'); bind('#eIcDph', 'supplier_ic_dph');
  bind('#eNumber', 'document_number'); bind('#eVs', 'variable_symbol');
  bind('#eTaxDate', 'taxable_date', (v) => v || null); bind('#eDue', 'due_date', (v) => v || null);
  bind('#eBase', 'total_without_vat', (v) => (v === '' ? null : Number(v))); bind('#eVat', 'vat_amount', (v) => (v === '' ? null : Number(v)));
  bind('#ePaidDate', 'payment_date', (v) => v || null);
  document.querySelectorAll('.paid').forEach((b) => b.addEventListener('click', () => {
    const d = state.current.draft;
    d.paid = b.dataset.paid === 'yes';
    if (d.paid && !d.payment_date) d.payment_date = new Date().toISOString().slice(0, 10);
    renderAssign();
  }));
}

// ---------- Hlas ----------
let recog = null;
function startListening() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { $('#voiceText').textContent = 'Tento prehliadač nepodporuje hlasové ovládanie. Vyberte tlačidlom.'; return; }
  if (recog) { recog.abort(); recog = null; }
  recog = new SR();
  recog.lang = 'sk-SK';
  recog.interimResults = true;
  recog.maxAlternatives = 1;
  const btn = $('#micBtn');
  btn.classList.add('listening');
  btn.textContent = '🎤 Počúvam…';
  let finalText = '';
  recog.onresult = (ev) => {
    const t = Array.from(ev.results).map((r) => r[0].transcript).join(' ');
    $('#voiceText').textContent = `„${t}“`;
    if (ev.results[ev.results.length - 1].isFinal) finalText = t;
  };
  recog.onerror = (ev) => { $('#voiceText').textContent = ev.error === 'not-allowed' ? 'Povoľte mikrofón v nastaveniach prehliadača.' : 'Nepočul som, skúste znova.'; };
  recog.onend = async () => {
    btn.classList.remove('listening');
    btn.textContent = '🎤 Povedz zákazku';
    recog = null;
    if (finalText) await applyVoice(finalText);
  };
  recog.start();
}

async function applyVoice(text) {
  try {
    $('#voiceText').textContent = `„${text}“ – rozumiem…`;
    const p = await api('voice', { text, draft: state.current.draft });
    const d = state.current.draft;
    if (p.category) d.category = p.category;
    if (p.total_with_vat != null) d.total_with_vat = p.total_with_vat;
    if (p.note) d.note = p.note;
    if (p.action === 'zrusit') { state.current = null; return show('home'); }
    if (p.order_id) {
      return submit(p.order_id);
    }
    renderAssign();
    $('#voiceText').textContent = p.reply || '';
    if (p.action === 'odoslat') return submit(d.order_id || 'none');
    say(p.reply || 'Ktorá zákazka?');
  } catch (e) { $('#voiceText').textContent = e.message; }
}

// ---------- Odoslanie do FLOWii ----------
async function submit(orderId) {
  const cur = state.current;
  if (!cur) return;
  cur.draft.order_id = orderId;
  if (cur.draft.target === 'faktura' && cur.draft.paid !== true && cur.draft.paid !== false) {
    $('#paidBox').classList.remove('need'); void $('#paidBox').offsetWidth; $('#paidBox').classList.add('need');
    $('#paidBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
    say('Je faktúra zaplatená?');
    return;
  }
  if (cur.draft.category === 'rezia' && cur.draft.is_fuel && state.cars.length && cur.draft.car === undefined) {
    $('#carBox').classList.remove('need'); void $('#carBox').offsetWidth; $('#carBox').classList.add('need');
    $('#carBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
    say('Ktoré auto?');
    return;
  }
  if (cur.draft.target === 'faktura' && cur.draft.paid === true && !cur.draft.payment_date) { $('#ePaidDate').focus(); say('Zadaj dátum úhrady'); return; }
  try {
    busy('Ukladám do FLOWii…');
    let r = await api('submit', { id: cur.id, draft: cur.draft });
    if (r && r.needConfirm) {
      if (!confirm(r.message)) { show('assign'); return; }
      r = await api('submit', { id: cur.id, draft: cur.draft, allowDuplicate: true });
    }
    const d = cur.draft;
    $('#doneText').innerHTML = `${r.kind === 'faktura' ? 'Prijatá faktúra' : r.invoiceAsExpense ? 'Faktúra → výdavok' : 'Výdavok'}: ${esc(d.supplier_name || 'Doklad')} · <b>${money(d.total_with_vat)}</b><br>${esc(CAT[d.category] || '')}${r.orderName ? ` → ${esc(r.orderName)}` : ' · bez zákazky'}`;
    const warns = [];
    if (r.duplicateWarning) warns.push(r.duplicateWarning);
    if (r.partnerCreated) warns.push('Dodávateľ ' + (d.supplier_name || '') + ' bol vo FLOWii nový – založil som ho.');
    if (r.categoryMissing) warns.push('Kategória sa vo FLOWii nenašla – nastavte ju v Nastaveniach.');
    if (r.fileError) warns.push('Fotku sa nepodarilo uložiť: ' + r.fileError + ' (zostala v Google Drive v priečinku Doklady/_rozpracovane).');
    $('#doneWarn').textContent = warns.join(' ');
    state.current = null;
    show('done');
    say(r.orderName ? `Uložené k zákazke ${r.orderName}` : 'Uložené');
  } catch (e) {
    if (/auto/i.test(e.message || '')) {
      // server pozná autá, klient ešte nie – načítaj ich a ukáž výber
      try { const l = await api('lookups', { refresh: true }); state.orders = l.orders; state.cars = l.cars || []; } catch {}
      show('assign'); renderAssign();
      $('#carBox').classList.remove('need'); void $('#carBox').offsetWidth; $('#carBox').classList.add('need');
      $('#carBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
      say('Ktoré auto?');
      return;
    }
    fail(e, () => { show('assign'); });
  }
}

// ---------- Nastavenia ----------
async function loadSettings() {
  try {
    const s = await api('getSettings');
    for (const k of ['flowiiApiKey', 'flowiiPassword', 'geminiApiKey', 'anthropicApiKey', 'appPin']) { $('#' + k).value = ''; $('#' + k).placeholder = s[k] || 'nezadané'; }
    $('#flowiiUser').value = s.flowiiUser || '';
    $('#flowiiCompanyId').value = s.flowiiCompanyId || '';
    $('#geminiModel').value = s.geminiModel || '';
    $('#rules').value = s.rules || '';
    $('#carMap').value = s.carMap || '';
    $('#invoiceMode').value = s.invoiceMode || 'doklad';
    $('#apiUrlSetting').value = getApiUrl();
    $('#apiUrlSettingRow').hidden = IN_GAS;
    state.categoryMap = s.categoryMap || {};
    fillCatSelects([]);
  } catch (e) { if (e.needPin || e.needSetup) showPin(e); }
}
function fillCatSelects(categories) {
  const map = { material: '#catMaterial', rezia: '#catRezia', mzdy: '#catMzdy' };
  for (const [k, sel] of Object.entries(map)) {
    const cur = state.categoryMap?.[k] || '';
    const opts = ['<option value="">automaticky podľa názvu</option>', ...categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`)];
    if (cur && !categories.some((c) => c.id === cur)) opts.push(`<option value="${esc(cur)}">ID ${esc(cur)}</option>`);
    $(sel).innerHTML = opts.join('');
    $(sel).value = cur;
  }
}
function setupSettings() {
  async function saveAll() {
    const body = {};
    for (const k of ['flowiiApiKey', 'flowiiUser', 'flowiiPassword', 'flowiiCompanyId', 'geminiApiKey', 'geminiModel', 'anthropicApiKey', 'appPin', 'rules', 'carMap', 'invoiceMode']) body[k] = $('#' + k).value;
    if (!IN_GAS && $('#apiUrlSetting').value.trim()) setApiUrl($('#apiUrlSetting').value);
    body.categoryMap = { material: $('#catMaterial').value, rezia: $('#catRezia').value, mzdy: $('#catMzdy').value };
    await api('saveSettings', body);
    if (body.appPin) setPin(body.appPin);
    for (const k of ['flowiiApiKey', 'flowiiPassword', 'geminiApiKey', 'anthropicApiKey', 'appPin']) { if ($('#' + k).value) { $('#' + k).value = ''; $('#' + k).placeholder = 'nastavené ••••'; } }
    state.status = await api('status');
    $('#setupHint').hidden = state.status.flowiiReady && state.status.aiReady;
  }
  const dirty = () => ['flowiiApiKey', 'flowiiPassword', 'geminiApiKey', 'anthropicApiKey', 'appPin'].some((k) => $('#' + k).value);
  const saveFail = (e) => {
    $('#testOut').textContent = '✗ Neuložené: ' + e.message + (e.needPin ? ' – zadajte PIN znova.' : '');
    if (e.needPin || e.needSetup) setTimeout(() => showPin(e), 1500);
  };
  $('#saveSettings').addEventListener('click', async () => {
    $('#testOut').textContent = 'Ukladám…';
    try { await saveAll(); $('#testOut').textContent = 'Uložené ✓'; } catch (e) { saveFail(e); }
  });
  // Testy najprv uložia rozpísané kľúče, aby sa netestovali staré hodnoty.
  const saveFirst = async () => { if (!dirty()) return true; try { await saveAll(); return true; } catch (e) { saveFail(e); return false; } };
  $('#testAi').addEventListener('click', async () => {
    if (!(await saveFirst())) return;
    $('#testOut').textContent = 'Overujem rozpoznávanie…';
    try { const r = await api('testAi'); $('#testOut').textContent = r.ok ? `✓ Rozpoznávanie funguje (${r.provider}, ${r.model}).` : '✗ Odpoveď nesedí.'; } catch (e) { $('#testOut').textContent = '✗ ' + e.message; }
  });
  $('#testDrive').addEventListener('click', async () => {
    if (!(await saveFirst())) return;
    $('#testOut').textContent = 'Overujem Google Drive…';
    try { const r = await api('testDrive'); $('#testOut').innerHTML = `✓ Google Drive funguje. <a href="${esc(r.url)}" target="_blank" rel="noopener">Otvoriť priečinok Doklady</a>`; } catch (e) { $('#testOut').textContent = '✗ ' + e.message; }
  });
  $('#testFlowii').addEventListener('click', async () => {
    if (!(await saveFirst())) return;
    $('#testOut').textContent = 'Overujem…';
    try {
      const r = await api('test');
      fillCatSelects(r.categories || []);
      const m = Object.entries(r.mapped).map(([k, v]) => `${CAT[k]}: ${v ? 'OK' : 'NENAŠLA SA'}`).join(', ');
      $('#testOut').textContent = `✓ Spojenie funguje.\nFirma: ${r.companies.map((c) => c.name).join(', ')}\nZákaziek: ${r.orders}\nKategórie výdavkov: ${r.categoriesLoaded ? m : 'nepodarilo sa načítať – vyberte ručne'}`;
    } catch (e) { $('#testOut').textContent = '✗ ' + e.message; }
  });
}

init();
