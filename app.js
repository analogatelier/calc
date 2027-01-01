/* Calc app: input handling, rendering and storage. Math lives in core.js. */
(function () {
  'use strict';
  const C = window.Core;
  const $ = (s) => document.querySelector(s);

  /* ---------- storage ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem('calc.' + k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem('calc.' + k, JSON.stringify(v)); } catch (_) { /* private mode / full */ } },
  };
  const ser = (x) => (x.q ? { n: String(x.n), d: String(x.d) } : { v: x.v });
  const des = (o) => ('n' in o ? { q: true, n: BigInt(o.n), d: BigInt(o.d) } : { q: false, v: o.v });

  const settings = Object.assign({ mode: 'calc', deg: true, prec: 0, rate: '24', unit: 'tc', fee: 'venmo', sci: false, tape: false }, store.get('settings', {}));
  if (!C.rateById(settings.rate)) settings.rate = '24';
  if (!C.feeById(settings.fee)) settings.fee = 'venmo';
  const saveSettings = () => store.set('settings', settings);

  let history = store.get('history', []);
  if (!Array.isArray(history)) history = [];
  let memory = store.get('memory', [null, null, null]);
  if (!Array.isArray(memory) || memory.length !== 3) memory = [null, null, null];

  const HISTORY_MAX = 50;
  function addHistory(entry) {
    history.unshift(entry);
    if (history.length > HISTORY_MAX) history.length = HISTORY_MAX;
    store.set('history', history);
  }

  /* ---------- small UI helpers ---------- */
  const app = $('#app');
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1300);
  }
  function shake(el) {
    el.classList.remove('shake');
    void el.offsetWidth;
    el.classList.add('shake');
    setTimeout(() => el.classList.remove('shake'), 260); // left on, it replays on every tab switch
  }
  /* ---------- tap a result to copy it ---------- */
  const COPY_ICON = '<svg class="cp" role="img" aria-label="Copy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11.5" height="11.5" rx="2.5"/><path d="M5.5 15H5a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 5 3.5h8.5A1.5 1.5 0 0 1 15 5v.5"/></svg>';
  const copyAttr = (text) => `data-copy="${C.forCopy(text)}"`;
  // Call after filling `el`: a tap on it copies `text`. Null means there is nothing to copy.
  function setCopy(el, text) {
    if (!text) { delete el.dataset.copy; return; }
    el.dataset.copy = C.forCopy(text);
    el.insertAdjacentHTML('afterbegin', COPY_ICON);
  }
  async function copyTapped(e) {
    const el = e.target.closest('[data-copy]');
    if (!el) return;
    const text = el.dataset.copy;
    try { await navigator.clipboard.writeText(text); } catch (_) { toast('Couldn’t copy'); return; }
    el.classList.add('copied');
    setTimeout(() => el.classList.remove('copied'), 400);
    toast('Copied ' + text);
  }
  app.addEventListener('click', copyTapped);
  $('#histSheet').addEventListener('click', copyTapped);

  // Shrink text to fit its box. Measured twice at most: letters get a touch wider for their size as they shrink.
  // `room` (px) also caps the size by the height left over in the display.
  function fit(el, max, min, room) {
    if (room !== undefined) max = Math.max(min, Math.min(max, Math.floor(room / 1.22)));
    el.style.fontSize = max + 'px';
    const icon = el.querySelector('.cp') ? 26 : 0; // the copy icon and its gap don't shrink with the text
    for (let size = max, i = 0; i < 2 && size > min; i++) {
      const w = el.clientWidth, sw = el.scrollWidth;
      if (sw <= w + 1) return;
      size = Math.max(min, Math.floor((size * (w - icon)) / (sw - icon)));
      el.style.fontSize = size + 'px';
    }
  }

  const fracHTML = (fr) => {
    const pre = (fr.approx ? '<span class="ap">≈</span>' : '') + (fr.neg ? '−' : '');
    if (fr.n === 0n) return pre + C.group(String(fr.w));
    const whole = fr.w > 0n ? C.group(String(fr.w)) + '<span class="sp"></span>' : '';
    return pre + whole + `<span class="fr"><sup>${fr.n}</sup>⁄<sub>${fr.d}</sub></span>`;
  };
  // A stored value, shown the way it was used (fraction or decimal).
  function valueHTML(x, frac) {
    if (frac && !C.isInt(x)) {
      const fr = C.toFrac(x, 0);
      if (fr) return fracHTML(fr);
    }
    return C.fmtDec(x);
  }

  /* =====================================================================
     Calculator
     ===================================================================== */
  const cs = { tokens: [], done: false, result: null, exprHTML: '', prev: null, error: null, view: null };
  const OPERAND_END = new Set(['num', 'val', 'const', 'rp', 'pct', 'post']);
  const lastTok = () => cs.tokens[cs.tokens.length - 1];
  const incomplete = (t) => !!t && t.k === 'num' && t.parts.includes('');
  const endsOperand = (t) => !!t && OPERAND_END.has(t.k) && !incomplete(t);
  const openCount = (toks) => toks.reduce((n, t) => n + (t.k === 'lp') - (t.k === 'rp'), 0);
  const isUnary = (toks, i) => { const p = toks[i - 1]; return !p || p.k === 'op' || p.k === 'lp'; };

  function fresh() { cs.tokens = []; cs.done = false; cs.error = null; cs.view = null; cs.prev = null; }
  function fromResult() {
    const r = cs.result;
    fresh();
    if (r) cs.tokens.push({ k: 'val', x: r.x, frac: r.frac, neg: false });
  }
  function timesIfNeeded() { if (endsOperand(lastTok())) cs.tokens.push({ k: 'op', v: '×' }); }

  const actions = {
    digit(d) {
      if (cs.done) fresh();
      const t = lastTok();
      if (t && t.k === 'num') {
        if (t.tf) return false; // 3 5⁄8 is finished: add an operator first
        const i = t.parts.length - 1, s = t.parts[i];
        const full = t.parts.length === 1 ? s.replace('.', '').length >= 15 : s.length >= 6;
        if (full) return false;
        t.parts[i] = s === '0' ? d : s + d;
        return;
      }
      timesIfNeeded();
      cs.tokens.push({ k: 'num', parts: [d], neg: false });
    },
    dot() {
      if (cs.done) fresh();
      const t = lastTok();
      if (t && t.k === 'num') {
        if (t.tf || t.parts.length > 1 || t.parts[0].includes('.')) return false;
        t.parts[0] += '.';
        return;
      }
      timesIfNeeded();
      cs.tokens.push({ k: 'num', parts: ['0.'], neg: false });
    },
    // a b/c key: 3 → 3⁄▢ ; 3⁄5 → 3 5⁄▢
    frac() {
      if (cs.done) return false;
      const t = lastTok();
      if (!t || t.k !== 'num' || t.tf) return false;
      const p = t.parts;
      if (p.length === 1 && !p[0].includes('.')) { p.push(''); return; }
      if (p.length === 2 && p[1] !== '') { t.parts = [p[0], p[1], '']; return; }
      return false;
    },
    // Tape-measure keys: 3 then 5⁄8 → 3 5⁄8 in one tap. Tapping another swaps the fraction.
    tape(n, d) {
      if (cs.done) fresh();
      const t = lastTok();
      if (t && t.k === 'num') {
        const p = t.parts;
        if (p.length === 1 && p[0].includes('.')) return false;
        let whole = p.length === 3 || p.length === 1 || p[1] === '' ? p[0] : null; // 3, 3 ▢⁄▢, 3⁄▢ keep their 3
        if (whole === '0') whole = null;
        t.parts = whole === null ? [n, d] : [whole, n, d];
        t.tf = true;
        return;
      }
      timesIfNeeded();
      cs.tokens.push({ k: 'num', parts: [n, d], neg: false, tf: true });
    },
    op(o) {
      if (cs.done) {
        if (cs.result) fromResult();
        else { fresh(); if (o !== '−') return false; }
      }
      const t = lastTok();
      if (incomplete(t)) return false;
      if (!t || t.k === 'lp') {
        if (o !== '−') return false;
        cs.tokens.push({ k: 'op', v: '−' });
        return;
      }
      if (t.k === 'op') {
        if (o === '−' && t.v !== '−' && t.v !== '+') { cs.tokens.push({ k: 'op', v: '−' }); return; } // 5 × −3
        while (lastTok() && lastTok().k === 'op') cs.tokens.pop();
        const before = lastTok();
        if (!before || before.k === 'lp') { if (o === '−') cs.tokens.push({ k: 'op', v: '−' }); return; }
      }
      cs.tokens.push({ k: 'op', v: o });
    },
    postfix(kind, v) {
      if (cs.done) { if (!cs.result) return false; fromResult(); }
      if (!endsOperand(lastTok())) return false;
      cs.tokens.push(kind === 'pct' ? { k: 'pct' } : { k: 'post', v });
    },
    open(fn = null) {
      if (cs.done) fresh();
      if (incomplete(lastTok())) return false;
      timesIfNeeded();
      cs.tokens.push({ k: 'lp', fn });
    },
    close() {
      if (cs.done || openCount(cs.tokens) <= 0 || !endsOperand(lastTok())) return false;
      cs.tokens.push({ k: 'rp' });
    },
    konst(v) {
      if (cs.done) fresh();
      if (incomplete(lastTok())) return false;
      timesIfNeeded();
      cs.tokens.push({ k: 'const', v });
    },
    powerOf(base) { // eˣ and 10ˣ → e^( and 10^(
      if (cs.done) fresh();
      if (incomplete(lastTok())) return false;
      timesIfNeeded();
      cs.tokens.push(base === 'e' ? { k: 'const', v: 'e' } : { k: 'num', parts: ['10'], neg: false });
      cs.tokens.push({ k: 'op', v: '^' }, { k: 'lp', fn: null });
    },
    negate() {
      if (cs.done) { if (!cs.result) return false; fromResult(); }
      const t = lastTok();
      if (t && (t.k === 'num' || t.k === 'val')) { t.neg = !t.neg; return; }
      if (t && t.k === 'op' && t.v === '−' && isUnary(cs.tokens, cs.tokens.length - 1)) { cs.tokens.pop(); return; }
      if (!t || t.k === 'op' || t.k === 'lp') { cs.tokens.push({ k: 'op', v: '−' }); return; }
      return false;
    },
    back() {
      if (cs.done) { // bring the last expression back to edit it
        const prev = cs.prev;
        fresh();
        if (prev) cs.tokens = prev;
        return;
      }
      const t = lastTok();
      if (!t) return false;
      if (t.k === 'num' && t.tf) { // 3 5⁄8 → 3
        if (t.parts.length === 3) { t.parts = [t.parts[0]]; delete t.tf; } else cs.tokens.pop();
        return;
      }
      if (t.k === 'num') {
        const i = t.parts.length - 1;
        if (t.parts[i] === '') { t.parts.pop(); return; }
        t.parts[i] = t.parts[i].slice(0, -1);
        if (i === 0 && t.parts[0] === '') cs.tokens.pop();
        return;
      }
      cs.tokens.pop();
    },
    clear() { fresh(); cs.result = null; },
    equals() {
      if (cs.done || !cs.tokens.length) return false;
      const toks = C.trimTrailing(cs.tokens);
      if (!toks.length) return false;
      try {
        const x = C.evaluate(toks, { deg: settings.deg });
        const frac = C.hasFraction(toks);
        cs.prev = cs.tokens;
        cs.exprHTML = tokensHTML(toks, true) + ' =';
        cs.result = { x, frac };
        cs.done = true;
        cs.view = null;
        addHistory({ m: 'c', e: cs.exprHTML, x: ser(x), f: frac, t: Date.now() });
      } catch (e) {
        if (!(e instanceof C.CalcError)) console.error(e);
        cs.error = e instanceof C.CalcError ? e.message : 'Error';
        return false;
      }
    },
    insert(v) { // a value from memory or history
      if (cs.done) fresh();
      const t = lastTok();
      if (t && (t.k === 'num' || t.k === 'val')) cs.tokens.pop();
      else timesIfNeeded();
      cs.tokens.push({ k: 'val', x: v.x, frac: v.frac, neg: false });
    },
  };

  const FN_KEYS = { sin: 1, cos: 1, tan: 1, asin: 1, acos: 1, atan: 1, ln: 1, log: 1, '√': 1, '∛': 1 };
  function calcKey(k) {
    const hadError = !!cs.error;
    cs.error = null;
    let r;
    if (/^\d$/.test(k)) r = actions.digit(k);
    else if (/^\d+\/\d+$/.test(k)) r = actions.tape(...k.split('/'));
    else if (FN_KEYS[k]) r = actions.open(k);
    else switch (k) {
      case '.': r = actions.dot(); break;
      case 'frac': r = actions.frac(); break;
      case '+': case '−': case '×': case '÷': case '^': r = actions.op(k); break;
      case 'pct': r = actions.postfix('pct'); break;
      case 'sq': r = actions.postfix('post', '²'); break;
      case 'inv': r = actions.postfix('post', '⁻¹'); break;
      case 'fact': r = actions.postfix('post', '!'); break;
      case '(': r = actions.open(); break;
      case ')': r = actions.close(); break;
      case 'π': case 'e': r = actions.konst(k); break;
      case 'exp': r = actions.powerOf('e'); break;
      case 'pow10': r = actions.powerOf('10'); break;
      case 'neg': r = actions.negate(); break;
      case 'back': r = hadError ? undefined : actions.back(); break;
      case 'ac': r = actions.clear(); break;
      case '=': r = actions.equals(); break;
      case 'fn':
        settings.sci = !settings.sci; if (settings.sci) settings.tape = false; saveSettings(); applyPanels(); break;
      case 'tape':
        settings.tape = !settings.tape; if (settings.tape) settings.sci = false; saveSettings(); applyPanels(); break;
      case 'deg':
        settings.deg = !settings.deg; saveSettings(); break;
    }
    if (r === false) shake(cs.error ? $('#cRes') : $('#cDisplay'));
    renderCalc();
    saveSoon();
  }

  /* ---------- calc rendering ---------- */
  const FN_LABEL = { sin: 'sin', cos: 'cos', tan: 'tan', asin: 'sin⁻¹', acos: 'cos⁻¹', atan: 'tan⁻¹', ln: 'ln', log: 'log', '√': '√', '∛': '∛' };
  const groupTyped = (s) => { const [i, f] = s.split('.'); return C.group(i) + (f !== undefined ? '.' + f : ''); };
  const part = (s) => (s === '' ? '<span class="ph"></span>' : C.group(s));

  function numHTML(t) {
    const p = t.parts, sg = t.neg ? '−' : '';
    if (p.length === 1) return sg + groupTyped(p[0]);
    const f = `<span class="fr"><sup>${part(p[p.length - 2])}</sup>⁄<sub>${part(p[p.length - 1])}</sub></span>`;
    return sg + (p.length === 3 ? C.group(p[0]) + '<span class="sp"></span>' : '') + f;
  }

  function tokensHTML(toks, closeAll) {
    let h = '';
    toks.forEach((t, i) => {
      const afterOp = i > 0 && toks[i - 1].k === 'op';
      switch (t.k) {
        case 'num': { const s = numHTML(t); h += t.neg && afterOp ? '(' + s + ')' : s; break; }
        case 'val': {
          const x = t.neg ? C.neg(t.x) : t.x;
          const s = valueHTML(x, t.frac);
          h += C.sign(x) < 0 && afterOp ? '(' + s + ')' : s;
          break;
        }
        case 'const': h += t.v; break;
        case 'op':
          if (t.v === '^') h += '<span class="o">^</span>';
          else if (t.v === '−' && isUnary(toks, i)) h += '−';
          else h += `<span class="o">${t.v}</span>`;
          break;
        case 'lp': h += (t.fn ? FN_LABEL[t.fn] : '') + '('; break;
        case 'rp': h += ')'; break;
        case 'pct': h += '%'; break;
        case 'post': h += t.v; break;
      }
    });
    const open = openCount(toks);
    if (open > 0) h += closeAll ? ')'.repeat(open) : `<span class="gh">${')'.repeat(open)}</span>`;
    return h;
  }

  function preview() {
    const toks = C.trimTrailing(cs.tokens);
    if (!toks.length) return null;
    if (toks.length === 1 && toks[0].k === 'num' && toks[0].parts.length === 1) return null;
    try { return { x: C.evaluate(toks, { deg: settings.deg }), frac: C.hasFraction(toks) }; } catch (_) { return null; }
  }
  function currentValue() {
    if (cs.done) return cs.result;
    const toks = C.trimTrailing(cs.tokens);
    if (!toks.length) return null;
    try { return { x: C.evaluate(toks, { deg: settings.deg }), frac: C.hasFraction(toks) }; } catch (_) { return null; }
  }

  // How to show a value: main line, secondary line, what each one copies, and which chips apply.
  function present(v) {
    const dec = C.fmtDec(v.x);
    if (C.isInt(v.x)) return { main: dec, copy: dec, alt: '', chips: false };
    const fr = C.toFrac(v.x, settings.prec);
    const wantFrac = cs.view ? cs.view === 'frac' : v.frac;
    if (wantFrac && fr) return { main: fracHTML(fr), copy: C.fracText(fr), alt: '= ' + dec, altCopy: dec, chips: true, isFrac: true };
    return { main: dec, copy: dec, alt: v.frac && fr ? fracHTML(fr) : '', altCopy: v.frac && fr ? C.fracText(fr) : '', chips: true, isFrac: false };
  }

  const PRECS = [0, 2, 4, 8, 16, 32, 64];
  function renderCalc() {
    const disp = $('#cDisplay'), exprEl = $('#cExpr'), resEl = $('#cRes'), altEl = $('#cAlt');
    const fd = $('#fdChip'), pc = $('#precChip');
    disp.classList.toggle('done', cs.done);
    resEl.classList.remove('err');
    let p = null;

    if (cs.done) {
      exprEl.innerHTML = cs.exprHTML;
      p = present(cs.result);
      resEl.innerHTML = p.main;
      altEl.innerHTML = p.alt;
    } else {
      exprEl.innerHTML = cs.tokens.length ? tokensHTML(cs.tokens) : '<span class="zero">0</span>';
      if (cs.error) {
        resEl.textContent = cs.error;
        resEl.classList.add('err');
        altEl.innerHTML = '';
      } else {
        const pv = preview();
        p = pv && present(pv);
        resEl.innerHTML = p ? '= ' + p.main : '';
        altEl.innerHTML = p ? p.alt : '';
      }
    }

    setCopy(resEl, p && p.copy);
    setCopy(altEl, p && p.altCopy);

    const showChips = !!(p && p.chips);
    fd.hidden = !showChips;
    pc.hidden = !(showChips && p.isFrac);
    if (showChips) fd.textContent = p.isFrac ? '⇄ Decimal' : '⇄ Fraction';
    pc.textContent = settings.prec ? `Nearest 1/${settings.prec}` : 'Exact';
    const altRow = altEl.parentElement;
    altRow.classList.toggle('empty', !showChips && !altEl.innerHTML);

    // Size the two lines to the space the display really has (short phones, f(x) panel open).
    const room = disp.clientHeight - 4 - altRow.offsetHeight;
    if (cs.done) {
      fit(exprEl, room < 120 ? 16 : 22, 13);
      fit(resEl, 76, 24, room - exprEl.offsetHeight);
    } else {
      fit(resEl, 28, 16);
      fit(exprEl, 56, 22, room - resEl.offsetHeight);
      exprEl.scrollLeft = exprEl.scrollWidth;
    }
    const open = cs.done ? 0 : openCount(cs.tokens), rp = $('#rpKey');
    if (open > 0) rp.dataset.open = open; else delete rp.dataset.open;
    $('#degKey').textContent = settings.deg ? 'DEG' : 'RAD';
    renderMemory();
  }

  // Only one extra panel at a time: f(x) or the tape fractions.
  function applyPanels() {
    if (settings.sci && settings.tape) settings.tape = false;
    app.classList.toggle('panel-open', settings.sci || settings.tape);
    $('#sci').hidden = !settings.sci;
    $('#tape').hidden = !settings.tape;
    $('#fnKey').classList.toggle('on', settings.sci);
    $('#tapeKey').classList.toggle('on', settings.tape);
  }

  // Tape fractions in the order they sit on a tape: 1⁄16 … 15⁄16, then a b⁄c for anything else.
  (function buildTape() {
    let h = '';
    for (let i = 1; i < 16; i++) {
      let n = i, d = 16;
      while (n % 2 === 0) { n /= 2; d /= 2; }
      const tick = d <= 4 ? ' big' : d === 8 ? ' mid' : '';
      h += `<button class="k${tick}" data-k="${n}/${d}" aria-label="${n}/${d}"><span class="tf"><sup>${n}</sup>⁄<sub>${d}</sub></span></button>`;
    }
    h += '<button class="k abc" data-k="frac" aria-label="Type any fraction"><span class="ab">a<sup>b</sup>⁄<sub>c</sub></span></button>';
    $('#tape').innerHTML = h;
  })();

  $('#fdChip').addEventListener('click', () => {
    const v = cs.done ? cs.result : preview();
    if (!v) return;
    const showingFrac = present(v).isFrac;
    cs.view = showingFrac ? 'dec' : 'frac';
    if (!showingFrac && !C.toFrac(v.x, settings.prec)) {
      // No tidy exact fraction (e.g. π): fall back to nearest 1/16 so the button always does something.
      settings.prec = 16; saveSettings();
      toast('Rounded to nearest 1/16');
    }
    renderCalc();
    saveSoon();
  });
  $('#precChip').addEventListener('click', () => {
    settings.prec = PRECS[(PRECS.indexOf(settings.prec) + 1) % PRECS.length];
    saveSettings();
    renderCalc();
  });

  /* ---------- memory (3 slots) ---------- */
  function renderMemory() {
    document.querySelectorAll('.slot').forEach((el) => {
      const m = memory[+el.dataset.slot];
      el.classList.toggle('empty', !m);
      el.querySelector('.val').innerHTML = m ? valueHTML(des(m.x), m.f) : 'tap to save';
    });
  }
  function memSave(i) {
    const v = currentValue();
    if (!v) { shake($('#mem')); toast('Nothing to save yet'); return; }
    memory[i] = { x: ser(v.x), f: v.frac };
    store.set('memory', memory);
    renderMemory();
    const el = document.querySelector(`.slot[data-slot="${i}"]`);
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 350);
    toast(`Saved to M${i + 1}`);
  }
  function memRecall(i) {
    const m = memory[i];
    cs.error = null;
    actions.insert({ x: des(m.x), frac: m.f });
    renderCalc();
    saveSoon();
  }

  let memTarget = -1;
  function openMemSheet(i) {
    memTarget = i;
    const m = memory[i];
    $('#memTitle').innerHTML = `M${i + 1}<b>${valueHTML(des(m.x), m.f)}</b>`;
    $('#memScrim').classList.add('open');
  }
  $('#memScrim').addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a && e.target !== e.currentTarget) return;
    $('#memScrim').classList.remove('open');
    if (!a) return;
    const i = memTarget;
    if (a.dataset.a === 'recall') memRecall(i);
    else if (a.dataset.a === 'replace') memSave(i);
    else if (a.dataset.a === 'clear') { memory[i] = null; store.set('memory', memory); renderMemory(); toast(`Cleared M${i + 1}`); }
  });

  // Tap: save if empty, recall if full. Long-press: options.
  (function bindSlots() {
    let timer = null, longFired = false, slot = null;
    const mem = $('#mem');
    mem.addEventListener('pointerdown', (e) => {
      slot = e.target.closest('.slot');
      if (!slot) return;
      e.preventDefault();
      slot.classList.add('down');
      longFired = false;
      const i = +slot.dataset.slot;
      timer = setTimeout(() => {
        timer = null;
        if (memory[i]) { longFired = true; slot.classList.remove('down'); openMemSheet(i); }
      }, 450);
    });
    const end = (fire) => () => {
      if (!slot) return;
      slot.classList.remove('down');
      if (timer) { clearTimeout(timer); timer = null; }
      if (fire && !longFired) {
        const i = +slot.dataset.slot;
        if (memory[i]) memRecall(i); else memSave(i);
      }
      slot = null;
    };
    mem.addEventListener('pointerup', end(true));
    mem.addEventListener('pointercancel', end(false));
    mem.addEventListener('pointerleave', end(false));
    mem.addEventListener('contextmenu', (e) => e.preventDefault());
  })();

  /* =====================================================================
     Timecode
     ===================================================================== */
  const ts = { entry: '', acc: null, op: null, tape: '', done: false, result: null, error: null };
  const rate = () => C.rateById(settings.rate);
  const isMul = () => ts.op === '×' || ts.op === '÷';

  function entryValue() {
    if (isMul()) return parseInt(ts.entry || '0', 10);
    if (settings.unit === 'tc') return C.tcToFrames(C.digitsToTC(ts.entry), rate());
    return parseInt(ts.entry || '0', 10);
  }
  const fmtFrames = (f) => (f < 0 ? '−' : '') + C.group(String(Math.abs(f)));
  const fmtMain = (f) => (settings.unit === 'tc' ? C.framesToTCString(f, rate()) : fmtFrames(f));
  const fmtUnit = (f) => (settings.unit === 'tc' ? C.framesToTCString(f, rate()) : fmtFrames(f) + ' fr');
  const fmtEntry = () => (isMul() ? C.group(ts.entry || '0') : fmtUnit(entryValue()));

  function applyOp(a, op, v) {
    switch (op) {
      case '+': return a + v;
      case '−': return a - v;
      case '×': return Math.round(a * v);
      case '÷':
        if (v === 0) throw new C.CalcError('Can’t divide by 0');
        return Math.round(a / v);
    }
    return v;
  }
  function tReset() { ts.entry = ''; ts.acc = null; ts.op = null; ts.tape = ''; ts.done = false; ts.result = null; }

  function tcKey(k) {
    ts.error = null;
    let r;
    try { r = tcAction(k); } catch (e) {
      if (!(e instanceof C.CalcError)) console.error(e);
      ts.error = e.message || 'Error';
      r = false;
    }
    if (r === false) shake($('#tDisplay'));
    renderTC();
    saveSoon();
  }

  function tcAction(k) {
    if (/^\d+$/.test(k)) {
      if (ts.done || (ts.acc !== null && !ts.op)) tReset();
      const max = isMul() ? 6 : settings.unit === 'tc' ? 8 : 9;
      let e = ts.entry + k;
      e = settings.unit === 'tc' && !isMul() ? e.replace(/^0+/, '') : e.replace(/^0+(?=\d)/, '');
      if (e.length > max) return false;
      ts.entry = e;
      return;
    }
    switch (k) {
      case 'ac': tReset(); return;
      case 'back':
        if (ts.done) { tReset(); return; }
        if (ts.entry) { ts.entry = ts.entry.slice(0, -1); return; }
        if (ts.op) { ts.op = null; return; }
        if (ts.acc !== null) { tReset(); return; }
        return false;
      case '+': case '−': case '×': case '÷': {
        if (ts.done) {
          ts.acc = ts.result; ts.tape = fmtUnit(ts.result);
          ts.done = false; ts.result = null; ts.entry = ''; ts.op = k;
          return;
        }
        if (ts.entry === '') {
          if (ts.acc === null) return false;
          if (!ts.op) ts.tape = fmtUnit(ts.acc);
          ts.op = k; // change operator
          return;
        }
        const v = entryValue();
        if (ts.acc === null || !ts.op) { ts.acc = v; ts.tape = fmtEntry(); }
        else { ts.tape += ` ${ts.op} ${fmtEntry()}`; ts.acc = applyOp(ts.acc, ts.op, v); }
        ts.op = k; ts.entry = '';
        return;
      }
      case '=': {
        if (ts.done) return false;
        let result, expr;
        if (ts.op && ts.entry !== '') { result = applyOp(ts.acc, ts.op, entryValue()); expr = `${ts.tape} ${ts.op} ${fmtEntry()}`; }
        else if (ts.op) { result = ts.acc; expr = ts.tape; }
        else if (ts.entry !== '') { result = entryValue(); expr = fmtEntry(); }
        else if (ts.acc !== null) { result = ts.acc; expr = fmtUnit(ts.acc); }
        else return false;
        ts.tape = expr + ' =';
        ts.result = result; ts.done = true; ts.acc = null; ts.op = null; ts.entry = '';
        addHistory({ m: 't', e: expr, fr: result, r: settings.rate, u: settings.unit, t: Date.now() });
        return;
      }
    }
  }

  // Typed TC: digits fill from the right; untyped places stay dim.
  function typedTC(entry, r) {
    const d = entry.padStart(8, '0');
    const firstTyped = 8 - entry.length;
    let h = '';
    for (let i = 0; i < 8; i++) {
      if (i && i % 2 === 0) {
        const sep = i === 6 && r.drop ? ';' : ':';
        h += i > firstTyped ? sep : `<span class="dz">${sep}</span>`;
      }
      h += i >= firstTyped ? d[i] : `<span class="dz">${d[i]}</span>`;
    }
    return h;
  }

  function renderTC() {
    const r = rate();
    $('#rateLabel').textContent = r.label;
    $('#rateSel').value = r.id;
    document.querySelectorAll('#unitSeg button').forEach((b) => b.classList.toggle('on', b.dataset.unit === settings.unit));

    const tape = $('#tTape'), main = $('#tMain');
    let cur = null, mainHTML;
    if (ts.done) {
      mainHTML = fmtMain(ts.result);
      cur = ts.result;
      tape.textContent = ts.tape;
    } else {
      tape.textContent = ts.tape ? `${ts.tape}${ts.op ? ' ' + ts.op : ''}` : '';
      if (isMul()) {
        mainHTML = `<span class="o">${ts.op}</span>` + (ts.entry ? C.group(ts.entry) : '<span class="dz">0</span>');
        cur = ts.entry ? applyOpSafe(ts.acc, ts.op, entryValue()) : null;
      } else if (ts.entry !== '') {
        mainHTML = settings.unit === 'tc' ? typedTC(ts.entry, r) : C.group(ts.entry);
        cur = entryValue();
      } else if (ts.acc !== null && !ts.op) {
        mainHTML = fmtMain(ts.acc);
        cur = ts.acc;
      } else {
        mainHTML = settings.unit === 'tc' ? typedTC('', r) : '<span class="dz">0</span>';
        cur = ts.op ? null : 0;
      }
    }
    if (ts.error) { main.textContent = ts.error; main.classList.add('err'); }
    else { main.innerHTML = mainHTML; main.classList.remove('err'); }
    // While typing “× 3” the big number is the 3, not a result.
    const shown = ts.done || (ts.entry !== '' && !isMul()) || (ts.acc !== null && !ts.op);
    setCopy(main, !ts.error && shown && cur !== null ? fmtMain(cur) : null);

    const rows = [];
    const dash = '—';
    if (settings.unit === 'tc') rows.push(['Frames', cur === null ? dash : fmtFrames(cur)]);
    else rows.push(['Timecode', cur === null ? dash : C.framesToTCString(cur, r)]);
    rows.push(['Real time', cur === null ? dash : C.realTime(cur, r)]);
    rows.push(['35mm ft+fr', cur === null ? dash : C.feet35(cur)]);
    const reads = $('#tReads');
    reads.innerHTML = rows.map(([a, b]) => (b === dash ? `<dt>${a}</dt><dd>${b}</dd>`
      : `<dt ${copyAttr(b)}>${a}</dt><dd ${copyAttr(b)}>${COPY_ICON}${b}</dd>`)).join('');
    const room = $('#tDisplay').clientHeight - 4 - tape.offsetHeight - reads.offsetHeight - 16;
    fit(main, 60, 24, room);
    tape.scrollLeft = tape.scrollWidth;
  }
  function applyOpSafe(a, op, v) { try { return applyOp(a, op, v); } catch (_) { return null; } }

  // Rate picker
  (function initRates() {
    const sel = $('#rateSel');
    sel.innerHTML = C.RATES.map((r) => `<option value="${r.id}">${r.label}</option>`).join('');
    sel.addEventListener('change', () => {
      const old = rate();
      settings.rate = sel.value;
      const nw = rate();
      // Working in TC: keep the timecode, recount frames. Working in frames: keep the frame count.
      if (settings.unit === 'tc') {
        const conv = (f) => (f === null ? null : C.tcToFrames(C.framesToTC(f, old), nw));
        ts.acc = conv(ts.acc);
        ts.result = conv(ts.result);
      }
      if (ts.done) ts.tape = '';
      saveSettings();
      renderTC();
      saveSoon();
    });
  })();

  $('#unitSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-unit]');
    if (!b || b.dataset.unit === settings.unit) return;
    // Convert what's being typed so the value stays the same.
    if (ts.entry && !isMul()) {
      const f = entryValue();
      settings.unit = b.dataset.unit;
      ts.entry = settings.unit === 'tc' ? C.framesToDigits(f, rate()) : String(f);
    } else settings.unit = b.dataset.unit;
    saveSettings();
    renderTC();
    saveSoon();
  });

  /* =====================================================================
     Invoice: Venmo fee, ACH fee, sales tax
     ===================================================================== */
  const inv = { toks: [], done: false }; // toks: the sum as typed, e.g. ['2', '×', '85', '+', '40']
  const INV_OPS = new Set(['+', '−', '×', '÷']);
  const centsText = (c) => (c % 100 ? (c / 100).toFixed(2) : String(c / 100));

  function invKey(k) {
    if (invAction(k) === false) shake($('#iDisplay'));
    renderInv();
    saveSoon();
  }
  function invAction(k) {
    const t = inv.toks;
    if (/^\d+$/.test(k) || k === '.') {
      if (inv.done) { t.length = 0; inv.done = false; }
      const starting = !t.length || INV_OPS.has(t[t.length - 1]);
      const cur = starting ? '' : t[t.length - 1];
      let e = cur + k;
      if (k === '.') { if (cur.includes('.')) return false; if (!cur) e = '0.'; }
      else e = e.replace(/^0+(?=\d)/, '');
      const [i, d = ''] = e.split('.');
      if (i.length > 7 || d.length > 3) return false; // 3 places, for hours like 1.375
      if (starting) t.push(e); else t[t.length - 1] = e;
      return;
    }
    if (INV_OPS.has(k)) {
      if (!t.length) return false;
      if (inv.done) { inv.toks = [centsText(C.sumCents(t)), k]; inv.done = false; return; } // carry on from the total
      if (INV_OPS.has(t[t.length - 1])) t[t.length - 1] = k; else t.push(k);
      return;
    }
    switch (k) {
      case 'ac': inv.toks = []; inv.done = false; return;
      case 'back': {
        if (!t.length) return false;
        const reopen = inv.done && t.length > 1; // after =, first bring the sum back to edit it
        inv.done = false;
        if (reopen) return;
        const last = t.pop();
        if (!INV_OPS.has(last) && last.length > 1) t.push(last.slice(0, -1));
        return;
      }
      case '=': { // results are already live; = files them in the history
        if (inv.done) return false;
        let cents;
        try { cents = C.sumCents(t); } catch (e) { toast(e.message); return false; }
        if (!(cents > 0)) return false;
        if (INV_OPS.has(t[t.length - 1])) t.pop();
        inv.done = true;
        const f = C.feeById(settings.fee);
        addHistory({ m: 'i', k: f.id, a: cents, bp: f.bp, fl: f.flat, e: t.slice(), t: Date.now() });
        toast('Saved to history');
      }
    }
  }
  const sumHTML = (toks) => toks.map((s) => (INV_OPS.has(s) ? `<span class="o">${s}</span>` : groupTyped(s))).join('');

  function renderInv() {
    const f = C.feeById(settings.fee), $$ = C.fmtMoney;
    document.querySelectorAll('#feeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.fee === f.id));
    const disp = $('#iDisplay'), expr = $('#iExpr'), main = $('#iMain'), reads = $('#iReads');
    const isSum = inv.toks.length > 1;
    let total = null, bad = false;
    try { total = C.sumCents(inv.toks); } catch (_) { bad = true; } // e.g. ÷ 0 while still typing 0.5
    const a = total > 0 ? total : 0; // no fee to show on nothing or less

    disp.classList.toggle('done', inv.done);
    expr.innerHTML = isSum ? sumHTML(inv.toks) + (inv.done ? ' =' : '') : '';
    main.innerHTML = bad ? '<span class="dz">—</span>'
      : total === null ? '<span class="dz">$0</span>'
        : isSum || inv.done ? $$(total) : '$' + groupTyped(inv.toks[0]);
    setCopy(main, total === null ? null : $$(total));

    // One line for the reverse question, so the amount and the sum keep their room.
    const row = (label, value, cls = '', copy = value) => (a
      ? `<div class="ir ${cls}" ${copyAttr(copy)}><span>${label}</span><b>${COPY_ICON}${value}</b></div>`
      : `<div class="ir ${cls}"><span>${label}</span><b>—</b></div>`);
    const amt = a ? $$(a) : 'it all', fee = C.feeOn(a, f);
    if (f.tax) {
      const pre = C.beforeTax(a, f.bp);
      reads.innerHTML = row('Sales tax', $$(fee)) + row('Total with tax', $$(a + fee), 'big')
        + row('If tax is included', `${$$(pre)} + <span ${copyAttr($$(a - pre))}>${$$(a - pre)}</span>`, 'alt2', $$(pre));
    } else {
      reads.innerHTML = row(f.label + ' fee', $$(fee)) + row('You receive', $$(a - fee), 'big')
        + row(`To keep ${amt}, invoice`, $$(a ? C.grossFor(a, f) : 0), 'alt2');
    }
    fit(main, 64, 26, disp.clientHeight - 4 - reads.offsetHeight - expr.offsetHeight);
    expr.scrollLeft = expr.scrollWidth;
  }

  $('#feeSeg').innerHTML = C.FEES.map((f) => `<button data-fee="${f.id}"><b>${f.label}</b><small>${f.rate}</small></button>`).join('');
  $('#feeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-fee]');
    if (!b || b.dataset.fee === settings.fee) return;
    settings.fee = b.dataset.fee;
    inv.done = false; // same amount, new sum: = can save this one too
    saveSettings();
    renderInv();
    saveSoon();
  });

  /* =====================================================================
     History
     ===================================================================== */
  const sheet = $('#histSheet');
  function fmtTime(t) {
    const d = new Date(t), now = new Date();
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === now.toDateString() ? time : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + time;
  }
  function renderHistory() {
    const list = $('#histList');
    if (!history.length) {
      list.innerHTML = '<li class="empty-note">No calculations yet.<br>Your last 50 will show up here.</li>';
      return;
    }
    const copyBtn = (text) => `<button class="hcopy" ${copyAttr(text)}>${COPY_ICON}</button>`;
    list.innerHTML = history.map((h, i) => {
      if (h.m === 't') {
        const r = C.rateById(h.r) || rate();
        return `<li><button class="hitem" data-i="${i}">
          <div class="h-top"><span class="h-tag tc">${r.label}</span><span class="h-expr"><span>${escapeHTML(h.e)} =</span></span></div>
          <span class="h-res"><span class="mono">${C.framesToTCString(h.fr, r)}</span></span>
          <span class="h-sub">${fmtFrames(h.fr)} fr · ${fmtTime(h.t)}</span></button>${copyBtn(C.framesToTCString(h.fr, r))}</li>`;
      }
      if (h.m === 'i') {
        const f = { ...(C.feeById(h.k) || C.FEES[0]), bp: h.bp, flat: h.fl }; // the rate it was worked out with
        const fee = C.feeOn(h.a, f), res = C.fmtMoney(f.tax ? h.a + fee : h.a - fee);
        return `<li><button class="hitem" data-i="${i}">
          <div class="h-top"><span class="h-tag inv">${f.label}</span><span class="h-expr"><span>${h.e && h.e.length > 1 ? sumHTML(h.e) + ' = ' : ''}${C.fmtMoney(h.a)}</span></span></div>
          <span class="h-res">${res}</span>
          <span class="h-sub">${f.tax ? 'tax' : 'fee'} ${C.fmtMoney(fee)} · ${fmtTime(h.t)}</span></button>${copyBtn(res)}</li>`;
      }
      const v = { x: des(h.x), frac: h.f };
      const fr = h.f && !C.isInt(v.x) ? C.toFrac(v.x, settings.prec) : null;
      return `<li><button class="hitem" data-i="${i}">
        <div class="h-top"><span class="h-tag">${fmtTime(h.t)}</span><span class="h-expr"><span>${h.e}</span></span></div>
        <span class="h-res">${fr ? fracHTML(fr) : C.fmtDec(v.x)}</span>
        ${fr ? `<span class="h-sub">= ${C.fmtDec(v.x)}</span>` : ''}</button>${copyBtn(fr ? C.fracText(fr) : C.fmtDec(v.x))}</li>`;
    }).join('');
  }
  const escapeHTML = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function openHistory() { renderHistory(); sheet.classList.add('open'); sheet.setAttribute('aria-hidden', 'false'); $('#histList').scrollTop = 0; }
  function closeHistory() { sheet.classList.remove('open'); sheet.setAttribute('aria-hidden', 'true'); }
  $('#histBtn').addEventListener('click', openHistory);
  $('#histClose').addEventListener('click', closeHistory);
  $('#histClear').addEventListener('click', () => {
    if (!history.length) return;
    if (!confirm('Clear all history?')) return;
    history = [];
    store.set('history', history);
    renderHistory();
  });
  $('#histList').addEventListener('click', (e) => {
    const b = e.target.closest('.hitem');
    if (!b) return;
    const h = history[+b.dataset.i];
    if (!h) return;
    if (h.m === 't') {
      setMode('tc');
      settings.rate = C.rateById(h.r) ? h.r : settings.rate;
      saveSettings();
      tReset();
      ts.result = h.fr; ts.done = true; ts.tape = h.e + ' =';
      renderTC();
    } else if (h.m === 'i') {
      if (C.feeById(h.k)) settings.fee = h.k;
      inv.toks = h.e ? h.e.slice() : [centsText(h.a)];
      inv.done = true;
      setMode('inv');
    } else {
      setMode('calc');
      const v = { x: des(h.x), frac: h.f };
      const t = lastTok();
      if (!cs.done && t && (t.k === 'op' || t.k === 'lp')) actions.insert(v); // drop it into the expression
      else { fresh(); cs.result = v; cs.done = true; cs.exprHTML = h.e; cs.prev = null; }
      renderCalc();
    }
    saveSoon();
    closeHistory();
  });

  /* =====================================================================
     Mode, keys, keyboard, session
     ===================================================================== */
  const RENDER = { calc: renderCalc, tc: renderTC, inv: renderInv };
  function setMode(m) {
    if (!RENDER[m]) m = 'calc';
    settings.mode = m;
    app.dataset.mode = m;
    document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
    saveSettings();
    RENDER[m]();
  }
  $('#modeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b) setMode(b.dataset.mode);
  });

  // Keys fire on touch-down for an instant response.
  const pressed = new Map();
  function bindPad(el, handler) {
    el.addEventListener('pointerdown', (e) => {
      const b = e.target.closest('[data-k]');
      if (!b || !el.contains(b)) return;
      e.preventDefault();
      b.classList.add('down');
      pressed.set(e.pointerId, b);
      handler(b.dataset.k);
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  const release = (e) => { const b = pressed.get(e.pointerId); if (b) { b.classList.remove('down'); pressed.delete(e.pointerId); } };
  document.addEventListener('pointerup', release);
  document.addEventListener('pointercancel', release);
  bindPad($('#cPad'), calcKey);
  bindPad($('#sci'), calcKey);
  bindPad($('#tape'), calcKey);
  bindPad($('#tPad'), tcKey);
  bindPad($('#iPad'), invKey);

  // Hardware keyboard (iPad / Mac).
  const KEYMAP = { '*': '×', x: '×', '/': '÷', '-': '−', '+': '+', Enter: '=', '=': '=', Backspace: 'back', Escape: 'ac', Delete: 'ac', '.': '.', ',': '.', '(': '(', ')': ')', '%': 'pct', '^': '^', f: 'frac', '_': 'frac' };
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (sheet.classList.contains('open')) { if (e.key === 'Escape') closeHistory(); return; }
    if ($('#memScrim').classList.contains('open')) { if (e.key === 'Escape') $('#memScrim').classList.remove('open'); return; }
    const k = /^\d$/.test(e.key) ? e.key : KEYMAP[e.key];
    if (!k) return;
    e.preventDefault();
    const pad = $({ calc: '#cPad', tc: '#tPad', inv: '#iPad' }[settings.mode]);
    const b = pad.querySelector(`[data-k="${CSS.escape(k)}"]`);
    if (b) { b.classList.add('down'); setTimeout(() => b.classList.remove('down'), 90); }
    if (settings.mode === 'calc') calcKey(k);
    else if (b) (settings.mode === 'tc' ? tcKey : invKey)(k);
  });

  // Remember what was on screen, so reopening the app picks up where you left off.
  let saveTimer = null;
  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveSession, 250);
  }
  function serTok(t) { return t.k === 'val' ? { ...t, x: ser(t.x) } : t; }
  function desTok(t) { return t.k === 'val' ? { ...t, x: des(t.x) } : t; }
  function saveSession() {
    store.set('session', {
      c: {
        tokens: cs.tokens.map(serTok), done: cs.done, exprHTML: cs.exprHTML, view: cs.view,
        result: cs.result && { x: ser(cs.result.x), f: cs.result.frac },
        prev: cs.prev && cs.prev.map(serTok),
      },
      t: { entry: ts.entry, acc: ts.acc, op: ts.op, tape: ts.tape, done: ts.done, result: ts.result },
      i: inv,
    });
  }
  function loadSession() {
    const s = store.get('session', null);
    if (!s) return;
    try {
      const c = s.c;
      cs.tokens = (c.tokens || []).map(desTok);
      cs.done = !!c.done && !!c.result;
      cs.exprHTML = c.exprHTML || '';
      cs.view = c.view || null;
      cs.result = c.result ? { x: des(c.result.x), frac: !!c.result.f } : null;
      cs.prev = c.prev ? c.prev.map(desTok) : null;
      Object.assign(ts, s.t || {});
      const i = s.i || {};
      inv.toks = Array.isArray(i.toks) ? i.toks : i.entry ? [i.entry] : []; // entry: saved before the tab could do sums
      inv.done = !!i.done && inv.toks.length > 0;
    } catch (_) {
      fresh(); tReset();
    }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveSession(); });

  // Pinch-zoom guard for older iOS.
  document.addEventListener('gesturestart', (e) => e.preventDefault());

  window.addEventListener('resize', () => RENDER[settings.mode]());

  /* ---------- start ---------- */
  loadSession();
  applyPanels();
  setMode(settings.mode);
  if (settings.mode === 'calc') renderTC(); else renderCalc(); // fill the hidden view too

  // The app opens from its saved copy while any new version downloads behind it. Switch to the new one
  // right away if nothing has been tapped yet; otherwise wait until the app is next brought back up.
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    const sw = navigator.serviceWorker;
    let reg = null, installed = !!sw.controller, touched = false, updateReady = false;
    const showUpdate = () => { saveSession(); location.reload(); };
    for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, () => { touched = true; }, true);
    sw.addEventListener('controllerchange', () => {
      if (!installed) { installed = true; return; } // first visit: already the latest
      if (touched) updateReady = true; else showUpdate();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (updateReady) { showUpdate(); return; }
      touched = false;
      if (reg) reg.update().catch(() => {});
    });
    sw.register('sw.js').then((r) => { reg = r; }).catch(() => {});
  }
})();
