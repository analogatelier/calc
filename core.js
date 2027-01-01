/* Calc core: exact arithmetic, fractions and timecode math. No DOM, so it can be tested in Node. */
(function (root) {
  'use strict';

  class CalcError extends Error {}

  /* ---------- numbers ----------
     A value is either exact  {q:true,  n:BigInt, d:BigInt}  (reduced, d > 0)
     or a float               {q:false, v:Number}  (only after roots, trig, logs, etc.)
     Typed decimals are exact, so 0.1 + 0.2 is exactly 0.3. */
  const MAX_BITS = 512;
  const babs = (a) => (a < 0n ? -a : a);
  const bits = (a) => babs(a).toString(16).length * 4;
  function gcd(a, b) { a = babs(a); b = babs(b); while (b) { const t = a % b; a = b; b = t; } return a; }
  function big2num(n, d) {
    const shift = BigInt(Math.max(0, Math.max(bits(n), bits(d)) - 1000));
    return Number(n >> shift) / Number(d >> shift);
  }

  const ZERO = { q: true, n: 0n, d: 1n };
  const ONE = { q: true, n: 1n, d: 1n };

  function F(v) {
    if (Number.isNaN(v)) throw new CalcError('Not a number');
    if (!Number.isFinite(v)) throw new CalcError('Too large');
    if (Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER) return { q: true, n: BigInt(v), d: 1n };
    return { q: false, v };
  }
  function Q(n, d = 1n) {
    if (d === 0n) throw new CalcError('Can’t divide by 0');
    if (d < 0n) { n = -n; d = -d; }
    const g = gcd(n, d);
    if (g > 1n) { n /= g; d /= g; }
    if (bits(n) > MAX_BITS || bits(d) > MAX_BITS) return F(big2num(n, d));
    return { q: true, n, d };
  }
  // Trim float noise from function results: sin(30°) → 0.5, tan(45°) → 1.
  const clean = (r) => (r === 0 ? 0 : Number(r.toPrecision(15)));

  const toNum = (x) => (x.q ? big2num(x.n, x.d) : x.v);
  const isZero = (x) => (x.q ? x.n === 0n : x.v === 0);
  const isInt = (x) => (x.q ? x.d === 1n : Number.isInteger(x.v));
  const sign = (x) => (x.q ? (x.n > 0n ? 1 : x.n < 0n ? -1 : 0) : Math.sign(x.v));

  function neg(a) { return a.q ? { q: true, n: -a.n, d: a.d } : { q: false, v: -a.v }; }
  function add(a, b) { return a.q && b.q ? Q(a.n * b.d + b.n * a.d, a.d * b.d) : F(toNum(a) + toNum(b)); }
  function sub(a, b) { return add(a, neg(b)); }
  function mul(a, b) { return a.q && b.q ? Q(a.n * b.n, a.d * b.d) : F(toNum(a) * toNum(b)); }
  function div(a, b) {
    if (isZero(b)) throw new CalcError('Can’t divide by 0');
    return a.q && b.q ? Q(a.n * b.d, a.d * b.n) : F(toNum(a) / toNum(b));
  }

  function pow(a, b) {
    if (b.q && b.d === 1n) {
      const e = b.n;
      if (a.q) {
        if (e === 0n) return ONE;
        const ae = babs(e);
        if (ae <= 100000n && (bits(a.n) + bits(a.d)) * Number(ae) <= 4 * MAX_BITS) {
          if (e < 0n && a.n === 0n) throw new CalcError('Can’t divide by 0');
          const n = a.n ** ae, d = a.d ** ae;
          return e < 0n ? Q(d, n) : Q(n, d);
        }
      }
      return F(Math.pow(toNum(a), toNum(b)));
    }
    const x = toNum(a), y = toNum(b);
    if (x < 0) {
      if (b.q && b.d % 2n === 1n) { // odd roots of negatives are real: (−8)^(1/3) = −2
        const r = clean(Math.pow(-x, y));
        return F(b.n % 2n === 0n ? r : -r);
      }
      throw new CalcError('Not a real number');
    }
    return F(clean(Math.pow(x, y)));
  }

  function exactRoot(x, k) {
    if (!x.q || (x.n < 0n && k % 2 === 0)) return null;
    const root = (v) => {
      if (babs(v) > 2n ** 52n) return null;
      const s = BigInt(Math.round(Math.sign(Number(v)) * Math.pow(Math.abs(Number(v)), 1 / k)));
      return s ** BigInt(k) === v ? s : null;
    };
    const n = root(x.n), d = root(x.d);
    return n !== null && d !== null ? Q(n, d) : null;
  }
  function sqrt(x) {
    if (sign(x) < 0) throw new CalcError('Not a real number');
    return exactRoot(x, 2) || F(clean(Math.sqrt(toNum(x))));
  }
  function cbrt(x) { return exactRoot(x, 3) || F(clean(Math.cbrt(toNum(x)))); }

  function fact(x) {
    if (!isInt(x) || sign(x) < 0) throw new CalcError('Whole numbers only');
    const n = Number(x.n);
    if (n > 170) throw new CalcError('Too large');
    let r = 1n;
    for (let i = 2n; i <= BigInt(n); i++) r *= i;
    return Q(r);
  }

  const RAD = Math.PI / 180;
  function trig(fn, x, deg) {
    let v = toNum(x);
    if (deg) {
      const m = ((v % 360) + 360) % 360;
      if (m % 90 === 0) { // exact answers at 0°, 90°, 180°, 270°
        const k = m / 90;
        if (fn === 'sin') return F([0, 1, 0, -1][k]);
        if (fn === 'cos') return F([1, 0, -1, 0][k]);
        if (k % 2) throw new CalcError('Undefined');
        return ZERO;
      }
      v *= RAD;
    }
    const r = fn === 'sin' ? Math.sin(v) : fn === 'cos' ? Math.cos(v) : Math.tan(v);
    return F(clean(r));
  }
  function atrig(fn, x, deg) {
    const v = toNum(x);
    if (fn !== 'atan' && (v < -1 || v > 1)) throw new CalcError('Out of range');
    let r = fn === 'asin' ? Math.asin(v) : fn === 'acos' ? Math.acos(v) : Math.atan(v);
    if (deg) r /= RAD;
    return F(clean(r));
  }
  function logOf(x, base10) {
    const v = toNum(x);
    if (v <= 0) throw new CalcError('Not a real number');
    return F(clean(base10 ? Math.log10(v) : Math.log(v)));
  }
  function applyFn(fn, x, deg) {
    switch (fn) {
      case 'sin': case 'cos': case 'tan': return trig(fn, x, deg);
      case 'asin': case 'acos': case 'atan': return atrig(fn, x, deg);
      case 'ln': return logOf(x, false);
      case 'log': return logOf(x, true);
      case '√': return sqrt(x);
      case '∛': return cbrt(x);
    }
    throw new CalcError('Error');
  }

  /* ---------- expression tokens ----------
     {k:'num', parts:[...], neg}  typed number. parts: ['12.5'] | ['5','8'] (5/8) | ['3','5','8'] (3 5/8)
     {k:'val', x, frac, neg}      a stored value (memory, history, previous answer)
     {k:'const', v:'π'|'e'}
     {k:'op', v:'+'|'−'|'×'|'÷'|'^'}
     {k:'lp', fn}  {k:'rp'}  {k:'pct'}  {k:'post', v:'²'|'⁻¹'|'!'} */
  function decToQ(s) {
    const [i, f = ''] = s.split('.');
    return Q(BigInt((i || '0') + f), 10n ** BigInt(f.length));
  }
  function numValue(t) {
    const p = t.parts;
    if (p.some((s) => s === '')) throw new CalcError('Finish the fraction');
    let v;
    if (p.length === 1) v = decToQ(p[0]);
    else if (p.length === 2) v = div(decToQ(p[0]), decToQ(p[1]));
    else v = add(decToQ(p[0]), div(decToQ(p[1]), decToQ(p[2])));
    return t.neg ? neg(v) : v;
  }

  function evaluate(tokens, opts) {
    const deg = !opts || opts.deg !== false;
    let i = 0;
    const peek = () => tokens[i];
    const isOp = (t, ...vs) => t && t.k === 'op' && vs.includes(t.v);
    const startsOperand = (t) => t && (t.k === 'num' || t.k === 'val' || t.k === 'const' || t.k === 'lp');

    function expr() {
      let left = term().v;
      while (isOp(peek(), '+', '−')) {
        const o = tokens[i++].v;
        const r = term();
        const rv = r.pct ? mul(left, r.v) : r.v; // 200 + 10% → 200 + 20
        left = o === '+' ? add(left, rv) : sub(left, rv);
      }
      return left;
    }
    function term() {
      let { v, pct } = unary();
      for (;;) {
        const t = peek();
        if (isOp(t, '×', '÷')) { i++; const r = unary().v; v = t.v === '×' ? mul(v, r) : div(v, r); pct = false; }
        else if (startsOperand(t)) { v = mul(v, unary().v); pct = false; } // implied ×: 2(3), 2π
        else break;
      }
      return { v, pct };
    }
    function unary() {
      if (isOp(peek(), '−')) { i++; const r = unary(); return { v: neg(r.v), pct: r.pct }; }
      if (isOp(peek(), '+')) { i++; return unary(); }
      return power();
    }
    function power() {
      const b = postfix();
      if (isOp(peek(), '^')) { i++; return { v: pow(b.v, unary().v), pct: false }; }
      return b;
    }
    function postfix() {
      let v = primary(), pct = false;
      while (peek() && (peek().k === 'pct' || peek().k === 'post')) {
        const t = tokens[i++];
        if (t.k === 'pct') { v = div(v, Q(100n)); pct = true; continue; }
        pct = false;
        if (t.v === '²') v = mul(v, v);
        else if (t.v === '⁻¹') v = div(ONE, v);
        else if (t.v === '!') v = fact(v);
      }
      return { v, pct };
    }
    function primary() {
      const t = tokens[i++];
      if (!t) throw new CalcError('Incomplete');
      switch (t.k) {
        case 'num': return numValue(t);
        case 'val': return t.neg ? neg(t.x) : t.x;
        case 'const': return F(t.v === 'π' ? Math.PI : Math.E);
        case 'lp': {
          const inner = expr();
          if (peek() && peek().k === 'rp') i++;
          else if (peek()) throw new CalcError('Syntax error');
          return t.fn ? applyFn(t.fn, inner, deg) : inner;
        }
      }
      throw new CalcError('Syntax error');
    }

    if (!tokens.length) throw new CalcError('Incomplete');
    const v = expr();
    if (i < tokens.length) throw new CalcError('Syntax error');
    return v;
  }

  // Drop dangling operators and open brackets so "5 × (" can still be evaluated.
  function trimTrailing(tokens) {
    const t = tokens.slice();
    while (t.length && (t[t.length - 1].k === 'op' || t[t.length - 1].k === 'lp')) t.pop();
    return t;
  }
  const hasFraction = (tokens) => tokens.some((t) => (t.k === 'num' && t.parts.length > 1) || (t.k === 'val' && t.frac));

  /* ---------- invoices ----------
     Whole cents and basis points (1.9% = 190), so there is no float rounding. */
  const FEES = [
    { id: 'venmo', label: 'Venmo', rate: '1.9% + $0.10', bp: 190, flat: 10 },
    { id: 'ach', label: 'ACH', rate: '1%', bp: 100, flat: 0 },
    { id: 'tax', label: 'Sales tax', rate: '10.25%', bp: 1025, flat: 0, tax: true }, // Los Angeles County, from Oct 1, 2026
  ];
  const feeById = (id) => FEES.find((f) => f.id === id);
  const pctOf = (cents, bp) => Math.floor((cents * bp + 5000) / 10000); // half a cent rounds up
  const feeOn = (cents, f) => pctOf(cents, f.bp) + f.flat;
  // Smallest amount to charge so that `net` is left after the fee.
  function grossFor(net, f) {
    let g = Math.ceil(((net + f.flat) * 10000) / (10000 - f.bp));
    while (g - 1 - feeOn(g - 1, f) >= net) g--;
    while (g - feeOn(g, f) < net) g++;
    return g;
  }
  const beforeTax = (total, bp) => Math.round((total * 10000) / (10000 + bp));
  // A typed sum like ['2', '×', '85', '+', '40'] in whole cents (half a cent rounds up); null if it is empty.
  function sumCents(typed) {
    const toks = trimTrailing(typed.map((s) => ('+−×÷'.includes(s) ? { k: 'op', v: s } : { k: 'num', parts: [s], neg: false })));
    if (!toks.length) return null;
    const x = mul(evaluate(toks), Q(100n));
    const c = x.q ? Number((2n * babs(x.n) + x.d) / (2n * x.d)) : Math.round(Math.abs(x.v));
    if (c > 1e11) throw new CalcError('Too large'); // $1 billion: keeps the fee math exact
    return sign(x) < 0 && c ? -c : c;
  }
  function fmtMoney(cents) {
    const a = Math.abs(cents);
    return (cents < 0 ? '−' : '') + '$' + group(String(Math.floor(a / 100))) + '.' + String(a % 100).padStart(2, '0');
  }

  /* ---------- formatting ---------- */
  const group = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const NF_SIG = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 12 });
  const NF_INT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

  function fmtDec(x) {
    if (x.q && x.d === 1n) {
      const s = babs(x.n).toString();
      if (s.length <= 15) return (x.n < 0n ? '−' : '') + group(s);
    }
    const v = toNum(x);
    if (v === 0) return '0';
    const a = Math.abs(v);
    if (a >= 1e15 || a < 1e-9) {
      const [m, e] = v.toExponential(9).split('e');
      return m.replace(/\.?0+$/, '').replace('-', '−') + 'e' + e.replace('+', '').replace('-', '−');
    }
    const s = a >= 1e11 ? NF_INT.format(v) : NF_SIG.format(v);
    return s.replace('-', '−');
  }

  // Best fraction with denominator ≤ maxD (continued fractions).
  function approxFrac(v, maxD) {
    const s = v < 0 ? -1 : 1;
    const x = Math.abs(v);
    if (x > 1e15) return null;
    let h0 = 0, h1 = 1, k0 = 1, k1 = 0, y = x;
    for (let i = 0; i < 64; i++) {
      const a = Math.floor(y);
      const h2 = a * h1 + h0, k2 = a * k1 + k0;
      if (k2 > maxD) break;
      h0 = h1; h1 = h2; k0 = k1; k1 = k2;
      const r = y - a;
      if (r < 1e-12) break;
      y = 1 / r;
    }
    if (!k1) return null;
    return { n: BigInt(s * h1), d: BigInt(k1), err: Math.abs(x - h1 / k1) };
  }

  /* Mixed-number form of x. prec = 0 for exact, or a denominator (2…64) to round to,
     e.g. 16 rounds to the nearest 1/16. Returns {neg, w, n, d, approx} or null. */
  function toFrac(x, prec) {
    let n, d, approx = false;
    if (prec) {
      const P = BigInt(prec);
      if (x.q) {
        const num = x.n * P;
        let r = (babs(num) * 2n + x.d) / (2n * x.d);
        if (num < 0n) r = -r;
        approx = r * x.d !== num;
        n = r;
      } else {
        const r = Math.round(x.v * prec);
        approx = Math.abs(r - x.v * prec) > 1e-9;
        n = BigInt(r);
      }
      d = P;
      const g = gcd(n, d);
      n /= g; d /= g;
    } else if (x.q) {
      if (x.d > 9999n) return null;
      n = x.n; d = x.d;
    } else {
      const f = approxFrac(x.v, 9999);
      if (!f || f.err > 1e-12 * Math.max(1, Math.abs(x.v))) return null;
      n = f.n; d = f.d;
    }
    const an = babs(n);
    return { neg: n < 0n, w: an / d, n: an % d, d, approx };
  }
  function fracText(fr) {
    const s = (fr.approx ? '≈ ' : '') + (fr.neg ? '−' : '');
    if (fr.n === 0n) return s + group(String(fr.w));
    return s + (fr.w ? group(String(fr.w)) + ' ' : '') + fr.n + '/' + fr.d;
  }

  // What lands on the clipboard: plain characters other apps read as a number (no $, commas or ≈).
  const forCopy = (s) => s.replace(/^≈ /, '').replace(/[$,]/g, '').replace(/−/g, '-');

  /* ---------- timecode ---------- */
  const RATES = [
    { id: '23.976', label: '23.976 fps', nominal: 24, fps: 24000 / 1001 },
    { id: '24', label: '24 fps', nominal: 24, fps: 24 },
    { id: '25', label: '25 fps', nominal: 25, fps: 25 },
    { id: '29.97df', label: '29.97 DF', nominal: 30, fps: 30000 / 1001, drop: 2 },
    { id: '29.97', label: '29.97 NDF', nominal: 30, fps: 30000 / 1001 },
    { id: '30', label: '30 fps', nominal: 30, fps: 30 },
    { id: '48', label: '48 fps', nominal: 48, fps: 48 },
    { id: '50', label: '50 fps', nominal: 50, fps: 50 },
    { id: '59.94df', label: '59.94 DF', nominal: 60, fps: 60000 / 1001, drop: 4 },
    { id: '59.94', label: '59.94 NDF', nominal: 60, fps: 60000 / 1001 },
    { id: '60', label: '60 fps', nominal: 60, fps: 60 },
  ];
  const rateById = (id) => RATES.find((r) => r.id === id) || null;
  const p2 = (n) => String(n).padStart(2, '0');

  // Typed digits fill from the right: "13000" → 00:01:30:00. Fields may overflow (90 seconds is fine).
  function digitsToTC(digits) {
    const s = digits.padStart(8, '0');
    const L = s.length;
    return { neg: false, h: +s.slice(0, L - 6), m: +s.slice(L - 6, L - 4), s: +s.slice(L - 4, L - 2), f: +s.slice(L - 2) };
  }

  function tcToFrames(tc, rate) {
    const nom = rate.nominal;
    let { h, m, s, f } = tc;
    s += Math.floor(f / nom); f %= nom;
    m += Math.floor(s / 60); s %= 60;
    h += Math.floor(m / 60); m %= 60;
    let total = ((h * 60 + m) * 60 + s) * nom + f;
    if (rate.drop) {
      const drop = rate.drop, mins = h * 60 + m;
      if (m % 10 !== 0 && s === 0 && f < drop) total += drop - f; // labels skipped in drop-frame → next real frame
      total -= drop * (mins - Math.floor(mins / 10));
    }
    return tc.neg ? -total : total;
  }

  function framesToTC(frames, rate) {
    const nom = rate.nominal;
    let fr = Math.abs(frames);
    if (rate.drop) {
      const drop = rate.drop, per10 = nom * 600 - drop * 9, perMin = nom * 60 - drop;
      const tens = Math.floor(fr / per10), r = fr % per10;
      fr += drop * 9 * tens + (r > drop ? drop * Math.floor((r - drop) / perMin) : 0);
    }
    return {
      neg: frames < 0,
      h: Math.floor(fr / (nom * 3600)),
      m: Math.floor(fr / (nom * 60)) % 60,
      s: Math.floor(fr / nom) % 60,
      f: fr % nom,
    };
  }

  const formatTC = (tc, rate) =>
    (tc.neg ? '−' : '') + p2(tc.h) + ':' + p2(tc.m) + ':' + p2(tc.s) + (rate.drop ? ';' : ':') + p2(tc.f);
  const framesToTCString = (frames, rate) => formatTC(framesToTC(frames, rate), rate);
  const framesToDigits = (frames, rate) => framesToTCString(Math.abs(frames), rate).replace(/\D/g, '').replace(/^0+/, '');

  function realTime(frames, rate) {
    let ms = Math.round((Math.abs(frames) / rate.fps) * 1000);
    const h = Math.floor(ms / 3600000); ms -= h * 3600000;
    const m = Math.floor(ms / 60000); ms -= m * 60000;
    const s = Math.floor(ms / 1000); ms -= s * 1000;
    return (frames < 0 ? '−' : '') + p2(h) + ':' + p2(m) + ':' + p2(s) + '.' + String(ms).padStart(3, '0');
  }
  // 35mm 4-perf film: 16 frames per foot.
  const feet35 = (frames) =>
    (frames < 0 ? '−' : '') + group(String(Math.floor(Math.abs(frames) / 16))) + '+' + p2(Math.abs(frames) % 16);

  const api = {
    CalcError, Q, F, ZERO, ONE, add, sub, mul, div, neg, pow, sqrt, toNum, isInt, isZero, sign,
    evaluate, trimTrailing, hasFraction, fmtDec, toFrac, fracText, forCopy, group,
    FEES, feeById, pctOf, feeOn, grossFor, beforeTax, sumCents, fmtMoney,
    RATES, rateById, digitsToTC, tcToFrames, framesToTC, formatTC, framesToTCString, framesToDigits, realTime, feet35,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Core = api;
})(typeof self !== 'undefined' ? self : this);
