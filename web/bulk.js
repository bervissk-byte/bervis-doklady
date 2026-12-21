const { $, api, setPin, setApiUrl, getApiUrl, prepareFile, money, esc, CAT, IN_GAS, pageUrl, getWho, setWho } = window.Doklady;
const rows = []; // { key, file, preview, id, draft, status, msg, checked, duplicate }
let orders = [];
let cars = [];
const CONCURRENCY = 3;
let running = 0;
const queue = [];

async function init() {
  $('#homeLink').href = pageUrl('');
  $('#whoInput').value = getWho();
  $('#whoInput').addEventListener('change', () => setWho($('#whoInput').value));
  $('#apiUrlRow').hidden = IN_GAS;
  $('#apiUrlInput').value = getApiUrl();
  $('#pinOk').addEventListener('click', async () => { if (!IN_GAS) setApiUrl($('#apiUrlInput').value); setPin($('#pinInput').value.trim()); boot(); });
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));
  $('#files').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  $('#sendBtn').addEventListener('click', sendChecked);
  $('#selectAll').addEventListener('click', () => { rows.forEach((r) => { if (r.status === 'ready') r.checked = true; }); render(); });
  $('#checkAll').addEventListener('change', (e) => { rows.forEach((r) => { if (r.status === 'ready') r.checked = e.target.checked; }); render(); });
  boot();
}

async function boot() {
  try {
    const l = await api('lookups');
    orders = l.orders; cars = l.cars || [];
    $('#pinScreen').hidden = true; $('#main').hidden = false;
  } catch (e) {
    if (e.needPin || e.needSetup || e.needUrl) { $('#pinScreen').hidden = false; $('#main').hidden = true; $('#pinErr').textContent = e.needSetup ? 'Najprv si nastavte PIN v mobilnej aplikácii.' : e.needUrl ? '' : $('#pinInput').value ? 'Nesprávny PIN' : ''; }
    else { $('#main').hidden = false; $('#progress').textContent = 'Zákazky sa nepodarilo načítať: ' + e.message; }
  }
}

function addFiles(list) {
  for (const file of list) {
    if (!/^image\/|application\/pdf/.test(file.type)) continue;
    const r = { key: crypto.randomUUID(), file, status: 'waiting', msg: 'čaká', checked: false, draft: {} };
    rows.push(r);
    queue.push(r);
  }
  render();
  pump();
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const r = queue.shift();
    running++;
    analyze(r).finally(() => { running--; pump(); render(); });
  }
}

async function analyze(r) {
  try {
    r.status = 'working'; r.msg = 'čítam…'; render();
    const p = await prepareFile(r.file);
    r.preview = p.preview;
    const res = await Doklady.analyzeRetry({ fileBase64: p.fileBase64, mediaType: p.mediaType }, (sec) => { r.msg = `Google preťažený, znova o ${sec} s…`; render(); });
    r.id = res.id;
    r.draft = { ...res.extraction };
    r.duplicate = res.duplicate;
    r.status = 'ready';
    r.msg = res.duplicate ? 'možná duplicita' : res.extraction.confidence === 'nizka' ? 'skontrolujte' : 'pripravené';
    r.checked = !res.duplicate && res.extraction.confidence !== 'nizka';
  } catch (e) {
    r.status = 'error'; r.msg = e.message;
  }
}

async function sendChecked() {
  const todo = rows.filter((r) => r.checked && r.status === 'ready');
  if (!todo.length) return;
  $('#sendBtn').disabled = true;
  for (const r of todo) {
    const isInv = (r.draft.target || (r.draft.doc_type === 'faktura' ? 'faktura' : 'vydavok')) === 'faktura';
    if (r.draft.category === 'rezia' && r.draft.is_fuel && cars.length && r.draft.car === undefined) { r.msg = 'vyberte auto (PHM)'; render(); continue; }
    if (isInv && typeof r.draft.paid !== 'boolean') { r.msg = 'vyberte, či je zaplatená'; render(); continue; }
    if (isInv && r.draft.paid && !r.draft.payment_date) { r.msg = 'doplňte dátum úhrady'; render(); continue; }
    try {
      r.status = 'sending'; r.msg = 'odosielam…'; render();
      let res = await api('submit', { id: r.id, draft: { ...r.draft, order_id: r.draft.order_id || 'none' } });
      if (res && res.needConfirm) {
        if (!confirm(res.message)) { r.status = 'ready'; r.msg = 'preskočené (možná duplicita)'; render(); continue; }
        res = await api('submit', { id: r.id, draft: { ...r.draft, order_id: r.draft.order_id || 'none' }, allowDuplicate: true });
      }
      r.status = 'sent'; r.checked = false;
      r.msg = (res.kind === 'faktura' ? 'prijatá faktúra' : res.invoiceAsExpense ? 'faktúra → výdavok' : 'výdavok') + ' vo FLOWii' + (res.categoryMissing ? ' (chýba kategória)' : '') + (res.fileError ? ' (fotka neuložená)' : '');
    } catch (e) { r.status = 'ready'; r.msg = 'chyba: ' + e.message; }
    render();
  }
  $('#sendBtn').disabled = false;
}

function orderOptions(sel) {
  const d = sel || '';
  return ['<option value="">— bez zákazky —</option>', ...orders.map((o) => `<option value="${esc(o.id)}" ${o.id === d ? 'selected' : ''}>${esc(o.name)}${o.partner ? ' – ' + esc(o.partner) : ''}</option>`)].join('');
}

function carSelect(d, editable) {
  if (d.category !== 'rezia' || !cars.length) return '';
  const pl = (x) => String(x || '').replace(/\s/g, '').toUpperCase();
  if (d.car === undefined && d.vehicle_plate && cars.some((c) => c.plate === pl(d.vehicle_plate))) d.car = pl(d.vehicle_plate);
  const v = d.car === undefined ? '?' : d.car;
  return `<select data-f="car" ${editable ? '' : 'disabled'}${d.is_fuel && v === '?' ? ' class="need"' : ''}><option value="?" ${v === '?' ? 'selected' : ''}>${d.is_fuel ? '— ktoré auto? —' : '— auto —'}</option>${cars.map((c) => `<option value="${esc(c.plate)}" ${v === c.plate ? 'selected' : ''}>${esc(c.plate)}${c.label ? ' ' + esc(c.label) : ''}</option>`).join('')}<option value="" ${v === '' ? 'selected' : ''}>žiadne auto</option></select>`;
}

function paidCell(d, editable) {
  const inv = (d.target || (d.doc_type === 'faktura' ? 'faktura' : 'vydavok')) === 'faktura';
  if (!inv) return '<span class="muted">bloček</span>';
  const v = d.paid === true ? 'yes' : d.paid === false ? 'no' : '';
  const dis = editable ? '' : 'disabled';
  return `<select data-f="paid" ${dis}${v ? '' : ' class="need"'}><option value="" ${v ? '' : 'selected'}>— zaplatená? —</option><option value="yes" ${v === 'yes' ? 'selected' : ''}>áno</option><option value="no" ${v === 'no' ? 'selected' : ''}>nie</option></select>`
    + (d.paid === true ? `<input type="date" data-f="payment_date" value="${esc(d.payment_date || '')}" ${dis}>` : '');
}

function render() {
  const done = rows.filter((r) => r.status === 'sent').length;
  const ready = rows.filter((r) => r.status === 'ready').length;
  const work = rows.filter((r) => r.status === 'waiting' || r.status === 'working').length;
  $('#progress').textContent = rows.length ? `Spolu ${rows.length} · spracúvam ${work} · pripravené ${ready} · odoslané ${done}` : '';
  $('#rows').innerHTML = rows.map((r) => {
    const d = r.draft;
    const editable = r.status === 'ready';
    const pill = { waiting: '', working: '', ready: d.confidence === 'nizka' || r.duplicate ? 'low' : 'ok', sending: '', sent: 'ok', error: 'err' }[r.status];
    return `<tr data-key="${r.key}">
      <td><input type="checkbox" data-f="checked" ${r.checked ? 'checked' : ''} ${editable ? '' : 'disabled'}></td>
      <td>${r.preview ? `<img class="thumb" src="${r.preview}" alt="" data-zoom>` : esc(r.file.name)}</td>
      <td><input data-f="supplier_name" value="${esc(d.supplier_name || '')}" ${editable ? '' : 'disabled'}><div class="muted">${esc(d.description || '')}</div></td>
      <td><input type="date" data-f="issue_date" value="${esc(d.issue_date || '')}" ${editable ? '' : 'disabled'}></td>
      <td><input type="number" step="0.01" data-f="total_with_vat" value="${d.total_with_vat ?? ''}" style="width:110px" ${editable ? '' : 'disabled'}></td>
      <td><select data-f="category" ${editable ? '' : 'disabled'}>${Object.entries(CAT).map(([k, v]) => `<option value="${k}" ${d.category === k ? 'selected' : ''}>${v}</option>`).join('')}</select>${carSelect(d, editable)}</td>
      <td><select data-f="order_id" ${editable ? '' : 'disabled'}>${orderOptions(d.order_id)}</select></td>
      <td>${paidCell(d, editable)}</td>
      <td><span class="pill ${pill}">${esc(r.msg)}</span>${r.duplicate ? `<div class="muted">už odoslané ${new Date(r.duplicate.sentAt).toLocaleDateString('sk-SK')}</div>` : ''}</td>
    </tr>`;
  }).join('');
}

document.addEventListener('change', (e) => {
  const tr = e.target.closest('tr[data-key]');
  if (!tr) return;
  const r = rows.find((x) => x.key === tr.dataset.key);
  const f = e.target.dataset.f;
  if (f === 'checked') r.checked = e.target.checked;
  else if (f === 'total_with_vat') r.draft.total_with_vat = e.target.value === '' ? null : Number(e.target.value);
  else if (f === 'car') { if (e.target.value === '?') delete r.draft.car; else r.draft.car = e.target.value; }
  else if (f === 'category') { r.draft.category = e.target.value; render(); }
  else if (f === 'paid') {
    r.draft.paid = e.target.value === 'yes' ? true : e.target.value === 'no' ? false : null;
    if (r.draft.paid && !r.draft.payment_date) r.draft.payment_date = new Date().toISOString().slice(0, 10);
    render();
  }
  else r.draft[f] = e.target.value || null;
});
document.addEventListener('click', (e) => {
  if (e.target.matches('[data-zoom]')) window.open(e.target.src, '_blank');
});

init();
