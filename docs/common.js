// Spoločné funkcie pre mobil aj desktop.
// Aplikácia beží buď priamo z Google Apps Script (google.script.run),
// alebo ako samostatná stránka, ktorá volá ten istý skript cez fetch.
window.Doklady = (() => {
  const $ = (s) => document.querySelector(s);
  const CAT = { material: 'Materiál', rezia: 'Réžia', mzdy: 'Mzdy' };
  const IN_GAS = !!(window.google && google.script && google.script.run);
  const APP_URL = document.body.dataset.appUrl || '';
  let pin = localStorage.getItem('pin') || '';
  let apiUrl = localStorage.getItem('apiUrl') || '';
  // Odkaz z návodu môže obsahovať adresu servera: ...#api=https://script.google.com/macros/s/.../exec
  if (!IN_GAS && location.hash.startsWith('#api=')) {
    apiUrl = decodeURIComponent(location.hash.slice(5)).trim();
    localStorage.setItem('apiUrl', apiUrl);
    history.replaceState(null, '', location.pathname + location.search);
  }

  function callGas(action, payload) {
    return new Promise((resolve, reject) => {
      google.script.run.withSuccessHandler(resolve).withFailureHandler(reject).api(action, payload || {}, pin);
    });
  }
  async function callFetch(action, payload) {
    if (!apiUrl) { const e = new Error('Chýba adresa servera.'); e.needUrl = true; throw e; }
    // text/plain = bez CORS predletu; Google skript odpovedá JSON-om
    const res = await fetch(apiUrl, { method: 'POST', body: JSON.stringify({ action, payload: payload || {}, pin }) });
    if (!res.ok) throw new Error(`Server neodpovedá (${res.status})`);
    return res.json();
  }
  // Kto nahráva – meno sa uloží v tomto zariadení a posiela sa s dokladom
  const getWho = () => localStorage.getItem('who') || '';
  const setWho = (w) => localStorage.setItem('who', String(w || '').trim().slice(0, 60));
  async function api(action, payload) {
    if (action === 'analyze' || action === 'submit') payload = { ...(payload || {}), who: getWho() };
    let r;
    try {
      r = IN_GAS ? await callGas(action, payload) : await callFetch(action, payload);
    } catch (e) {
      if (e.needUrl) throw e;
      throw new Error(navigator.onLine === false ? 'Nie ste pripojený na internet.' : (e.message || 'Spojenie so serverom zlyhalo.'));
    }
    if (!r || !r.ok) {
      const e = new Error((r && r.error) || 'Neznáma chyba');
      e.needPin = !!(r && r.needPin);
      e.needSetup = !!(r && r.needSetup);
      throw e;
    }
    return r.data;
  }
  function setPin(p) { pin = p; localStorage.setItem('pin', p); }
  function setApiUrl(u) { apiUrl = u.trim(); localStorage.setItem('apiUrl', apiUrl); }
  const pageUrl = (page) => (IN_GAS ? `${APP_URL}${page ? `?page=${page}` : ''}` : (page ? `${page}.html` : './'));

  // Zmenší fotku na max 1800 px (rýchlejšie odoslanie, stále čitateľné)
  async function prepareFile(file) {
    if (file.type === 'application/pdf') {
      return { fileBase64: await toBase64(file), mediaType: 'application/pdf', preview: null };
    }
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Fotku sa nepodarilo načítať. Skúste formát JPG.'));
      i.src = URL.createObjectURL(file);
    });
    const max = 1800;
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL('image/jpeg', 0.82);
    URL.revokeObjectURL(img.src);
    return { fileBase64: dataUrl.split(',')[1], mediaType: 'image/jpeg', preview: dataUrl };
  }
  function toBase64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }
  const money = (n) => (n == null || n === '' || isNaN(n) ? '—' : `${Number(n).toLocaleString('sk-SK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`);
  const date = (d) => (d ? new Date(d).toLocaleDateString('sk-SK') : '');
  const dateTime = (d) => (d ? new Date(d).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Bezplatný Gemini býva chvíľami preťažený – rozpoznanie skúsime znova automaticky.
  async function analyzeRetry(payload, onWait) {
    for (let i = 0; ; i++) {
      try { return await api('analyze', payload); } catch (e) {
        if (i >= 4 || !/preťažen|limit Gemini/i.test(e.message)) throw e;
        const sec = 15 * (i + 1);
        if (onWait) onWait(sec, i + 1);
        await new Promise((r) => setTimeout(r, sec * 1000));
      }
    }
  }
  return { $, api, analyzeRetry, setPin, setApiUrl, getApiUrl: () => apiUrl, prepareFile, money, date, dateTime, esc, CAT, IN_GAS, pageUrl, getWho, setWho };
})();
