// Money HQ: app logic. Runs on Firebase (synced, with logins) when config.js is
// filled in, otherwise in demo mode (saved in this browser only).
const VERSION = '1.0.0';
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const R = n => { n = r2(n); return (n < 0 ? '−R' : 'R') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const mkey = d => d.getFullYear() + '-' + pad(d.getMonth() + 1);
const pY = s => { const [a, b, c] = String(s).split('-').map(Number); return new Date(a, (b || 1) - 1, c || 1); };
const mStart = m => pY(m + '-01').getTime();
const nextM = m => { const d = pY(m + '-01'); d.setMonth(d.getMonth() + 1); return mkey(d); };
const mName = m => pY(m + '-01').toLocaleString('en-GB', { month: 'long', year: 'numeric' });
const mShort = m => pY(m + '-01').toLocaleString('en-GB', { month: 'long' });
const dNice = s => pY(s).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const tNice = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const wkKey = s => { const d = pY(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const today = () => ymd(new Date());
const curM = () => mkey(new Date());
const sleep = ms => new Promise(r => setTimeout(r, ms));

const CFG = window.MHQ_CONFIG || { firebase: {} };
const DEMO = !CFG.firebase || !CFG.firebase.apiKey;
const DEF = { monthlyCap: 1500, rate: 10, interestCap: 150 };
const S = { settings: {}, tasks: [], claims: [], ledger: [], moves: [], subs: [], requests: [], months: {}, plans: {}, ready: false, tasksFromCache: true };
let store = null, role = 'child', isDad = false, signedIn = false, pin = null, view = 'tasks', unsubs = [];
const loaded = new Set();
const cfg = () => ({ ...DEF, ...S.settings });
const ACC = { wallet: 'Wallet', savings: 'Savings', psn: 'PSN wallet', earned: 'Earnings (unpaid)', spent: 'Spent', income: 'Dad', outside: 'Before the app' };
const CAD = { weekday: 'Every school day', daily: 'Every day', weekly: 'Every week', monthly: 'Once a month' };

function toast(m) { const t = $('#toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => t.style.display = 'none', 3800); }
function status(m) { $('#status').textContent = m || ''; }

/* ================= storage adapters ================= */
// Both adapters expose: doc(path).set/update/delete/onSnapshot and collection(name).onSnapshot.
function localStore() {
  const KEY = 'mhq-demo-data';
  let data = {};
  try { data = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { data = {}; }
  const subs = new Set();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { toast('This browser would not save the data.'); } subs.forEach(f => f()); };
  return {
    doc: p => ({
      set: async v => { data[p] = JSON.parse(JSON.stringify(v)); save(); },
      update: async v => { if (!data[p]) throw new Error('missing document'); data[p] = { ...data[p], ...JSON.parse(JSON.stringify(v)) }; save(); },
      delete: async () => { delete data[p]; save(); },
      onSnapshot: (cb) => { const f = () => cb({ exists: !!data[p], fromCache: false, data: () => data[p] }); subs.add(f); f(); return () => subs.delete(f); }
    }),
    collection: n => ({
      onSnapshot: (cb) => {
        const f = () => cb({ fromCache: false, docs: Object.keys(data).filter(k => k.startsWith(n + '/') && k.split('/').length === 2).map(k => ({ id: k.slice(n.length + 1), data: () => data[k] })) });
        subs.add(f); f(); return () => subs.delete(f);
      }
    })
  };
}

async function firebaseStore() {
  const { initializeApp } = await import('./lib/firebase-app.js');
  const A = await import('./lib/firebase-auth.js');
  const F = await import('./lib/firebase-firestore.js');
  const app = initializeApp(CFG.firebase);
  const auth = A.getAuth(app);
  let fs;
  try { fs = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); }
  catch { fs = F.getFirestore(app); }
  const d = p => F.doc(fs, ...p.split('/'));
  // A write offline never gets an answer from the server; Firestore keeps it and
  // sends it later, so stop waiting after a few seconds.
  const w = pr => Promise.race([pr, sleep(4000).then(() => { toast('Saved on this device. It will sync when you are online.'); })]);
  return {
    auth, A,
    doc: p => ({
      set: v => w(F.setDoc(d(p), v)),
      update: v => w(F.updateDoc(d(p), v)),
      delete: () => w(F.deleteDoc(d(p))),
      onSnapshot: (cb, err) => F.onSnapshot(d(p), { includeMetadataChanges: true }, s => cb({ exists: s.exists(), fromCache: s.metadata.fromCache, data: () => s.data() }), err)
    }),
    collection: n => ({
      onSnapshot: (cb, err) => F.onSnapshot(F.collection(fs, n), { includeMetadataChanges: true }, s => cb({ fromCache: s.metadata.fromCache, docs: s.docs.map(x => ({ id: x.id, data: () => x.data() })) }), err)
    })
  };
}

/* ================= money maths ================= */
const entries = () => [...S.ledger, ...S.moves].filter(e => !e.pre).sort((a, b) => (a.at || 0) - (b.at || 0));
function bal(acc, until) { let b = 0; for (const e of entries()) { if (until != null && e.at >= until) continue; const a = Number(e.amount) || 0; if (e.to === acc) b += a; if (e.from === acc) b -= a; } return r2(b); }
const earned = m => r2(S.ledger.filter(e => e.type === 'earn' && e.month === m).reduce((s, e) => s + (Number(e.amount) || 0), 0));
const pendingVal = m => r2(S.claims.filter(c => c.status === 'pending' && c.month === m).reduce((s, c) => s + (Number(c.value) || 0), 0));
function minSav(m) { const st = mStart(m), en = mStart(nextM(m)); let b = bal('savings', st), mn = b; for (const e of entries()) { if (e.at < st || e.at >= en) continue; const a = Number(e.amount) || 0; if (e.to === 'savings') b += a; if (e.from === 'savings') b -= a; mn = Math.min(mn, b); } return Math.max(0, r2(mn)); }
const interest = m => r2(Math.min(cfg().rate / 100 * minSav(m), cfg().interestCap));
const spentIn = (m, pred = () => true) => r2(S.moves.filter(e => e.to === 'spent' && !e.pre && e.month === m && pred(e)).reduce((s, e) => s + (Number(e.amount) || 0), 0));
const monthlyEq = s => s.cycle === 'yearly' ? s.cost / 12 : s.cycle === '2-monthly' ? s.cost / 2 : Number(s.cost) || 0;
function advance(d, c) { const x = pY(d); x.setMonth(x.getMonth() + (c === 'yearly' ? 12 : c === '2-monthly' ? 2 : 1)); return ymd(x); }
const taskById = id => S.tasks.find(t => t.id === id);
const period = (t, d) => t.cadence === 'weekly' ? 'W' + wkKey(d) : t.cadence === 'monthly' ? 'M' + d.slice(0, 7) : 'D' + d;
const claimFor = (t, d) => S.claims.find(c => c.taskId === t.id && c.status !== 'rejected' && period(t, c.date) === period(t, d));

/* ================= write helpers ================= */
const errMsg = e => /permission/i.test(e && (e.code || e.message) || '') ? 'Not allowed for this account.' : (e && e.message || String(e));
async function put(p, data) { try { await store.doc(p).set(data); return true; } catch (e) { toast('Could not save: ' + errMsg(e)); return false; } }
async function upd(p, data) { try { await store.doc(p).update(data); return true; } catch (e) { toast('Could not save: ' + errMsg(e)); return false; } }
async function del(p) { try { await store.doc(p).delete(); return true; } catch (e) { toast('Could not delete: ' + errMsg(e)); return false; } }
function need() { if (!store || !signedIn) { toast('Not connected yet.'); return false; } return true; }
function num(id) { const v = parseFloat($(id).value); return isFinite(v) ? r2(v) : NaN; }

/* ================= roles ================= */
function mode() { try { return localStorage.getItem('mhq-mode') || 'parent'; } catch { return 'parent'; } }
function setMode(m) { try { localStorage.setItem('mhq-mode', m); } catch { } computeRole(); render(); }
function computeRole() { role = isDad && mode() !== 'graham' ? 'parent' : 'child'; $('#navdad').hidden = role !== 'parent'; if (role !== 'parent' && view === 'dad') location.hash = '#tasks'; }

/* ================= rendering ================= */
let rq = 0; function render() { cancelAnimationFrame(rq); rq = requestAnimationFrame(draw); }
function fill(el, html) { if (el.dataset.guard && el.contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName)) { el.dataset.stale = 1; return; } el.dataset.stale = ''; el.innerHTML = html; }
function setVal(id, v) { const el = $(id); if (document.activeElement !== el && el.dataset.v !== String(v ?? '')) { el.value = v ?? ''; el.dataset.v = String(v ?? ''); } }

function draw() {
  const m = curM(), c = cfg(), e = earned(m);
  $('#t-wallet').textContent = R(bal('wallet')); $('#t-sav').textContent = R(bal('savings')); $('#t-psn').textContent = R(bal('psn')); $('#t-earn').textContent = R(e);
  $('#t-earnlbl').textContent = 'Earned in ' + mShort(m); $('#t-earnnote').textContent = 'Paid on 1 ' + mShort(nextM(m)) + (pendingVal(m) ? ' · ' + R(pendingVal(m)) + ' waiting for approval' : '');
  $('#t-savnote').textContent = `Interest so far: ${R(interest(m))} (${c.rate}% a month, max ${R(c.interestCap)})`;
  $('#capl').textContent = 'Monthly earnings cap ' + R(c.monthlyCap); $('#capr').textContent = Math.round(c.monthlyCap ? e / c.monthlyCap * 100 : 0) + '%';
  $('#capbar').style.width = Math.min(100, c.monthlyCap ? e / c.monthlyCap * 100 : 0) + '%';
  $('#sub').textContent = mName(m) + ' · Earn it, plan it, save it';
  const rc = $('#rolechip'), mb = $('#modebtn');
  rc.textContent = !signedIn ? 'Signed out' : role === 'parent' ? 'Parent mode' : isDad ? "Graham's turn" : 'Graham';
  mb.hidden = !isDad; mb.textContent = role === 'parent' ? 'Hand over to Graham' : 'Back to parent mode';
  $('#signout').hidden = DEMO || !signedIn || (isDad && role !== 'parent');
  const pc = S.claims.filter(x => x.status === 'pending').length + S.requests.filter(x => x.status === 'pending').length + closable().length;
  $('#navdad').innerHTML = 'Dad' + (pc ? `<em>${pc}</em>` : '');
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.v === view));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + view));
  ({ tasks: vTasks, budget: vBudget, subs: vSubs, savings: vSavings, history: vHistory, dad: vDad }[view] || (() => { }))();
}

function dayOptions() {
  const sel = $('#logday'), cur = sel.value || today(), m = curM(); let h = '';
  for (let i = 0; i < 7; i++) { const d = new Date(); d.setDate(d.getDate() - i); const s = ymd(d); if (s.slice(0, 7) !== m && S.months[s.slice(0, 7)]?.closed) continue; h += `<option value="${s}">${i === 0 ? 'Today, ' : i === 1 ? 'Yesterday, ' : ''}${dNice(s)}</option>`; }
  if (sel.dataset.h !== h) { sel.innerHTML = h; sel.dataset.h = h; sel.value = cur; if (!sel.value) sel.value = today(); }
}
function vTasks() {
  dayOptions(); const d = $('#logday').value || today(), m = d.slice(0, 7), c = cfg();
  const room = c.monthlyCap - earned(m);
  $('#tasksum').innerHTML = `<div class="small"><b>${esc(mName(m))}</b>: approved ${R(earned(m))} · waiting ${R(pendingVal(m))} · room left under the cap ${R(Math.max(0, room))}</div>`;
  const act = S.tasks.filter(t => t.active !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
  if (!act.length) { $('#tasklist').innerHTML = `<div class="card mut">${S.ready ? 'No tasks yet. Dad can add them on the Dad tab.' : 'Loading tasks…'}</div>`; }
  else $('#tasklist').innerHTML = Object.keys(CAD).map(k => {
    const ts = act.filter(t => t.cadence === k); if (!ts.length) return '';
    return `<div class="card"><h3>${CAD[k]}</h3>${ts.map(t => {
      const cl = claimFor(t, d), wk = pY(d).getDay(), off = t.cadence === 'weekday' && (wk === 0 || wk === 6);
      const n = S.claims.filter(x => x.taskId === t.id && x.month === m && x.status !== 'rejected').length;
      const a = cl ? (cl.status === 'approved' ? '<span class="chip good">Paid ✓</span>' : '<span class="chip warn">Waiting for Dad</span>') : off ? '<span class="chip">Weekend</span>' : `<button class="pri" data-act="claim" data-id="${esc(t.id)}">I did it</button>`;
      return `<div class="task"><div><b>${esc(t.name)}</b>${t.hint ? `<div class="small mut">${esc(t.hint)}</div>` : ''}<div class="small mut">${n} of ${esc(t.per || '–')} this month</div></div><div class="act"><span class="v">${R(t.value)}</span>${a}</div></div>`;
    }).join('')}</div>`;
  }).join('');
  const mine = [...S.claims].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 12);
  $('#myclaims').innerHTML = mine.length ? mine.map(x => {
    const t = taskById(x.taskId);
    const st = x.status === 'approved' ? `<span class="chip good">Approved ${R(x.paid ?? x.value)}</span>` : x.status === 'rejected' ? `<span class="chip bad">Not approved</span>` : `<span class="chip warn">Waiting</span>`;
    return `<div class="q"><div>${esc(t?.name || 'Task')} · ${esc(dNice(x.date))}</div><div>${st}${x.status === 'pending' ? ` <button data-act="unclaim" data-id="${esc(x.id)}">Undo</button>` : ''}</div></div>`;
  }).join('') : '<p class="mut">Nothing yet. Tick off a task above.</p>';
}

function vBudget() {
  const m = curM(), c = cfg(), p = S.plans[m] || {};
  $('#b-title').textContent = mName(m) + ' plan';
  const subs = S.subs.filter(s => s.status === 'active' && s.payer !== 'dad'), subM = r2(subs.reduce((t, s) => t + monthlyEq(s), 0));
  const sv = Number(p.saveTarget) || 0, ex = Number(p.extras) || 0, tot = r2(subM + sv + ex), left = r2(c.monthlyCap - tot);
  setVal('#p-save', p.saveTarget); setVal('#p-extra', p.extras);
  const seg = (v, col) => `<i style="width:${Math.max(0, Math.min(100, v / c.monthlyCap * 100))}%;background:${col}"></i>`;
  $('#b-bar').innerHTML = `<div class="row" style="justify-content:space-between"><h3>Where the ${R(c.monthlyCap)} goes</h3><span class="small mut">if you earn the full amount</span></div>
 <div class="bar" style="height:26px;margin:12px 0">${seg(subM, 'var(--blue)')}${seg(sv, 'var(--good)')}${seg(ex, 'var(--acc)')}</div>
 <div class="row small"><span><b style="color:var(--blue)">■</b> Subscriptions ${R(subM)}</span><span><b style="color:var(--good)">■</b> Savings ${R(sv)}</span><span><b style="color:var(--acc)">■</b> Extras ${R(ex)}</span><span class="mut">□ Not planned ${R(Math.max(0, left))}</span></div>`;
  $('#b-check').innerHTML = left < 0 ? `<span class="chip bad">Over by ${R(-left)}</span> Your plan costs more than you can earn. Cut something.` : `<span class="chip good">Fits</span> You have ${R(left)} unplanned. Saving some of it earns interest.`;
  const sS = spentIn(m, e => !!e.subId), sE = spentIn(m, e => !e.subId), moved = r2(S.moves.filter(e => e.type === 'transfer' && e.month === m).reduce((t, e) => t + (e.to === 'savings' ? 1 : -1) * e.amount, 0));
  const line = (l, pl, ac, good) => { const over = good ? ac < pl : ac > pl; return `<div class="q"><div><b>${l}</b><div class="mut">Plan ${R(pl)} · actual ${R(ac)}</div></div><span class="chip ${pl === 0 && ac === 0 ? '' : over ? 'bad' : 'good'}">${over ? (good ? 'Behind' : 'Over') : 'On track'}</span></div>`; };
  $('#b-actual').innerHTML = line('Subscriptions', subM, sS) + line('Extras', ex, sE) + line('Saved (net)', sv, moved, true) + `<p class="mut" style="margin-top:10px">Money you have now: wallet ${R(bal('wallet'))} + PSN ${R(bal('psn'))}.</p>`;
  const lim = new Date(); lim.setDate(lim.getDate() + 30); const L = ymd(lim);
  const due = S.subs.filter(s => s.status === 'active' && s.next && s.next <= L).sort((a, b) => a.next < b.next ? -1 : 1);
  const needR = r2(due.filter(s => s.payer !== 'dad').reduce((t, s) => t + Number(s.cost), 0));
  $('#b-due').innerHTML = due.length ? due.map(s => `<div class="q"><div><b>${esc(s.name)}</b> · ${esc(dNice(s.next))}${s.payer === 'dad' ? ' <span class="chip">Dad pays</span>' : ''}</div><b>${R(s.cost)}</b></div>`).join('') + `<p style="margin-top:10px">You need <b>${R(needR)}</b>. PSN wallet has ${R(bal('psn'))}. ${needR > bal('psn') ? `<span class="chip warn">Short by ${R(needR - bal('psn'))}: ask for a voucher in time</span>` : '<span class="chip good">Covered</span>'}</p>` : '<p class="mut">Nothing due in the next 30 days.</p>';
}

let editSub = null;
function vSubs() {
  const T = today(), psn = bal('psn');
  const list = [...S.subs].sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1) || String(a.next).localeCompare(String(b.next)));
  $('#sublist').innerHTML = list.length ? list.map(s => {
    const days = s.next ? Math.round((pY(s.next) - pY(T)) / 864e5) : null, act = s.status === 'active', mine = s.payer !== 'dad';
    const when = !act ? '<span class="chip">' + (s.status === 'cancelled' ? 'Cancelled' : 'Paused') + '</span>' : days == null ? '' : days < 0 ? `<span class="chip bad">Overdue ${-days}d</span>` : days <= 7 ? `<span class="chip warn">In ${days}d</span>` : `<span class="chip">In ${days}d</span>`;
    const short = act && mine && days != null && days <= 7 && psn < s.cost ? `<div class="small" style="color:var(--acc)">PSN wallet is short by ${R(s.cost - psn)}</div>` : '';
    return `<div class="sub"><div><b>${esc(s.name)}</b> ${when}<div class="small mut">${s.cycle === 'yearly' ? 'Yearly' : s.cycle === '2-monthly' ? 'Every 2 months' : 'Monthly'} · ${act && s.next ? 'next ' + esc(dNice(s.next)) : 'not renewing'} · ${mine ? 'Graham pays' : 'Dad pays'} · about ${R(monthlyEq(s))}/month</div>${short}
  <div class="row" style="margin-top:8px">${act ? `<button data-act="renew" data-id="${esc(s.id)}">${mine ? 'Paid renewal' : 'Mark renewed'}</button><button data-act="pause" data-id="${esc(s.id)}">Pause</button>` : `<button data-act="resume" data-id="${esc(s.id)}">Restart</button><button data-act="delsub" data-confirm="1" data-id="${esc(s.id)}">Remove</button>`}<button data-act="editsub" data-id="${esc(s.id)}">Edit</button></div></div><div class="c">${R(s.cost)}</div></div>`;
  }).join('') : '<p class="mut">No subscriptions yet.</p>';
  $('#vpresets').innerHTML = [100, 150, 200, 300, 500].map(v => `<button data-act="vpre" data-v="${v}">R${v}</button>`).join('');
  const rqs = [...S.requests].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 8);
  $('#vlist').innerHTML = rqs.map(x => `<div class="q"><div>${R(x.amount)} · ${esc(x.note || '')}<div class="mut">${esc(tNice(x.at))}</div></div><div>${x.status === 'loaded' ? '<span class="chip good">Loaded</span>' : x.status === 'declined' ? '<span class="chip bad">Declined</span>' : `<span class="chip warn">Waiting</span> <button data-act="vcancel" data-id="${esc(x.id)}">Cancel</button>`}</div></div>`).join('');
  $('#subformh').textContent = editSub ? 'Edit subscription' : 'Add a subscription';
  $('#addsubbtn').textContent = editSub ? 'Save changes' : 'Add'; $('#canceledit').hidden = !editSub;
}

function vSavings() {
  const m = curM(), c = cfg(), sv = bal('savings'), ms = minSav(m), it = interest(m), capAt = c.rate ? c.interestCap / (c.rate / 100) : 0;
  $('#sv-now').innerHTML = `<div style="font:800 40px 'Segoe UI',Roboto,system-ui,sans-serif;color:var(--good)">${R(sv)}</div>
 <p class="small">Lowest balance in ${esc(mShort(m))} so far: <b>${R(ms)}</b><br>Interest on payday: <b>${R(it)}</b> (${c.rate}% of ${R(ms)}${c.rate / 100 * ms > c.interestCap ? ', capped' : ''})</p>
 <p class="small mut">The cap of ${R(c.interestCap)} is reached once ${R(capAt)} has stayed in savings for a whole month.</p>`;
  const g = S.plans.goal || {}; const gt = Number(g.target) || 0;
  setVal('#g-name', g.name); setVal('#g-target', g.target);
  $('#sv-goal').innerHTML = gt ? `<p><b>${esc(g.name || 'Goal')}</b>: ${R(sv)} of ${R(gt)}</p><div class="bar"><i style="width:${Math.min(100, sv / gt * 100)}%;background:var(--good)"></i></div><p class="small mut">${sv >= gt ? 'Goal reached!' : R(gt - sv) + ' to go'}</p>` : '<p class="mut small">Pick something to save for.</p>';
  proj();
}
function proj() {
  const c = cfg(), dep = Math.max(0, parseFloat($('#pj-dep').value) || 0), n = +$('#pj-m').value; let b = bal('savings'), own = b, ti = 0; const rows = [];
  for (let i = 1; i <= n; i++) { const it = r2(Math.min(c.rate / 100 * b, c.interestCap)); ti += it; b = r2(b + it + dep); own += dep; rows.push({ b, own }); }
  const mx = Math.max(1, ...rows.map(x => x.b));
  $('#pj').innerHTML = rows.map((x, i) => `<div title="Month ${i + 1}: ${R(x.b)}"><i class="int" style="height:${(x.b - x.own) / mx * 150}px"></i><i style="height:${x.own / mx * 150}px;border-radius:${x.b - x.own > 0 ? 0 : '6px 6px 0 0'}"></i>${i + 1}</div>`).join('');
  $('#pj-sum').innerHTML = `<b style="color:var(--good)">■</b> Your money ${R(own)} &nbsp; <b style="color:var(--acc)">■</b> Interest from Dad ${R(ti)} &nbsp; → <b>${R(b)}</b> after ${n} months. ${ti >= c.interestCap * n - 0.01 ? '' : 'Once interest hits the cap, it stops growing, so more savings earn nothing extra here.'}`;
}

function vHistory() {
  const all = [...S.ledger, ...S.moves].sort((a, b) => (b.at || 0) - (a.at || 0));
  const lbl = { earn: 'Task approved', pay: 'Payday', interest: 'Interest', voucher: 'PSN voucher loaded', transfer: 'Transfer', purchase: 'Purchase', adjust: 'Dad' };
  $('#hist').innerHTML = all.length ? all.map(e => `<tr><td data-l="Date">${esc(tNice(e.at))}</td><td data-l="What"><b>${esc(lbl[e.type] || e.type)}</b>${e.note ? `<div class="small mut">${esc(e.note)}</div>` : ''}</td><td data-l="Moved" class="small">${esc(ACC[e.from] || e.from)} → ${esc(ACC[e.to] || e.to)}</td><td data-l="Amount" align="right"><b>${R(e.amount)}</b></td></tr>`).join('') : '<tr><td colspan="4" class="mut">Nothing yet.</td></tr>';
}

function closable() {
  if (role !== 'parent') return []; const cm = curM(), set = new Set();
  S.claims.forEach(c => c.month && set.add(c.month)); S.ledger.forEach(e => e.month && set.add(e.month)); S.moves.forEach(e => !e.pre && e.month && set.add(e.month));
  return [...set].filter(m => m < cm && !S.months[m]?.closed && (earned(m) > 0 || minSav(m) > 0 || pendingVal(m) > 0)).sort();
}
function vDad() {
  if (role !== 'parent') return; const c = cfg();
  $('#d-starter').innerHTML = S.ready && !S.tasksFromCache && !S.tasks.length ? `<div class="card" style="margin:14px 0;border-color:var(--acc)"><h3>First time here?</h3><p class="small">Load the starter set: 8 tasks worth R1,500 a month, the rules (10% interest, R150 cap), and Graham's current subscriptions (GTA+, Roblox, Fortnite Crew, PS Plus Extra). You can change everything afterwards.</p><button class="pri" data-act="starter">Load starter setup</button></div>` : '';
  const pend = S.claims.filter(x => x.status === 'pending').sort((a, b) => a.date < b.date ? -1 : 1);
  $('#d-claims').innerHTML = pend.length ? pend.map(x => { const t = taskById(x.taskId); return `<div class="q"><div><b>${esc(t?.name || 'Task')}</b> · ${esc(dNice(x.date))} · ${R(x.value)}</div><div class="row"><button class="ok" data-act="approve" data-id="${esc(x.id)}">Approve</button><button data-act="reject" data-id="${esc(x.id)}">Reject</button></div></div>`; }).join('') + (pend.length > 1 ? `<button class="ok" data-act="approveall" style="margin-top:10px">Approve all ${pend.length}</button>` : '') : '<p class="mut">Nothing waiting.</p>';
  const vr = S.requests.filter(x => x.status === 'pending');
  $('#d-vouch').innerHTML = vr.length ? vr.map(x => `<div class="q"><div><b>${R(x.amount)}</b> · ${esc(x.note || '')}<div class="mut">Wallet has ${R(bal('wallet'))}</div></div><div class="row"><button class="ok" data-act="vload" data-id="${esc(x.id)}">Bought &amp; loaded</button><button data-act="vdecline" data-id="${esc(x.id)}">Decline</button></div></div>`).join('') : '<p class="mut">No requests.</p>';
  const cl = closable(), m = curM();
  $('#d-pay').innerHTML = (cl.length ? cl.map(mm => `<div class="q"><div><b>${esc(mName(mm))}</b>: pay ${R(earned(mm))} earnings + ${R(interest(mm))} interest (on lowest savings ${R(minSav(mm))})${pendingVal(mm) ? `<div style="color:var(--acc)">${R(pendingVal(mm))} of tasks still waiting. Approve or reject them first.</div>` : ''}</div><button class="pri" data-act="payday" data-m="${esc(mm)}" data-confirm="1" ${pendingVal(mm) ? 'disabled' : ''}>Run payday</button></div>`).join('') : '<p class="mut">No finished months to pay out.</p>') + `<p class="small mut" style="margin-top:8px">${esc(mName(m))} so far: ${R(earned(m))} earned, ${R(interest(m))} interest forecast. Payday becomes available on 1 ${esc(mShort(nextM(m)))}.</p>`;
  const ts = [...S.tasks].sort((a, b) => (a.order || 0) - (b.order || 0)); const max = r2(ts.filter(t => t.active !== false).reduce((s, t) => s + (Number(t.value) || 0) * (Number(t.per) || 0), 0));
  $('#d-tsum').innerHTML = `Maximum possible from active tasks: <b>${R(max)}</b> a month (cap ${R(c.monthlyCap)}). ${max < c.monthlyCap ? 'He can\'t reach the cap with this list.' : ''}`;
  fill($('#d-tasks'), ts.map(t => `<div class="ted" data-tid="${esc(t.id)}"><input value="${esc(t.name)}" data-k="name" maxlength="80" aria-label="Task name"><input type="number" value="${esc(t.value)}" data-k="value" aria-label="Value"><select data-k="cadence" aria-label="How often">${Object.keys(CAD).map(k => `<option value="${k}" ${t.cadence === k ? 'selected' : ''}>${k === 'weekday' ? 'School days' : k[0].toUpperCase() + k.slice(1)}</option>`).join('')}</select><input type="number" value="${esc(t.per)}" data-k="per" aria-label="Max per month"><div class="row"><button data-act="savetask" data-id="${esc(t.id)}">Save</button><button data-act="toggletask" data-id="${esc(t.id)}">${t.active === false ? 'Turn on' : 'Turn off'}</button></div></div>`).join(''));
  for (const [id, k] of [['#st-cap', 'monthlyCap'], ['#st-rate', 'rate'], ['#st-icap', 'interestCap']]) { const el = $(id); if (document.activeElement !== el) el.value = c[k]; }
}

/* ================= starter data ================= */
function starterDocs() {
  const at = s => new Date(s + 'T12:00:00').getTime();
  const T = (name, value, cadence, per, order, hint) => ({ name, value, cadence, per, active: true, order, ...(hint ? { hint } : {}) });
  const pre = (note, amount, d) => ({ type: 'purchase', from: 'outside', to: 'spent', amount, at: at(d), month: d.slice(0, 7), note, pre: true });
  return {
    'settings/main': { ...DEF },
    'tasks/school': T("Finish the day's school lessons", 25, 'weekday', 22, 1, 'All set work done and shown to Dad'),
    'tasks/room': T('Make bed and tidy room', 5, 'daily', 30, 2, 'Before 9:00'),
    'tasks/kitchen': T('Kitchen clean-up after dinner', 8, 'daily', 30, 3, 'Dishes, counters, bin'),
    'tasks/test': T('Weekly assessment, 70% or more', 40, 'weekly', 4, 4, 'Quiz or test set by Dad'),
    'tasks/yard': T('Bins out and yard tidy', 25, 'weekly', 4, 5),
    'tasks/read': T('Read a chapter and write a short summary', 25, 'weekly', 4, 6),
    'tasks/project': T('Help with a household project', 25, 'weekly', 4, 7, 'Car wash, garden, fixing something'),
    'tasks/meeting': T('Monthly money meeting with Dad', 100, 'monthly', 1, 8, "Plan vs actual, next month's plan"),
    'subs/gta': { name: 'GTA+', cost: 149, cycle: 'monthly', next: '2026-12-20', status: 'active', payer: 'graham', at: at('2026-11-20') },
    'subs/roblox': { name: 'Roblox', cost: 280, cycle: '2-monthly', next: '2027-01-01', status: 'active', payer: 'graham', at: at('2026-11-01') },
    'subs/crew': { name: 'Fortnite Crew', cost: 143.99, cycle: 'monthly', next: '', status: 'paused', payer: 'graham', at: at('2026-11-07') },
    'subs/psplus': { name: 'PlayStation Plus Extra', cost: 1869, cycle: 'yearly', next: '2027-02-10', status: 'active', payer: 'dad', at: at('2026-11-01') },
    'moves/pre-roblox': pre('Roblox', 280, '2026-11-01'), 'moves/pre-crew': pre('Fortnite Crew', 143.99, '2026-11-07'),
    'moves/pre-rl': pre('Rocket League', 225.06, '2026-11-08'), 'moves/pre-bp': pre('Fortnite Battle Pass', 95.99, '2026-11-09'),
    'moves/pre-gta': pre('GTA+', 149, '2026-11-20'), 'moves/pre-vb': pre('Fortnite V-Bucks', 95.99, '2026-11-24')
  };
}

/* ================= actions ================= */
const A = {
  async claim(b) { const t = taskById(b.dataset.id), d = $('#logday').value || today(), m = d.slice(0, 7); if (!t) return; if (S.months[m]?.closed) return toast('That month is already paid out.'); if (claimFor(t, d)) return toast('Already logged for this period.'); if (await put('claims/' + uid(), { taskId: t.id, date: d, month: m, value: Number(t.value) || 0, status: 'pending', at: Date.now() })) toast('Logged. Dad will check it.'); },
  async unclaim(b) { const x = S.claims.find(c => c.id === b.dataset.id); if (x && x.status === 'pending') await del('claims/' + x.id); },
  async approve(b) { await approveOne(S.claims.find(c => c.id === b.dataset.id)); },
  async approveall() { for (const x of S.claims.filter(c => c.status === 'pending').sort((a, b) => a.date < b.date ? -1 : 1)) if (!(await approveOne(x))) break; },
  async reject(b) { await upd('claims/' + b.dataset.id, { status: 'rejected', decidedAt: Date.now() }); },
  async saveplan() { const m = curM(), sv = num('#p-save'), ex = num('#p-extra'); if (await put('plans/' + m, { saveTarget: isNaN(sv) ? 0 : sv, extras: isNaN(ex) ? 0 : ex, at: Date.now() })) toast('Plan saved.'); },
  vpre(b) { $('#v-amt').value = b.dataset.v; },
  async vreq() { const a = num('#v-amt'); if (!(a > 0)) return toast('Enter an amount.'); if (a > bal('wallet')) return toast(`Your wallet only has ${R(bal('wallet'))}.`); if (await put('requests/' + uid(), { amount: a, note: $('#v-note').value.trim().slice(0, 80), status: 'pending', at: Date.now() })) { $('#v-amt').value = ''; $('#v-note').value = ''; toast('Sent to Dad.'); } },
  async vcancel(b) { await del('requests/' + b.dataset.id); },
  async vload(b) { const x = S.requests.find(r => r.id === b.dataset.id); if (!x) return; if (x.amount > bal('wallet')) return toast(`Graham's wallet only has ${R(bal('wallet'))}. Decline, or add money first.`); if (await put('ledger/v-' + x.id, { type: 'voucher', from: 'wallet', to: 'psn', amount: r2(x.amount), at: Date.now(), month: curM(), note: 'Pregamer voucher' + (x.note ? ' · ' + x.note : '') })) await upd('requests/' + x.id, { status: 'loaded', decidedAt: Date.now() }); },
  async vdecline(b) { await upd('requests/' + b.dataset.id, { status: 'declined', decidedAt: Date.now() }); },
  async oneoff() { const n = $('#o-name').value.trim(), a = num('#o-amt'), f = $('#o-from').value; if (!n || !(a > 0)) return toast('Enter what and how much.'); if (a > bal(f)) return toast(`Not enough in ${ACC[f]} (${R(bal(f))}).`); if (await put('moves/' + uid(), { type: 'purchase', from: f, to: 'spent', amount: a, at: Date.now(), month: curM(), note: n.slice(0, 60) })) { $('#o-name').value = ''; $('#o-amt').value = ''; toast('Logged.'); } },
  async addsub() {
    const n = $('#s-name').value.trim(), c = num('#s-cost'), nx = $('#s-next').value;
    if (!n || !(c >= 0) || !nx) return toast('Fill in name, cost and next payment date.');
    const data = { name: n.slice(0, 60), cost: c, cycle: $('#s-cyc').value, next: nx, payer: $('#s-payer').value };
    const ok = editSub ? await upd('subs/' + editSub, data) : await put('subs/' + uid(), { ...data, status: 'active', at: Date.now() });
    if (ok) { A.canceledit(); toast(editSub ? 'Updated.' : 'Added.'); }
  },
  editsub(b) { const s = S.subs.find(x => x.id === b.dataset.id); if (!s) return; editSub = s.id; $('#s-name').value = s.name; $('#s-cost').value = s.cost; $('#s-cyc').value = s.cycle || 'monthly'; $('#s-next').value = s.next || ''; $('#s-payer').value = s.payer || 'graham'; render(); $('#subform').scrollIntoView({ behavior: 'smooth', block: 'center' }); },
  canceledit() { editSub = null; for (const id of ['#s-name', '#s-cost', '#s-next']) $(id).value = ''; render(); },
  async renew(b) { const s = S.subs.find(x => x.id === b.dataset.id); if (!s) return; if (s.payer !== 'dad') { if (s.cost > bal('psn')) return toast(`PSN wallet has ${R(bal('psn'))}, but this needs ${R(s.cost)}. Ask for a voucher first.`); if (!(await put('moves/' + uid(), { type: 'purchase', from: 'psn', to: 'spent', amount: r2(s.cost), at: Date.now(), month: curM(), note: s.name + ' renewal', subId: s.id }))) return; } await upd('subs/' + s.id, { next: advance(s.next || today(), s.cycle) }); toast('Renewal recorded.'); },
  async pause(b) { await upd('subs/' + b.dataset.id, { status: 'paused' }); toast('Paused. Remember to turn off auto-renew on the PlayStation too.'); },
  async resume(b) { await upd('subs/' + b.dataset.id, { status: 'active' }); },
  async delsub(b) { await del('subs/' + b.dataset.id); },
  async tosav() { const a = num('#m-amt'); if (!(a > 0)) return toast('Enter an amount.'); if (a > bal('wallet')) return toast(`Wallet has ${R(bal('wallet'))}.`); if (await put('moves/' + uid(), { type: 'transfer', from: 'wallet', to: 'savings', amount: a, at: Date.now(), month: curM(), note: 'Saved' })) { $('#m-amt').value = ''; toast('Saved! It starts earning from next month.'); } },
  async fromsav() { const a = num('#m-amt'); if (!(a > 0)) return toast('Enter an amount.'); if (a > bal('savings')) return toast(`Savings has ${R(bal('savings'))}.`); if (await put('moves/' + uid(), { type: 'transfer', from: 'savings', to: 'wallet', amount: a, at: Date.now(), month: curM(), note: 'Withdrawn' })) { $('#m-amt').value = ''; toast('Moved to wallet.'); } },
  async savegoal() { const t = num('#g-target'); if (await put('plans/goal', { name: $('#g-name').value.trim().slice(0, 60), target: isNaN(t) ? 0 : t })) toast('Goal saved.'); },
  async payday(b) {
    const m = b.dataset.m; if (S.months[m]?.closed) return; const p = earned(m), it = interest(m), ms = minSav(m), at = mStart(nextM(m));
    if (p > 0 && !(await put('ledger/pay-' + m, { type: 'pay', from: 'earned', to: 'wallet', amount: p, at, month: nextM(m), note: 'Earnings for ' + mName(m) }))) return;
    if (it > 0 && !(await put('ledger/int-' + m, { type: 'interest', from: 'income', to: 'savings', amount: it, at: at - 1, month: m, note: `${cfg().rate}% on lowest balance ${R(ms)}` }))) return;
    if (await put('months/' + m, { closed: true, pay: p, interest: it, minSavings: ms, closedAt: Date.now() })) toast(`Payday done: ${R(p)} paid, ${R(it)} interest.`);
  },
  async savetask(b) { const row = b.closest('.ted'), g = k => row.querySelector(`[data-k="${k}"]`).value; const v = parseFloat(g('value')), per = parseInt(g('per')); if (!g('name').trim() || !(v >= 0)) return toast('Name and value needed.'); if (await upd('tasks/' + b.dataset.id, { name: g('name').trim().slice(0, 80), value: r2(v), cadence: g('cadence'), per: per > 0 ? per : 1 })) toast('Task saved.'); },
  async toggletask(b) { const t = taskById(b.dataset.id); if (t) await upd('tasks/' + t.id, { active: t.active === false }); },
  async addtask() { const n = $('#nt-name').value.trim(), v = num('#nt-val'), per = parseInt($('#nt-per').value); if (!n || !(v >= 0)) return toast('Name and value needed.'); const cad = $('#nt-cad').value; if (await put('tasks/' + uid(), { name: n.slice(0, 80), value: v, cadence: cad, per: per > 0 ? per : ({ daily: 30, weekday: 22, weekly: 4, monthly: 1 }[cad]), active: true, order: S.tasks.length + 1 })) { $('#nt-name').value = ''; $('#nt-val').value = ''; $('#nt-per').value = ''; toast('Task added.'); } },
  async saverules() { const cap = num('#st-cap'), rt = num('#st-rate'), ic = num('#st-icap'); if ([cap, rt, ic].some(x => !(x >= 0))) return toast('Check the numbers.'); if (await put('settings/main', { monthlyCap: cap, rate: rt, interestCap: ic })) toast('Rules saved.'); },
  async adjust() { const acc = $('#ad-acc').value, a = num('#ad-amt'), add = $('#ad-dir').value === 'add'; if (!(a > 0)) return toast('Enter an amount.'); if (await put('ledger/adj-' + uid(), { type: 'adjust', from: add ? 'income' : acc, to: add ? acc : 'income', amount: a, at: Date.now(), month: curM(), note: $('#ad-note').value.trim().slice(0, 80) || (add ? 'Added by Dad' : 'Deducted by Dad') })) { $('#ad-amt').value = ''; $('#ad-note').value = ''; toast('Recorded.'); } },
  async setpin() { const p = $('#pin-set').value.trim(); if (!/^\d{4,8}$/.test(p)) return toast('Use 4 to 8 digits.'); if (await put('private/pin', { pin: p })) { $('#pin-set').value = ''; toast('PIN saved.'); } },
  async starter() { if (S.tasks.length) return; for (const [p, d] of Object.entries(starterDocs())) if (!(await put(p, d))) return; toast('Starter setup loaded.'); }
};
async function approveOne(x) {
  if (!x) return false; if (S.months[x.month]?.closed) { toast('That month is already paid out.'); return false; }
  const room = r2(cfg().monthlyCap - earned(x.month)), amt = Math.max(0, Math.min(Number(x.value) || 0, room));
  if (amt <= 0) { toast('The monthly cap is reached. Reject the claim or raise the cap.'); return false; }
  const t = taskById(x.taskId);
  if (!(await put('ledger/earn-' + x.id, { type: 'earn', from: 'income', to: 'earned', amount: r2(amt), month: x.month, at: Date.now(), note: (t?.name || 'Task') + ' · ' + dNice(x.date), claimId: x.id }))) return false;
  return upd('claims/' + x.id, { status: 'approved', paid: r2(amt), decidedAt: Date.now() });
}

const OPEN = new Set(['vpre', 'editsub', 'canceledit']);
const DADONLY = new Set(['approve', 'approveall', 'reject', 'vload', 'vdecline', 'payday', 'savetask', 'toggletask', 'addtask', 'saverules', 'adjust', 'setpin', 'starter']);
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b || b.disabled) return; const act = b.dataset.act;
  if (b.dataset.confirm && !b.classList.contains('armed')) { b.classList.add('armed'); b.dataset.t = b.textContent; b.textContent = 'Tap again to confirm'; setTimeout(() => { if (b.isConnected && b.classList.contains('armed')) { b.classList.remove('armed'); b.textContent = b.dataset.t; } }, 3500); return; }
  if (b.classList.contains('armed')) { b.classList.remove('armed'); b.textContent = b.dataset.t; }
  if (!OPEN.has(act) && !need()) return; if (DADONLY.has(act) && role !== 'parent') return toast('Only Dad can do that.');
  b.disabled = true; try { await A[act]?.(b); } finally { b.disabled = false; }
});
$('#logday').addEventListener('change', render); $('#pj-dep').addEventListener('input', proj); $('#pj-m').addEventListener('change', proj);
document.addEventListener('focusout', () => setTimeout(() => { if (document.querySelector('[data-stale="1"]')) render(); }, 0));
$('#modebtn').addEventListener('click', () => { if (role === 'parent') { setMode('graham'); toast("Switched to Graham's view."); } else if (pin && pin.pin) { $('#pinbox').style.display = 'flex'; $('#pinin').focus(); } else setMode('parent'); });
$('#pinok').addEventListener('click', () => { if ($('#pinin').value === String(pin?.pin)) { $('#pinin').value = ''; $('#pinbox').style.display = 'none'; setMode('parent'); } else toast('Wrong PIN.'); });
$('#pinin').addEventListener('keydown', e => { if (e.key === 'Enter') $('#pinok').click(); });

function route() { const h = location.hash.slice(1); view = ['tasks', 'budget', 'subs', 'savings', 'history', 'learn', 'dad'].includes(h) ? h : 'tasks'; if (view === 'dad' && role !== 'parent') view = 'tasks'; render(); }
addEventListener('hashchange', route);

/* ================= install (PWA) ================= */
let deferred = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('#installbtn').hidden = false; });
$('#installbtn').addEventListener('click', async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice.catch(() => { }); deferred = null; $('#installbtn').hidden = true; });
addEventListener('appinstalled', () => { $('#installbtn').hidden = true; toast('Money HQ installed.'); });
if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) $('#installhelp').hidden = true;
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => { });

/* ================= data subscriptions ================= */
function listen() {
  unsubs.forEach(u => { try { u(); } catch { } }); unsubs = []; loaded.clear(); S.ready = false;
  const N = ['settings', 'tasks', 'claims', 'ledger', 'moves', 'subs', 'requests', 'months', 'plans'];
  const timer = setTimeout(() => { if (!S.ready) status('Still connecting… check your internet connection.'); }, 10000);
  const got = n => { loaded.add(n); if (loaded.size >= N.length && !S.ready) { S.ready = true; clearTimeout(timer); status(''); } render(); };
  const err = n => e => status('Could not load ' + n + ': ' + errMsg(e));
  unsubs.push(store.doc('settings/main').onSnapshot(s => { S.settings = s.exists ? { ...s.data() } : {}; got('settings'); }, err('settings')));
  for (const n of ['tasks', 'claims', 'ledger', 'moves', 'subs', 'requests']) unsubs.push(store.collection(n).onSnapshot(s => { S[n] = s.docs.map(d => ({ ...d.data(), id: d.id })); if (n === 'tasks') S.tasksFromCache = s.fromCache; got(n); }, err(n)));
  for (const n of ['months', 'plans']) unsubs.push(store.collection(n).onSnapshot(s => { const o = {}; s.docs.forEach(d => o[d.id] = d.data()); S[n] = o; got(n); }, err(n)));
  if (isDad) unsubs.push(store.doc('private/pin').onSnapshot(s => { pin = s.exists ? s.data() : null; }, () => { }));
}
function clearData() { Object.assign(S, { settings: {}, tasks: [], claims: [], ledger: [], moves: [], subs: [], requests: [], months: {}, plans: {}, ready: false }); }

/* ================= start ================= */
(async () => {
  route();
  if (DEMO) {
    store = localStore(); signedIn = true; isDad = true; $('#demo').hidden = false;
    computeRole(); listen(); route(); return;
  }
  try { store = await firebaseStore(); }
  catch (e) { status('Could not start Firebase. Check config.js. ' + errMsg(e)); return; }
  const { auth, A: Au } = store;
  const login = $('#login');
  $('#loginform').addEventListener('submit', async e => {
    e.preventDefault(); $('#li-msg').textContent = 'Signing in…';
    try { await Au.signInWithEmailAndPassword(auth, $('#li-email').value.trim(), $('#li-pass').value); $('#li-pass').value = ''; $('#li-msg').textContent = ''; }
    catch (er) { $('#li-msg').textContent = /invalid|wrong|not-found|credential/i.test(er.code || '') ? 'Email or password is wrong.' : 'Could not sign in: ' + (er.code || er.message); }
  });
  $('#li-forgot').addEventListener('click', async () => {
    const em = $('#li-email').value.trim(); if (!em) { $('#li-msg').textContent = 'Type your email first.'; return; }
    try { await Au.sendPasswordResetEmail(auth, em); $('#li-msg').textContent = 'Reset email sent, if that account exists.'; } catch (er) { $('#li-msg').textContent = 'Could not send: ' + (er.code || er.message); }
  });
  $('#signout').addEventListener('click', () => Au.signOut(auth));
  Au.onAuthStateChanged(auth, u => {
    unsubs.forEach(f => { try { f(); } catch { } }); unsubs = []; clearData(); pin = null;
    if (!u) { signedIn = false; isDad = false; login.style.display = 'flex'; computeRole(); render(); return; }
    if (u.uid !== CFG.dadUid && u.uid !== CFG.grahamUid) {
      signedIn = false; login.style.display = 'flex';
      $('#li-msg').textContent = 'This account is not set up for Money HQ (its UID is not in config.js).'; Au.signOut(auth); return;
    }
    login.style.display = 'none'; signedIn = true; isDad = u.uid === CFG.dadUid;
    computeRole(); listen(); route();
  });
})();
console.info('Money HQ', VERSION, DEMO ? '(demo mode)' : '(Firebase)');
