// ==UserScript==
// @name         UzBron — bilet kuzatuvi
// @namespace    uzbron
// @version      1.9.11
// @description  eticket.uzrailpass.uz: kuzatuv, bilet chiqsa signal, kirishingiz bilan darhol band qilish. Shaxsiy foydalanish uchun.
// @match        https://eticket.uzrailpass.uz/*
// @run-at       document-start
// @noframes
// @grant        none
// @downloadURL  https://raw.githubusercontent.com/karimovsherali23/uzbron-skript/main/uzbron.user.js
// @updateURL    https://raw.githubusercontent.com/karimovsherali23/uzbron-skript/main/uzbron.user.js
// ==/UserScript==
/* UzBron: kabinet va kuzatuv. eticket.uzrailpass.uz sahifasi ichida ishlaydi.
 *
 * Hamma so'rovlar saytning o'z sahifasidan, foydalanuvchi o'zi kirgan sessiya bilan,
 * saytning o'z sahifalari yuboradigan so'rovlar bilan yuboriladi. Sayt 403/429 yoki
 * cheklov qaytarsa, dastur to'xtab kutadi va xabar beradi: hech narsani aylanib o'tmaydi.
 */
(function (root) {
  'use strict';

  /* ===================== 1. Sof mantiq (tarmoqsiz, testlanadi) ===================== */
  var L = (function () {
    var KINDS = { plaskart: 'Плацкартный', kupe: 'Купе' };
    var KIND_LABEL = { plaskart: 'Plaskart', kupe: 'Kupe' };
    var ORDER_MAX = 4;     // sayt bitta buyurtmada 4 tadan ortiq chipta bermaydi
    var MAX_GAP = 2;

    function kindOf(text) {
      var t = String(text || '').toLowerCase();
      if (t.indexOf('плацкарт') === 0 || t.indexOf('plaskart') === 0 || t.indexOf('platskart') === 0) return 'plaskart';
      if (t.indexOf('купе') === 0 || t.indexOf('kupe') === 0 || t.indexOf('coupe') === 0) return 'kupe';
      return null;
    }

    function intList(a) {
      var out = [], seen = {};
      for (var i = 0; i < (a || []).length; i++) {
        var n = parseInt(a[i], 10);
        if (isNaN(n)) return null;
        if (!seen[n]) { seen[n] = 1; out.push(n); }
      }
      return out.sort(function (x, y) { return x - y; });
    }

    // Free non-side seats. [] when the layout cannot be proven (fail closed).
    function mainSeats(car, kind) {
      var total = ((car.schema || {}).seatsCount) || 0;
      var places = intList(car.places);
      if (!places) return [];
      var d = car.seatDetail || {};
      var known = d.down != null && d.up != null;
      var bound;
      if (kind === 'kupe') bound = places.length ? places[places.length - 1] : 0;
      else if (total && total % 6 === 0) bound = total * 2 / 3;
      else return [];
      var main = places.filter(function (p) { return p > 0 && p <= bound; });
      if (!known) return (kind === 'kupe' || total === 54) ? main : [];
      var down = main.filter(function (p) { return p % 2; }).length;
      if (down !== d.down || main.length - down !== d.up) return [];
      if (kind === 'plaskart') {
        var side = places.filter(function (p) { return p > bound; });
        var sd = side.filter(function (p) { return p % 2; }).length;
        if (sd !== (d.lateralDn || 0) || side.length - sd !== (d.lateralUp || 0)) return [];
      }
      return main;
    }

    function sideSeats(car, kind) {
      if (kind !== 'plaskart') return [];
      var total = ((car.schema || {}).seatsCount) || 0;
      var places = intList(car.places);
      if (!places || !(total && total % 6 === 0)) return [];
      var bound = total * 2 / 3;
      var side = places.filter(function (p) { return p > bound; });
      var d = car.seatDetail || {};
      if (d.lateralDn != null && d.lateralUp != null) {
        var sd = side.filter(function (p) { return p % 2; }).length;
        if (sd !== (d.lateralDn || 0) || side.length - sd !== (d.lateralUp || 0)) return [];
      }
      return side;
    }

    function compartment(s) { return Math.floor((s - 1) / 4); }

    function spread(win) {
      var comps = {}, list = [];
      win.forEach(function (s) { var c = compartment(s); if (!comps[c]) { comps[c] = 1; list.push(c); } });
      list.sort(function (a, b) { return a - b; });
      var odd = win.filter(function (s) { return s % 2; }).length;
      var need = Math.max(Math.ceil(win.length / 4), Math.ceil(odd / 2), Math.ceil((win.length - odd) / 2));
      return [list.length, need, list[list.length - 1] - list[0] + 1 - list.length];
    }

    function isTogether(win) { var s = spread(win); return s[0] === s[1] && s[2] <= MAX_GAP; }

    function serviceOf(grp, car) { return ((car.schema || {}).service) || ((grp.services || {}).type) || ''; }

    function groups(train, kinds, fn) {
      (train.carGroup || []).forEach(function (grp) {
        var kind = kindOf(grp.type || grp.typeShow || '');
        if (!kind || kinds.indexOf(kind) < 0) return;
        if (grp.occupancyType != null && grp.occupancyType !== 'GENERAL') return;
        (grp.cars || []).forEach(function (car) {
          var service = serviceOf(grp, car);
          if (service) fn(kind, car, service);
        });
      });
    }

    function pick(kind, car, win, level, service) {
      return { kind: kind, car: String(car.number), seats: win, level: level, carType: KINDS[kind], service: service,
               total: ((car.schema || {}).seatsCount) || 0 };
    }

    // Lower (odd) / upper (even) / bokovoy candidates for one berth tier.
    function tierPicks(train, kinds, count, together, tier) {
      var found = [];
      groups(train, kinds, function (kind, car, service) {
        var pool, level;
        if (tier === 'bokovoy') { pool = sideSeats(car, kind); level = ''; }
        else {
          var main = mainSeats(car, kind);
          if (tier === 'lower') { pool = main.filter(function (s) { return s % 2; }); level = 'lower'; }
          else { pool = main.filter(function (s) { return !(s % 2); }); level = 'upper'; }
        }
        for (var i = 0; i + count <= pool.length; i++) {
          var win = pool.slice(i, i + count);
          if (together) {
            if (tier === 'bokovoy') {
              var cs = {}; win.forEach(function (s) { cs[compartment(s)] = 1; });
              if (Object.keys(cs).length !== 1) continue;
            } else if (!isTogether(win)) continue;
          }
          found.push({ key: [kinds.indexOf(kind), win[win.length - 1] - win[0], win[0]], p: pick(kind, car, win, level, service) });
        }
      });
      return sortPicks(found);
    }

    // Main (non-side) seats; at least lowerNeeded of them lower.
    function candidates(train, kinds, count, lowerNeeded, together, exactLower) {
      var found = [];
      groups(train, kinds, function (kind, car, service) {
        var main = mainSeats(car, kind);
        var pools = [['', main], ['lower', main.filter(function (s) { return s % 2; })],
                     ['upper', main.filter(function (s) { return !(s % 2); })]];
        var seen = {};
        pools.forEach(function (pl) {
          var level = pl[0], pool = pl[1];
          for (var i = 0; i + count <= pool.length; i++) {
            var win = pool.slice(i, i + count), key = win.join(',');
            var lows = win.filter(function (s) { return s % 2; }).length;
            if (seen[key] || lows < lowerNeeded) continue;
            if (exactLower != null && lows !== exactLower) continue;
            if (together && !isTogether(win)) continue;
            seen[key] = 1;
            var sp = spread(win);
            found.push({ key: [kinds.indexOf(kind), sp[0] - sp[1], sp[2], -lows, win[win.length - 1] - win[0], win[0]],
                         p: pick(kind, car, win, level, service) });
          }
        });
      });
      return sortPicks(found);
    }

    function sortPicks(found) {
      found.sort(function (a, b) {
        for (var i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
        return 0;
      });
      return found.map(function (f) { return f.p; });
    }

    // Which seats to try for this watch, best first.
    function choose(seatMap, w) {
      var n = w.people.length, kinds = w.kinds;
      var lowFlags = (w.lowerFor || []).length;
      var out;
      if (w.berth === 'mix') {
        var nl = Math.max(0, Math.min(n, +w.lowerCount || 0));
        out = candidates(seatMap, kinds, n, nl, w.together, nl);
        // Bitta bo'lim topilmasa: shu vagonda eng yaqin joylar. Avval pastki/yuqori soni saqlanadi, keyin istalgani.
        if (!out.length && w.nearOk) out = candidates(seatMap, kinds, n, nl, false, nl);
        if (!out.length && w.nearOk) out = candidates(seatMap, kinds, n, lowFlags, true);
        if (!out.length && w.nearOk) out = candidates(seatMap, kinds, n, lowFlags, false);
        out = near(out, w);
      }
      else if (w.berth === 'lower') out = candidates(seatMap, kinds, n, n, w.together);
      else if (w.berth === 'upper') out = tierPicks(seatMap, kinds, n, w.together, 'upper');
      else out = candidates(seatMap, kinds, n, lowFlags, w.together);
      if (!out.length && w.nearOk && w.together && w.berth !== 'mix') {
        out = near(w.berth === 'upper' ? tierPicks(seatMap, kinds, n, false, 'upper')
          : candidates(seatMap, kinds, n, w.berth === 'lower' ? n : lowFlags, false), w);
      }
      if (!out.length && w.bokovoy && kinds.indexOf('plaskart') >= 0 && w.berth !== 'lower')
        out = tierPicks(seatMap, ['plaskart'], n, w.together, 'bokovoy');
      return out;
    }

    // "Yaqinroq" deganda: joylar ko'pi bilan 3 ta qo'shni bo'lim ichida; eng zich birinchi.
    function near(list, w) {
      if (!w.nearOk) return list;
      return list.filter(function (p) {
        var s = p.seats; return compartment(s[s.length - 1]) - compartment(s[0]) <= 2;
      }).sort(function (a, b) {
        var sa = spread(a.seats), sb = spread(b.seats);
        return (sa[0] - sb[0]) || (sa[2] - sb[2]) || ((a.seats[a.seats.length - 1] - a.seats[0]) - (b.seats[b.seats.length - 1] - b.seats[0]));
      });
    }

    // Passengers in seat order; those who need a lower berth get odd seats.
    function assign(people, seats) {
      var need = people.filter(function (p) { return p.lower; });
      var rest = people.filter(function (p) { return !p.lower; });
      var slots = {};
      seats.forEach(function (s) { if (s % 2 && need.length) slots[s] = need.shift(); });
      if (need.length) throw new Error('pastki joy yetmaydi');
      seats.forEach(function (s) { if (!slots[s]) slots[s] = rest.shift(); });
      return seats.map(function (s) { return slots[s]; });
    }

    function pad(n) { return (n < 10 ? '0' : '') + n; }

    // 'DD.MM.YYYY HH:mm' or ISO -> ['YYYY-MM-DD', 'HH:mm:ss']
    function splitDate(s) {
      s = String(s || '');
      var tm = '00:00:00', m = s.match(/(\d{2}:\d{2}(:\d{2})?)/);
      if (m) { tm = m[1]; if (tm.length === 5) tm += ':00'; }
      var iso = s.match(/(\d{4})-(\d{2})-(\d{2})/);
      if (iso) return [iso[0], tm];
      var dmy = s.match(/(\d{2})\.(\d{2})\.(\d{4})/);
      if (dmy) return [dmy[3] + '-' + dmy[2] + '-' + dmy[1], tm];
      return [s, tm];
    }

    function ageOn(birth, date) {
      var m = String(birth || '').match(/(\d{2})\.(\d{2})\.(\d{4})/);
      if (!m) return null;
      var d = +m[1], mo = +m[2], y = +m[3];
      var p = date.split('-'), ty = +p[0], tm = +p[1], td = +p[2];
      return ty - y - ((tm < mo || (tm === mo && td < d)) ? 1 : 0);
    }

    function ticket(fr, date) {
      var disc = fr.discount || null, names = (disc && disc.names) || {};
      var last = String(names.lastName || fr.lastname || '').trim();
      var first = String(names.firstName || fr.firstname || '').trim();
      var mid = String(names.middleName || fr.midname || '').trim();
      var bd = fr.birthDay || '', m = String(bd).match(/(\d{2})\.(\d{2})\.(\d{4})/);
      var age = ageOn(bd, date), mode = 'FULL';
      if (disc) mode = 'DISCOUNTED';
      else if (age != null && age >= 5 && age < 10) mode = 'CHILD';
      return {
        passengerInfo: {
          fullName: [last, first].concat(mid ? [mid] : []).join('='),
          documentId: fr.doc, documentType: fr.docType || 'ПУ',
          gender: (fr.sex === 'F' || fr.sex === 'Ж') ? 'FEMALE' : 'MALE',
          citizenship: fr.citizenship || 'UZB',
          birthday: m ? (m[3] + '-' + m[2] + '-' + m[1]) : bd,
          regionId: '03', discountType: (disc && disc.type) || 'REGULAR',
          referenceDocument: disc ? disc.pinfl : null, prefix: null, tariffCode: null, child: null
        },
        pricingMode: mode, hasPatronymics: !!mid
      };
    }

    function reserveBody(o) {
      var dep = splitDate(o.train.departureDate), arr = splitDate(o.train.arrivalDate);
      var s = o.pick.seats, req = { seatsRange: s[0] + '-' + s[s.length - 1] };
      if (o.pick.level === 'lower') req.seatsBottom = s.length;
      else if (o.pick.level === 'upper') req.seatsTop = s.length;
      return {
        channel: 'WEB', orderKind: 'RETAIL', paymentMode: 'CARD',
        groupType: 'INDIVIDUALS', orderType: 'INDIVIDUAL',
        providerType: o.train.providerType || 'EXPRESS', documentMode: 'NAMED',
        subItems: [{
          trainInfo: { trainNumber: o.train.number, carNumber: o.pick.car, carType: o.pick.carType,
                       serviceClass: o.pick.service, directionSequence: 1, brand: o.train.brand },
          departure: { code: o.dep.code, name: o.dep.name, date: dep[0], time: dep[1] },
          arrival: { code: o.arv.code, name: o.arv.name, date: arr[0], time: arr[1] },
          hasInsurance: false, hasCateringOrder: null, hasGreenTicket: false,
          reserveSeatRequirements: req,
          tickets: o.people.map(function (p) { return ticket(p, o.date); })
        }],
        webCustomer: o.customer
      };
    }

    // Prefilter on trains/list: keep trains that may have enough seats of a wanted kind.
    function trainOk(tr, w, n) {
      if ((tr.providerType || 'EXPRESS') !== 'EXPRESS') return false;
      if (w.train && String(w.train).trim() && String(tr.number || '').indexOf(String(w.train).trim()) < 0) return false;
      var t = splitDate(tr.departureDate)[1].slice(0, 5);
      if (w.timeFrom && t < w.timeFrom) return false;
      if (w.timeTo && t > w.timeTo) return false;
      var cars = tr.cars || [];
      if (!cars.length) return true;
      return cars.some(function (c) {
        var k = kindOf(c.type || '');
        if (!k || w.kinds.indexOf(k) < 0) return false;
        return c.freeSeats == null || c.freeSeats >= n;
      });
    }

    function berthLabel(seats, total, kind) {
      var bound = (kind === 'plaskart' && total && total % 6 === 0) ? total * 2 / 3 : 1e9;
      var side = seats.some(function (s) { return s > bound; });
      var allOdd = seats.every(function (s) { return s % 2; }), allEven = seats.every(function (s) { return !(s % 2); });
      return (allOdd ? 'pastki' : allEven ? 'yuqori' : 'pastki+yuqori') + (side ? ', bokovoy' : '');
    }

    function chunks(a, n) { var out = []; for (var i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; }

    /* Saytning ofertasi: bitta buyurtmada ko'pi bilan 4 yo'lovchi; chegirmali chiptalar alohida buyurtma bilan;
     * turli vagonlar alohida buyurtma. Shu qoidalarga ko'ra yo'lovchilarni buyurtmalarga bo'ladi. Har bir buyurtmaga
     * tanlangan joylarning ketma-ket bo'lagi beriladi (saytdagidek: bir buyurtmada joylar yonma-yon tanlanadi).
     * -> [{people, seats}] yoki null (pastki joy talabini bajarib bo'lmasa). */
    function planOrders(people, seats) {
      var byKind = {}, keys = [];
      people.forEach(function (p) {
        var k = (p.discount && p.discount.type) || 'REGULAR';
        if (!byKind[k]) { byKind[k] = []; keys.push(k); }
        byKind[k].push(p);
      });
      var groups = [];
      keys.forEach(function (k) { chunks(byKind[k], ORDER_MAX).forEach(function (g) { groups.push(g); }); });
      var orders = permutations(groups.length).slice(0, 24);
      for (var o = 0; o < orders.length; o++) {
        var off = 0, plan = [], ok = true;
        for (var i = 0; i < orders[o].length && ok; i++) {
          var g = groups[orders[o][i]], part = seats.slice(off, off + g.length);
          off += g.length;
          try { plan.push({ people: assign(g, part), seats: part }); } catch (e) { ok = false; }
        }
        if (ok) return plan;
      }
      return null;
    }
    function permutations(n) {
      if (n <= 1) return [[0].slice(0, n)];
      var out = [];
      permutations(n - 1).forEach(function (p) { for (var i = p.length; i >= 0; i--) out.push(p.slice(0, i).concat([n - 1], p.slice(i))); });
      return out;
    }

    return { KINDS: KINDS, KIND_LABEL: KIND_LABEL, ORDER_MAX: ORDER_MAX, kindOf: kindOf, mainSeats: mainSeats,
             sideSeats: sideSeats, candidates: candidates, tierPicks: tierPicks, choose: choose, assign: assign,
             isTogether: isTogether, splitDate: splitDate, ageOn: ageOn, ticket: ticket, reserveBody: reserveBody,
             trainOk: trainOk, berthLabel: berthLabel, chunks: chunks, planOrders: planOrders, pad: pad };
  })();

  if (typeof module === 'object' && module.exports) { module.exports = L; return; }
  if (!root || !root.document) return;
  if (root.__uzb) { try { root.__uzb.attach(); } catch (e) {} return; }

  /* ===================== 2. Holat va saqlash ===================== */
  var W = root, D = root.document;
  var A = W.UzBron || webBridge();

  // Firefox/Chrome'da (ilovasiz) ishlaganda: signal, bildirishnoma va ekranni yoqiq tutish brauzerning o'zida.
  function webBridge() {
    var ctx = null, alarmT = null, wake = null, wantWake = false;
    function audio() {
      try { ctx = ctx || new (W.AudioContext || W.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume(); } catch (e) {}
      return ctx;
    }
    // Ovoz faqat foydalanuvchi bir marta bosgandan keyin ruxsat etiladi: birinchi bosishda tayyorlab qo'yamiz.
    try { D.addEventListener('pointerdown', audio, { capture: true }); } catch (e) {}
    function beep(c, t, vol) {
      var o = c.createOscillator(), g = c.createGain();
      o.type = 'square'; o.frequency.value = 880; o.connect(g); g.connect(c.destination);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
      g.gain.setValueAtTime(vol, t + 0.25); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.start(t); o.stop(t + 0.32);
    }
    function ring() {
      stop();
      var c = audio(); if (!c) return;
      var started = now();
      (function burst() {
        if (now() - started > 90 * 1000) { stop(); return; }
        var vol = Math.min(1, 0.3 + (now() - started) / 30000 * 0.7);   // 30% dan 100% gacha sekin
        var t = c.currentTime;
        for (var i = 0; i < 4; i++) beep(c, t + i * 0.4, vol);
        try { W.navigator.vibrate && W.navigator.vibrate([400, 200, 400, 200, 800]); } catch (e) {}
        alarmT = setTimeout(burst, 2600);
      })();
    }
    function stop() { clearTimeout(alarmT); alarmT = null; }
    async function lock() {
      if (!wantWake || !W.navigator.wakeLock || D.visibilityState !== 'visible') return;
      try { wake = await W.navigator.wakeLock.request('screen'); } catch (e) {}
    }
    try { D.addEventListener('visibilitychange', lock); } catch (e) {}
    return {
      notify: function (title, text, loud) {
        try {
          if (W.Notification && W.Notification.permission === 'granted') new W.Notification(title, { body: text, requireInteraction: !!loud, tag: 'uzbron' });
        } catch (e) {}
        if (loud) ring();
      },
      stopAlarm: stop,
      watching: function () {},
      keepScreenOn: function (on) {
        wantWake = !!on;
        if (on && !wake) lock();
        if (!on && wake) { try { wake.release(); } catch (e) {} wake = null; }
      },
      batterySettings: function () {
        toast('Telefon sozlamalarida Firefox uchun "Batareya tejash"ni "Cheklovsiz" qiling.');
      },
      batteryFree: function () { return true; },
      toast: function (m) { toast(m); },
      version: function () { return '1.9.11 (brauzer)'; },
      web: true,
      askNotify: function () { try { if (W.Notification) W.Notification.requestPermission(); } catch (e) {} audio(); },
      unlockAudio: audio
    };
  }
  function toast(m) {
    try {
      var d = D.createElement('div');
      d.textContent = m;
      d.style.cssText = 'position:fixed;left:12px;right:12px;bottom:70px;z-index:2147483647;background:#14211c;color:#fff;padding:12px 14px;border-radius:10px;font:15px system-ui;box-shadow:0 4px 14px rgba(0,0,0,.3)';
      D.documentElement.appendChild(d);
      setTimeout(function () { d.remove(); }, 4500);
    } catch (e) {}
  }
  var K = { watches: 'uzb_watches_v1', people: 'uzb_people_v1', cfg: 'uzb_cfg_v1', log: 'uzb_log_v1', run: 'uzb_run_v1', friends: 'uzb_friend_names_v1',
            pending: 'uzb_pending_v1', leader: 'uzb_leader_v1', lock: 'uzb_booklock_v1' };
  var STATIONS = [['2900000', 'Toshkent'], ['2900970', 'Nukus'], ['2900700', 'Samarqand'], ['2900800', 'Buxoro'],
    ['2900172', 'Xiva'], ['2900750', 'Qarshi'], ['2900930', 'Navoiy'], ['2900720', 'Jizzax'], ['2900255', 'Termiz'],
    ['2900680', 'Andijon'], ['2900940', 'Namangan'], ['2900880', "Qo'qon"], ['2900920', "Marg'ilon"], ['2900796', 'Shahrisabz']];
  var DISCOUNTS = [['', "Chegirmasiz"], ['STUDENT', 'Talaba'], ['PENSIONER', 'Pensioner'], ['DISABLED', 'Nogironligi bor'],
    ['ELDERLY_ALONE', "Yolg'iz keksa"], ['ELDERLY_ALONE_CARER', "Yolg'iz keksa hamrohi"]];
  var CFG_DEF = { interval: 60, todayInterval: 20, phone: '', tgToken: '', tgChat: '', screenOn: true };

  function load(k, def) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? def : v; } catch (e) { return def; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  var cfg = Object.assign({}, CFG_DEF, load(K.cfg, {}));
  // Bir martalik sozlash havolasi: ...#uzbtg=TOKEN,CHAT (manzilning # dan keyingi qismi saytga yuborilmaydi).
  var tgFromLink = false;
  try {
    var mh = String(W.location.hash || '').match(/uzbtg=(\d{6,12}:[\w-]{30,}),(-?\d{3,20})/);
    if (mh) {
      cfg.tgToken = mh[1]; cfg.tgChat = mh[2]; save(K.cfg, cfg); tgFromLink = true;
      W.history.replaceState(null, '', W.location.pathname + W.location.search);
    }
  } catch (e) {}
  var watches = load(K.watches, []);
  var people = load(K.people, {});          // friendId -> {discount, pinfl, lower}
  var friendNames = load(K.friends, {});    // friendId -> "Familiya Ism" (faqat ko'rsatish uchun)
  var logs = load(K.log, []);
  var running = !!load(K.run, false);
  var friendsCache = { at: 0, map: null };  // to'liq ma'lumot faqat xotirada
  var st = { lastTick: 0, nextAt: 0, blockedUntil: 0, authLost: false, busy: false, msg: '', checks: 0, discCache: {}, noDisc: {}, freeSeen: {} };

  function saveAll() { save(K.watches, watches); save(K.people, people); save(K.cfg, cfg); save(K.friends, friendNames); }
  function now() { return Date.now(); }
  function hhmm(t) { var d = new Date(t); return L.pad(d.getHours()) + ':' + L.pad(d.getMinutes()); }
  function todayIso() { var d = new Date(); return d.getFullYear() + '-' + L.pad(d.getMonth() + 1) + '-' + L.pad(d.getDate()); }
  function dmy(iso) { var p = String(iso).split('-'); return p.length === 3 ? p[2] + '.' + p[1] : iso; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function uid() { return Math.random().toString(36).slice(2, 9); }

  function log(msg, kind) {
    logs.unshift({ t: now(), m: String(msg).slice(0, 300), k: kind || '' });
    if (logs.length > 150) logs.length = 150;
    save(K.log, logs);
    try { console.log('[UzBron]', msg); } catch (e) {}
    if (ui && ui.open && ui.view === 'log') render();
  }

  /* Bank sahifasi xato bersa yoki orqaga qaytilsa, bank foydalanuvchini /pages/cancel-order/<id> ga qaytaradi,
     sayt esa o'sha sahifada bronni BEKOR QILADI. Dastur band qilgan bron bunday yo'qolmasligi uchun
     o'sha sahifa ochilishi bilan Buyurtmalarim'ga o'tkazamiz: bron 12 daqiqa davomida saqlanib qoladi. */
  (function guardCancelPage() {
    var m = W.location.pathname.match(/\/pages\/cancel-order\/([^/?#]+)/);
    if (!m) return;
    var oid = decodeURIComponent(m[1]);
    var ours = watches.some(function (w) { return (w.orders || []).some(function (o) { return String(o.oid) === oid; }); });
    if (!ours) return;
    watches.forEach(function (w) { (w.orders || []).forEach(function (o) { if (String(o.oid) === oid) { o.payUrl = null; o.linkTried = false; } }); });
    save(K.watches, watches);
    log('Bank sahifasidan qaytildi. Bron bekor qilinmadi — "Buyurtmalarim"da yoki yangi havola bilan to\'lang.', 'err');
    W.location.replace(W.location.origin + '/uz/cabinet/orders');
    throw new Error('UzBron: cancel-order sahifasi to\'xtatildi');
  })();

  /* ===================== 3. Sayt bilan aloqa ===================== */
  function cookie(n) { var m = D.cookie.match(new RegExp('(?:^|; )' + n + '=([^;]+)')); return m ? decodeURIComponent(m[1]) : null; }
  function payload(t) { try { return JSON.parse(decodeURIComponent(escape(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))))); } catch (e) { return null; } }
  function isJwt(v) { return typeof v === 'string' && v.split('.').length === 3 && v.length > 80 && !!payload(v); }

  // The site's own sign-in token (the site keeps it in its storage after the user signs in).
  function token() {
    var stores = [W.sessionStorage, W.localStorage], best = null;
    for (var s = 0; s < stores.length; s++) {
      try {
        var st0 = stores[s];
        var direct = st0.getItem('token');
        if (isJwt(direct)) return direct;
        for (var i = 0; i < st0.length; i++) {
          var k = st0.key(i);
          if (!k || /refresh|uzb_/i.test(k)) continue;
          var v = st0.getItem(k);
          if (isJwt(v)) best = best || v;
        }
      } catch (e) {}
    }
    return best;
  }
  function account() {
    var t = token(); if (!t) return null;
    var p = payload(t) || {};
    if (p.exp && p.exp * 1000 < now()) return null;
    var phone = String(p.username || p.phone || p.phoneNumber || cfg.phone || p.sub || '').replace(/\D/g, '');
    if (phone.length === 9) phone = '998' + phone;
    return { token: t, id: p.id || p.userId || p.sub || '', phone: phone, exp: p.exp || 0 };
  }

  var lastCall = 0;
  // So'rov 20 soniyada javob bermasa, uziladi: aks holda bitta "osilgan" so'rov butun kuzatuvni to'xtatib qo'yadi.
  function tfetch(url, opt, ms) {
    var ctl = W.AbortController ? new W.AbortController() : null;
    var t = setTimeout(function () { try { ctl && ctl.abort(); } catch (e) {} }, ms || 20000);
    return fetch(url, Object.assign({}, opt || {}, ctl ? { signal: ctl.signal } : {})).finally(function () { clearTimeout(t); });
  }
  async function api(method, path, body) {
    var gap = (st.fast ? 300 : 1200) - (now() - lastCall);   // odatda kamida 1.2 s; band qilishda 0.3 s
    if (gap > 0) await sleep(gap);
    lastCall = now();
    var x = cookie('XSRF-TOKEN');
    if (!x) {
      try { await tfetch('/api/v1/csrf-token', { credentials: 'include' }, 10000); } catch (e) {}
      x = cookie('XSRF-TOKEN') || '';
    }
    // Saytning o'z sahifalari yuboradigan sarlavhalarning aynan o'zi.
    var h = { 'Content-Type': 'application/json', Accept: 'application/json', 'device-type': 'BROWSER', 'Accept-Language': 'uz' };
    var acc = account();
    if (acc) h.Authorization = 'Bearer ' + acc.token;
    var r = await send();
    // Sayt 403 ni eskirgan CSRF belgisi uchun ham beradi va o'zi bir marta yangilab qayta yuboradi.
    // Biz ham shunday qilamiz; ikkinchi marta ham 403 bo'lsa, bu cheklov.
    if (r.status === 403 && !/reserve/.test(path)) {
      try { await tfetch('/api/v1/csrf-token', { credentials: 'include' }, 10000); } catch (e) {}
      r = await send();
    }
    var text = '', json = null;
    try { text = await r.text(); json = text ? JSON.parse(text) : null; } catch (e) {}
    if (r.status === 403 || r.status === 429) limited(r.status);
    if (r.status === 401) authLost();
    if (r.status === 424) techBreak();
    return { status: r.status, json: json, text: text };

    function send() {
      var hh = Object.assign({}, h, { 'X-XSRF-TOKEN': cookie('XSRF-TOKEN') || x });
      return tfetch(path, { method: method, credentials: 'include', headers: hh, body: body == null ? undefined : JSON.stringify(body) }, 20000);
    }
  }

  function techBreak() {
    if (st.blockedUntil > now()) return;
    st.blockedUntil = now() + 10 * 60 * 1000;
    log('Saytda texnik tanaffus. 10 daqiqadan keyin davom etaman.', 'err');
  }

  function limited(code) {
    if (st.blockedUntil > now()) return;
    st.blockedUntil = now() + 15 * 60 * 1000;
    log('Sayt so\'rovlarni cheklayapti (HTTP ' + code + '). 15 daqiqa hech narsa yubormayman.', 'err');
    alertUser('Sayt cheklov qo\'ydi', 'eticket HTTP ' + code + ' qaytardi. Kuzatuv 15 daqiqaga to\'xtadi, keyin o\'zi davom etadi.', false);
  }
  function authLost() {
    if (st.authLost) return;
    st.authLost = true;
    log('Sayt sessiyasi tugadi. Kuzatuv davom etadi; bilet chiqsa, sizni chaqiraman.');
  }

  async function trainsList(date, dep, arv) {
    var r = await api('POST', '/api/v3/handbook/trains/list', {
      directions: { forward: { date: date, depStationCode: dep, arvStationCode: arv } }, routeType: 'INTERCITY' });
    if (r.status !== 200) throw new Error('trains/list HTTP ' + r.status);
    var f = (((r.json || {}).data || {}).directions || {}).forward || {};
    return f.trains || f.list || [];
  }
  async function seatMap(date, dep, arv, number) {
    // Bir tekshiruv ichida bir xil poyezd xaritasi bir marta so'raladi (bir nechta kuzatuv bo'lishib oladi).
    var key = [date, dep, arv, number, account() ? 1 : 0].join('|');
    st.maps = st.maps || {};
    var hit = st.maps[key];
    if (hit && now() - hit.t < 20000) return hit.v;
    var r = await api('POST', '/api/v1/handbook/trains', { depDate: date, depStationCode: dep, arvStationCode: arv, trainNumber: number, trainId: null });
    var v;
    if (r.status === 204 || r.status === 401) v = null;          // xarita berilmadi (kirilmagan yoki joy yo'q)
    else if (r.status !== 200) throw new Error('seat-map HTTP ' + r.status);
    else v = ((r.json || {}).data || {}).train || {};
    st.maps[key] = { t: now(), v: v };
    return v;
  }
  async function stationSearch(name) {
    var r = await api('POST', '/api/v1/handbook/stations/list', { name: name });
    if (r.status !== 200) return [];
    return ((((r.json || {}).data || {}).stations) || []).map(function (s) { return { code: s.code, name: s.name }; });
  }
  async function friends(force) {
    if (!force && friendsCache.map && now() - friendsCache.at < 10 * 60 * 1000) return friendsCache.map;
    var acc = account(); if (!acc) throw new Error('saytga kirilmagan');
    var r = await api('POST', '/api/v1/users/friend/list', { userId: acc.id });
    if (r.status !== 200) throw new Error('friend/list HTTP ' + r.status);
    var map = {}, j = r.json;
    var list = Array.isArray(j) ? j : (j && (Array.isArray(j.data) ? j.data : Array.isArray(j.response) ? j.response
               : (j.data && Array.isArray(j.data.friends)) ? j.data.friends : Array.isArray(j.friends) ? j.friends : null));
    if (!list) throw new Error('yo\'lovchilar ro\'yxati kutilmagan ko\'rinishda keldi');
    list.forEach(function (f) {
      var id = f.id || f.friendId; if (!id) return;
      map[id] = f;
      friendNames[id] = [f.lastname, f.firstname].filter(Boolean).join(' ');
    });
    friendsCache = { at: now(), map: map };
    save(K.friends, friendNames);
    return map;
  }
  async function checkDiscount(fr, extra, w, date, brand) {
    var key = [fr.id || fr.friendId, extra.discount, extra.pinfl, date, w.dep.code, w.arv.code, brand].join('|');
    var hit = st.discCache[key];
    if (hit && hit.until > now()) return hit;
    var p = date.split('-');
    var r = await api('POST', '/api/v2/privileged-users/check', {
      departureStationCode: w.dep.code, arrivalStationCode: w.arv.code, pinfl: extra.pinfl, discountType: extra.discount,
      provider: 'EXPRESS', vendorType: (brand === 'Afrosiyob' || brand === 'Jaloliddin Manguberdi') ? 'Afrosiyob' : 'Default',
      salesChannel: 'ORDER_WEB', departureDate: p[2] + '.' + p[1] + '.' + p[0], docId: fr.doc, birthday: fr.birthDay || '',
      gender: (fr.sex === 'F' || fr.sex === 'Ж') ? 'Female' : 'Male' });
    if (r.status >= 500 || r.status === 401 || r.status === 403 || r.status === 429 || r.status === 408)
      throw new Error('chegirma tekshiruvi HTTP ' + r.status);
    var res;
    if (r.status === 200) res = { ok: true, names: ((r.json || {}).data) || {}, msg: '' };
    else {
      var msg = 'HTTP ' + r.status;
      try { var m = r.json.error[0].message; msg = m.uz || m.ru || msg; } catch (e) {}
      res = { ok: false, names: {}, msg: msg };
    }
    res.until = now() + (res.ok ? 30 : 360) * 60 * 1000;
    st.discCache[key] = res;
    return res;
  }
  // Shu poyezdda sotiladigan chegirma turlari (sayt o'zi ham buyurtma sahifasida shuni so'raydi).
  async function discountsAvailable(date, w, tr) {
    var key = [date, w.dep.code, w.arv.code, tr.number].join('|');
    var hit = st.availCache && st.availCache[key];
    if (hit && hit.until > now()) return hit.kinds;
    var p = date.split('-'), brand = tr.brand || '';
    var r = await api('POST', '/api/v2/discounts/available', {
      departureDate: p[2] + '.' + p[1] + '.' + p[0], departureStationCode: w.dep.code, arrivalStationCode: w.arv.code,
      trainNumber: tr.number, provider: 'EXPRESS', salesChannel: 'ORDER_WEB',
      vendorType: (brand === 'Afrosiyob' || brand === 'Jaloliddin Manguberdi') ? 'Afrosiyob' : 'Default' });
    var kinds = (r.status === 200 && Array.isArray(r.json)) ? r.json.filter(function (x) { return typeof x === 'string'; }) : null;
    st.availCache = st.availCache || {};
    if (kinds) st.availCache[key] = { until: now() + 30 * 60 * 1000, kinds: kinds };
    return kinds;   // null = bilib bo'lmadi
  }
  function refusalText(j, text, status) {
    var msg = '';
    if (j && typeof j === 'object') {
      msg = j.message || j.error || '';
      if (Array.isArray(msg)) { try { msg = msg[0].message; } catch (e) { msg = ''; } }
      if (msg && typeof msg === 'object') msg = msg.uz || msg.ru || msg.en || '';
    }
    return String(msg || text || ('HTTP ' + status)).slice(0, 200);
  }
  async function reserve(body) {
    var r;
    try { r = await api('POST', '/api/v3/universal-orders/reserve', body); }
    catch (e) { return { unknown: 'tarmoq xatosi: ' + e.message }; }
    if (r.status === 200) {
      var oid = r.json && r.json.response;
      if (typeof oid === 'string' && oid) return { oid: oid };
      return { unknown: '200, lekin buyurtma raqami yo\'q' };
    }
    var msg = refusalText(r.json, r.text, r.status);
    if (r.status >= 500 || r.status === 408) return { unknown: 'HTTP ' + r.status + ': ' + msg };
    return { refused: msg, code: r.status };
  }
  async function cancelOrder(oid, acc) {
    try {
      var r = await api('POST', '/api/v3/universal-orders/cancel', { orderId: oid, webCustomer: customer(acc), cashierOperator: null });
      return r.status === 200;
    } catch (e) { return false; }
  }
  async function lifecycle(oid, acc) {
    var r = await api('POST', '/api/v3/universal-orders/get-snapshot', { orderId: oid, userId: acc.id });
    if (r.status !== 200) return '';
    var d = (r.json || {}).response;
    return (d && d.orderId === oid) ? String(d.lifecycle || '') : '';
  }
  function customer(acc) { return { id: acc.id, username: acc.phone, ip: 'eticket.uzrailpass.uz' }; }

  /* To'lov havolasi: saytning o'z to'lov oqimi (Hamkorbank sahifasi). Hech narsa to'lanmaydi va karta
   * ma'lumotlari ishlatilmaydi: faqat bankning to'lov sahifasi manzili olinadi, to'lovni foydalanuvchi o'zi qiladi. */
  var BANK_HOST = 'acq-invoice.hamkorbank.uz';
  function bankUrl(u) {
    try { var x = new URL(String(u)); if (x.protocol === 'https:' && x.host === BANK_HOST) return x.href; } catch (e) {}
    throw new Error('kutilmagan to\'lov manzili');
  }
  function socketFor(uid) {
    return new Promise(function (res, rej) {
      var ws, q = [], waiters = [];
      try { ws = new WebSocket((W.location.protocol === 'https:' ? 'wss://' : 'ws://') + W.location.host + '/ws'); }
      catch (e) { rej(e); return; }
      var t = setTimeout(function () { rej(new Error('WebSocket ulanmadi')); try { ws.close(); } catch (e) {} }, 10000);
      ws.onopen = function () { clearTimeout(t); ws.send(JSON.stringify({ group: uid, subscribe: 1 })); res(api0); };
      ws.onerror = function () { clearTimeout(t); rej(new Error('WebSocket xatosi')); };
      ws.onmessage = function (m) {
        var e = null; try { e = JSON.parse(m.data); } catch (x) {}
        if (!e) return;
        q.push(e); waiters.slice().forEach(function (f) { f(); });
      };
      var api0 = {
        close: function () { try { ws.close(); } catch (e) {} },
        wait: function (oid, ok, bad, secs) {
          return new Promise(function (r2, j2) {
            var end = setTimeout(function () { done(); j2(new Error('javob kelmadi: ' + ok)); }, (secs || 25) * 1000);
            function check() {
              for (var i = 0; i < q.length; i++) {
                var e = q[i], d = e && e.data;
                if (!d || typeof d !== 'object' || d.orderId !== oid) continue;
                if (e.state === bad) { q.splice(i, 1); done(); j2(new Error('sayt rad etdi: ' + bad)); return; }
                if (e.state === ok && e.status === 'Success') { q.splice(i, 1); done(); r2(d); return; }
              }
            }
            function done() { clearTimeout(end); waiters = waiters.filter(function (f) { return f !== check; }); }
            waiters.push(check); check();
          });
        }
      };
    });
  }
  async function payLink(oid, acc) {
    var METHOD = 'HamkorbankWebView', pid = oid + '_PAYMENT', base = W.location.origin;
    var ws = await socketFor(acc.id);
    try {
      await sleep(800);
      var ok = false;
      for (var i = 0; i < 12 && !ok; i++) {             // bank ro'yxatda bir necha soniyadan keyin paydo bo'ladi
        var r = await api('POST', '/api/v3/payment-type/list', { paymentId: pid });
        if (r.status === 200 && Array.isArray(r.json)) ok = r.json.some(function (t) { return (t.paymentTypes || []).indexOf(METHOD) >= 0; });
        if (!ok) await sleep(1500);
      }
      if (!ok) throw new Error('bu buyurtmada Hamkorbank to\'lovi yo\'q');
      var r1 = await api('POST', '/api/v1/payment/select-payment-type', { id: oid, paymentId: pid, type: METHOD, withLoyaltyProgram: null });
      if (r1.status !== 200) throw new Error('to\'lov turini tanlash HTTP ' + r1.status);
      var d = await ws.wait(oid, 'SELECT_PAYMENT_SUCCEEDED', 'SELECT_PAYMENT_FAILED');
      if (!d.paymentSystemId) throw new Error('bank raqami kelmadi');
      var r2 = await api('POST', '/api/v1/hamkorbank-web-view/prepare-payment', { id: d.paymentSystemId,
        failedUrl: base + '/uz/cabinet/orders', successUrl: base + '/uz/pages/status-check' });
      if (r2.status !== 200) throw new Error('to\'lovni tayyorlash HTTP ' + r2.status);
      var d2 = await ws.wait(oid, 'PREPARE_PAYMENT_SUCCEEDED', 'PREPARE_PAYMENT_FAILED');
      return bankUrl(d2.payUrl);
    } finally { ws.close(); }
  }
  var linkBusy = {};
  async function makeLinks(w, acc) {
    // Bitta bron uchun to'lov havolasi faqat bir marta, bir vaqtda bitta so'rov bilan tayyorlanadi:
    // ikki marta tayyorlash bankda ikki to'lov boshlaydi va sayt bronni bekor qilishi mumkin.
    if (linkBusy[w.id]) { A.toast('Havola tayyorlanyapti, kuting…'); return []; }
    linkBusy[w.id] = true;
    try { return await makeLinks0(w, acc); } finally { linkBusy[w.id] = false; if (ui.open) render(); }
  }
  async function makeLinks0(w, acc) {
    var orders = w.orders || [], links = [];
    for (var i = 0; i < orders.length; i++) {
      if (orders[i].payUrl) { links.push(orders[i].payUrl); continue; }
      if (orders[i].linkTried) { log('To\'lov havolasi bu bron uchun allaqachon so\'ralgan: qayta so\'ramayman. "Buyurtmalarim" orqali to\'lang.', 'err'); continue; }
      orders[i].linkTried = true; saveAll();
      try {
        orders[i].payUrl = await payLink(orders[i].oid, acc);
        links.push(orders[i].payUrl); saveAll();
      } catch (e) { orders[i].linkTried = false; saveAll(); log('To\'lov havolasi: ' + e.message + ' — "To\'lov havolasini yaratish" tugmasi bilan qayta urinib ko\'ring.', 'err'); }
    }
    if (links.length) {
      log('To\'lov havolasi tayyor.', 'ok');
      alertUser('💳 To\'lov havolasi', w.name + ': ' + w.note + '\n' + hhmm(Math.max.apply(null, orders.map(function (o) { return o.until; }))) +
        ' gacha to\'lang:\n' + links.join('\n'), false);
    }
    if (ui.open) render();
    return links;
  }

  /* Diagnostika: saytning o'z so'rovlari holatini kuzatish (faqat manzil va holat kodi; tana o'qilmaydi). */
  var diag = { xhr: [] };
  function noteXhr(path, status, why) {
    path = String(path || '').replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    if (path.indexOf('/api/') !== 0) return;
    diag.xhr.unshift(hhmm(now()) + ' ' + status + ' ' + path);
    if (diag.xhr.length > 15) diag.xhr.length = 15;
    if (/\/auth\/(login|register|verify)/.test(path)) {
      var hasCap = false; try { hasCap = !!W.sessionStorage.getItem('captcha'); } catch (e) {}
      log('Saytga kirish so\'rovi: HTTP ' + status + (status === 0 ? ' (so\'rov yuborilmadi yoki to\'xtatildi)' : '') +
          (status !== 200 ? ' · robot tekshiruvi belgisi: ' + (hasCap ? 'bor' : 'YO\'Q') : '') + (why ? ' · javob: ' + why : ''), status === 200 ? 'ok' : 'err');
      setTimeout(function () { if (ui && ui.open) render(); }, 800);
    }
  }
  (function watchSite() {
    try {
      var X = W.XMLHttpRequest && W.XMLHttpRequest.prototype;
      if (!X || X.__uzb) return;
      X.__uzb = true;
      var open0 = X.open, send0 = X.send;
      X.open = function (m, u) { this.__uzbUrl = u; return open0.apply(this, arguments); };
      X.send = function () {
        var x = this;
        try { x.addEventListener('loadend', function () {
          var why = '';
          // Faqat kirish xatosi matni (unda token bo'lmaydi). Muvaffaqiyatli javob o'qilmaydi.
          if (x.status !== 200 && /\/auth\//.test(String(x.__uzbUrl))) {
            try {
              var r = x.response; if (r && typeof r === 'object') r = JSON.stringify(r);
              why = String(r || x.responseText || '').replace(/eyJ[\w.-]+/g, '…').slice(0, 220);
            } catch (e) {}
          }
          noteXhr(x.__uzbUrl, x.status, why);
        }); } catch (e) {}
        return send0.apply(this, arguments);
      };
    } catch (e) {}
    try {
      W.addEventListener('error', function (e) { log('Sahifa xatosi: ' + (e.message || '') + ' ' + String(e.filename || '').split('/').pop() + ':' + (e.lineno || ''), 'err'); });
    } catch (e) {}
  })();
  function diagText() {
    var keys = function (s) { try { var a = []; for (var i = 0; i < s.length; i++) a.push(s.key(i)); return a.filter(function (k) { return !/^uzb_/.test(k); }).join(', ') || '-'; } catch (e) { return 'o\'qib bo\'lmadi'; } };
    var t = token(), p = t ? payload(t) : null;
    return [
      'Sahifa: ' + W.location.pathname,
      'Internet (navigator.onLine): ' + (W.navigator.onLine ? 'bor' : 'YO\'Q'),
      'Kirish belgisi (token): ' + (t ? 'topildi' + (p && p.exp ? ', ' + hhmm(p.exp * 1000) + ' gacha' : '') + (p && p.exp && p.exp * 1000 < now() ? ' (ESKIRGAN)' : '') : 'topilmadi'),
      'Telefon soati: ' + new Date().toLocaleString(),
      'sessionStorage: ' + keys(W.sessionStorage),
      'localStorage: ' + keys(W.localStorage),
      'Cookie nomlari: ' + (D.cookie.split(';').map(function (c) { return c.split('=')[0].trim(); }).filter(Boolean).join(', ') || '-'),
      'Brauzer: ' + String(W.navigator.userAgent).replace(/^Mozilla\/5\.0 /, '').slice(0, 140),
      'Skript tekshiruvlari: ' + st.checks + ' ta, oxirgisi ' + (st.lastTick ? hhmm(st.lastTick) : '-') + (st.blockedUntil > now() ? ' · cheklov ' + hhmm(st.blockedUntil) + ' gacha' : '') + (running ? '' : ' · KUZATUV O\'CHIQ'),
      'Saytning oxirgi so\'rovlari:'
    ].concat(diag.xhr.length ? diag.xhr : ['(hali yo\'q)']).join('\n');
  }

  /* ===================== 4. Kuzatuv dvigateli ===================== */
  function alertUser(title, text, loud) {
    try { A.notify(title, text, !!loud); } catch (e) {}
    if (cfg.tgToken && cfg.tgChat) {
      try {
        fetch('https://api.telegram.org/bot' + encodeURIComponent(cfg.tgToken) + '/sendMessage', {
          method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'chat_id=' + encodeURIComponent(cfg.tgChat) + '&text=' + encodeURIComponent(title + '\n' + text) });
      } catch (e) {}
    }
  }

  function activeWatches() { return watches.filter(function (w) { return w.status === 'active'; }); }
  function liveDates(w) { var t = todayIso(); return (w.dates || []).filter(function (d) { return d >= t; }).sort(); }

  function setStatus(w, status, note) {
    w.status = status; w.note = note || ''; w.changed = now();
    saveAll();
  }

  async function tick() {
    if (st.busy && now() - (st.busyAt || 0) > 120000) { st.busy = false; log('Tekshiruv osilib qolgan edi, qayta boshladim.', 'err'); }
    if (!running || st.busy) return;
    st.busyAt = now();
    if (st.blockedUntil > now()) { st.msg = 'Sayt cheklovi: ' + hhmm(st.blockedUntil) + ' gacha kutyapman'; return; }
    if (!leader()) { st.msg = 'Kuzatuv boshqa varaqda ishlayapti'; return; }
    // Qidirish uchun saytga kirish shart emas. Kirish faqat band qilishda kerak.
    var acc = account();
    st.maps = {};                          // har tekshiruvda yangi xarita
    if (st.authLost && acc) { st.authLost = false; log('Saytga kirilgan, davom etyapman.', 'ok'); }
    st.busy = true;
    try {
      if (acc) await followHeld(acc);
      // Har bir yo'nalish+sana uchun bitta qidiruv, kuzatuvlar o'rtasida bo'lishiladi.
      var routes = {};
      activeWatches().forEach(function (w) {
        var ds = liveDates(w);
        if (!ds.length) { setStatus(w, 'paused', 'Sanalar o\'tib ketdi'); return; }
        ds.forEach(function (d) { var k = w.dep.code + '|' + w.arv.code + '|' + d; (routes[k] = routes[k] || []).push(w); });
      });
      // Bugungi sana tez-tez (standart 20 s), keyingi kunlar odatdagi oraliqda (standart 60 s).
      st.lastAt = st.lastAt || {};
      var today = todayIso();
      var keys = Object.keys(routes).filter(function (k) {
        var every = (k.split('|')[2] === today ? todayEvery() : normalEvery()) - 1500;
        return !st.lastAt[k] || now() - st.lastAt[k] >= every;
      });
      for (var i = 0; i < keys.length; i++) {
        if (!running || st.blockedUntil > now()) break;
        var p = keys[i].split('|'), date = p[2], trains;
        st.lastAt[keys[i]] = now();
        try { trains = await trainsList(date, p[0], p[1]); }
        catch (e) { log(dmy(date) + ': ' + e.message, 'err'); continue; }
        st.checks++;
        noteRoute(keys[i], trains);
        var ws = routes[keys[i]];
        for (var j = 0; j < ws.length; j++) {
          if (ws[j].status !== 'active') continue;
          try { await tryDate(ws[j], date, trains, acc); }
          catch (e) { log(ws[j].name + ' ' + dmy(date) + ': ' + e.message, 'err'); }
        }
      }
      st.msg = keys.length ? ('Oxirgi tekshiruv ' + hhmm(now()) + ' · ' + keys.length + ' ta sana') : 'Faol kuzatuv yo\'q';
    } finally {
      st.busy = false; st.lastTick = now();
      pushStatus();
      if (ui.open && ui.view === 'home') render();
    }
  }

  // Har bir yo'nalish+sana bo'yicha oxirgi tekshiruv natijasi: nechta poyezd, qaysi turda nechta bo'sh joy.
  function noteRoute(key, trains) {
    var free = {}, n = 0;
    trains.forEach(function (tr) {
      if ((tr.providerType || 'EXPRESS') !== 'EXPRESS') return;
      n++;
      (tr.cars || []).forEach(function (c) { var k = L.kindOf(c.type || '') || 'boshqa'; free[k] = (free[k] || 0) + (c.freeSeats || 0); });
    });
    st.routeInfo = st.routeInfo || {};
    st.routeInfo[key] = { t: now(), trains: n, free: free };
  }
  function routeText(w) {
    var info = st.routeInfo || {}, out = [];
    liveDates(w).forEach(function (d) {
      var r = info[w.dep.code + '|' + w.arv.code + '|' + d];
      if (!r) { out.push(dmy(d) + ': hali tekshirilmadi'); return; }
      var f = w.kinds.map(function (k) { return L.KIND_LABEL[k] + ' ' + (r.free[k] || 0); }).join(', ');
      out.push(dmy(d) + ' (' + hhmm(r.t) + '): ' + (r.trains ? r.trains + ' poyezd, bo\'sh: ' + f : 'poyezd yo\'q'));
    });
    return out;
  }

  async function followHeld(acc) {
    var held = watches.filter(function (w) { return w.status === 'held'; });
    for (var i = 0; i < held.length; i++) {
      var w = held[i], orders = w.orders || [], states = [];
      for (var j = 0; j < orders.length; j++) {
        var s = '';
        try { s = await lifecycle(orders[j].oid, acc); } catch (e) {}
        states.push(s);
      }
      if (states.length && states.every(function (s) { return s === 'COMPLETED'; }) && w.rest && w.rest.people.length) {
        var r = w.rest, done = (w.paidNotes || []).concat([w.note]);
        w.paidNotes = done;
        w.people = r.people; w.lowerFor = r.lowerFor; w.dates = [r.date]; w.train = r.train; w.preferCar = r.car;
        if (w.berth === 'mix') w.lowerCount = r.lowerCount;
        w.orders = []; w.rest = null;
        setStatus(w, 'active', 'To\'langan: ' + done.join('; ') + '. Qolgan ' + r.people.length + ' kishi uchun ' + (r.train ? 'shu poyezdga' : 'shu sanaga') + ' qidiryapman…');
        log(w.name + ': 1-qism to\'landi ✔, qolgan ' + r.people.length + ' kishi uchun darhol qidiryapman.', 'ok');
        alertUser('✔ To\'landi — davom etyapman', w.name + ': qolgan ' + r.people.length + ' kishi uchun ' + (r.train ? '№' + r.train + ' poyezdiga' : dmy(r.date) + ' sanasiga') + ' qidiryapman.', false);
        st.lastTick = 0; st.lastAt = {};   // keyingi tekshiruvni kutmaymiz
      }
      else if (states.length && states.every(function (s) { return s === 'COMPLETED'; })) {
        setStatus(w, 'done', 'To\'landi ✔' + ((w.paidNotes || []).length ? ' (hammasi)' : ''));
        log(w.name + ': to\'lov qilindi, bilet olindi.', 'ok');
        alertUser('Bilet olindi', w.name + ': to\'lov qabul qilindi.', false);
      } else if (states.some(function (s) { return s === 'CANCELLED' || s === 'FAILED'; }) ||
                 orders.every(function (o) { return o.until + 3 * 60 * 1000 < now(); }) && !states.some(function (s) { return s === 'COMPLETED'; })) {
        var early = states.some(function (s) { return s === 'CANCELLED' || s === 'FAILED'; }) && orders.some(function (o) { return o.until > now(); });
        var why = early ? 'Sayt bronni muddatidan oldin bekor qildi (' + states.join(',') + ')' : 'Bron muddati tugadi (to\'lanmadi)';
        log(w.name + ': ' + why + '.', 'err');
        if (early) alertUser('Bron bekor bo\'ldi', w.name + ': ' + why + '. Qayta qidiryapman.', false);
        w.orders = []; w.rest = null;
        if (w.autoResume) { setStatus(w, 'active', why + ', qayta qidiryapman'); log(w.name + ': qayta qidiruvga qaytdi.'); }
        else { setStatus(w, 'paused', 'Bron to\'lanmay qoldi'); log(w.name + ': bron to\'lanmay qoldi, kuzatuv to\'xtatildi.'); }
      }
    }
  }

  async function buildPeople(w, date, tr, ids) {
    var map = await friends(false), out = [], list = ids || w.people;
    for (var i = 0; i < list.length; i++) {
      var id = list[i], fr = map[id];
      if (!fr) { map = await friends(true); fr = map[id]; }
      if (!fr) { setStatus(w, 'paused', 'Yo\'lovchi topilmadi: ' + (friendNames[id] || id)); return null; }
      var extra = people[id] || {}, item = Object.assign({}, fr, { lower: (w.lowerFor || []).indexOf(id) >= 0, discount: null });
      if (extra.discount) {
        if (!/^\d{14}$/.test(extra.pinfl || '')) { setStatus(w, 'paused', (friendNames[id] || '') + ': chegirma uchun JSHSHIR (14 raqam) kiritilmagan'); return null; }
        // discountsAvailable faqat maslahat — ba'zan bo'sh yoki noto'g'ri keladi. Haqiqiy javobni privileged-users/check
        // beradi, shuning uchun har doim o'shani so'raymiz; ro'yxatda yo'qligini faqat xabar matni uchun ishlatamiz.
        var kinds = await discountsAvailable(date, w, tr);
        var notListed = !!(kinds && !kinds.some(function (k) { return k === extra.discount || k.indexOf(extra.discount + '_') === 0; }));
        var res = await checkDiscount(fr, extra, w, date, tr.brand || '');
        if (res.ok) item.discount = { type: extra.discount, pinfl: extra.pinfl, names: res.names };
        else if (!w.fullPriceOk) {
          if (notListed) {   // sayt bu poyezdda bu chegirmani umuman sotmaydi — boshqa poyezdni ko'ramiz
            var er = new Error('№' + tr.number + ' poyezdida "' + discName(extra.discount) + '" chegirmasi sotilmaydi');
            er.skip = true; throw er;
          }
          setStatus(w, 'paused', (friendNames[id] || '') + ': chegirma tasdiqlanmadi — ' + res.msg);
          alertUser('Chegirma tasdiqlanmadi', w.name + ': ' + (friendNames[id] || '') + ' — ' + res.msg + '. Kuzatuv to\'xtatildi.', false);
          return null;
        }
      }
      out.push(item);
    }
    var ages = out.map(function (p) { return L.ageOn(p.birthDay, date); });
    if (ages.length && ages.every(function (a) { return a != null && a < 16; })) {
      setStatus(w, 'paused', '16 yoshgacha bolalar kattalarsiz keta olmaydi'); return null;
    }
    return out;
  }

  // Hammaga joy bo'lmasa: ro'yxatdagi birinchi k kishi uchun (k = n-1 ... 1).
  function subWatch(w, k) {
    var ids = w.people.slice(0, k);
    return Object.assign({}, w, { people: ids, lowerFor: (w.lowerFor || []).filter(function (x) { return ids.indexOf(x) >= 0; }),
                                  berth: w.berth === 'mix' ? 'any' : w.berth });
  }
  async function tryDate(w, date, trains, acc) {
    var n = w.people.length;
    // Login YO'Q: band qila olmaymiz. Faqat bo'sh joy YANGIDAN paydo bo'lganda (0/kam -> yetarli) signal beramiz.
    // Doimo bo'sh turgan joy uchun yolg'on "bilet chiqdi" chalmaymiz. Shu uchun poyezdni 0 joyli paytida ham kuzatamiz.
    if (!acc) {
      var need0 = w.partialOk ? 1 : n;
      var cands = trains.filter(function (tr) { return L.trainOk(tr, w, 0); });   // n=0: bo'sh joy soniga qaramay, vaqt/raqam mos poyezdlar
      for (var a = 0; a < cands.length; a++) {
        if (w.status !== 'active' || !running) return;
        var trc = cands[a], k0 = w.id + '|' + date + '|' + trc.number, free0 = 0, kind0 = w.kinds[0];
        (trc.cars || []).forEach(function (c) {
          var kd = L.kindOf(c.type || '');
          if (kd && w.kinds.indexOf(kd) >= 0) { var fs = c.freeSeats || 0; if (fs > free0) { free0 = fs; kind0 = kd; } }
        });
        var prev0 = st.freeSeen[k0];
        st.freeSeen[k0] = free0;
        if (free0 >= need0 && prev0 != null && prev0 < need0 && !st.noDisc[k0]) {
          callUser(w, date, trc, { kind: kind0, car: '', free: free0 }, 0); return;
        }
      }
      return;
    }
    var list = trains.filter(function (tr) { return L.trainOk(tr, w, w.partialOk ? 1 : n); });
    var seatTrains = 0, blocked = 0;   // joy bor poyezdlar soni; chegirma yo'qligi uchun o'tkazib yuborilganlar
    for (var i = 0; i < list.length; i++) {
      if (w.status !== 'active' || !running) return;
      var tr = list[i], ndKey = w.id + '|' + date + '|' + tr.number;
      var map = await seatMap(date, w.dep.code, w.arv.code, tr.number);
      if (!map) continue;   // kirilgan, lekin xarita yo'q => bu poyezdda aniq mos joy ko'rinmadi
      var picks = L.choose(map, w), ids = w.people;
      if (!picks.length && w.partialOk && n > 1) {
        for (var kk = n - 1; kk >= 1 && !picks.length; kk--) { var sw = subWatch(w, kk); picks = L.choose(map, sw); if (picks.length) ids = sw.people; }
      }
      if (w.preferCar) picks.sort(function (a, b) { return (a.car === w.preferCar ? 0 : 1) - (b.car === w.preferCar ? 0 : 1); });
      if (!picks.length) continue;
      seatTrains++;
      if (st.noDisc[ndKey]) { blocked++; continue; }   // chegirma sotilmaydi — band qila olmaymiz, signal ham chalmaymiz
      var restIds = w.people.filter(function (x) { return ids.indexOf(x) < 0; });
      var ppl;
      try { ppl = await buildPeople(w, date, tr, ids); }
      catch (e) {
        if (!e.skip) throw e;
        st.noDisc[ndKey] = true; blocked++;   // shu poyezdda chegirma yo'qligini eslab qolamiz
        if (st['skip' + w.id + tr.number] !== date) { st['skip' + w.id + tr.number] = date; log(w.name + ': ' + e.message + '.', 'err'); }
        continue;
      }
      if (!ppl) return;
      log(w.name + ': ' + dmy(date) + ' №' + tr.number + ' da ' + (restIds.length ? ids.length + ' kishiga ' : '') + 'mos joy bor, band qilyapman…', 'hit');
      for (var k = 0; k < Math.min(3, picks.length); k++) {
        var r = await take(w, date, tr, picks[k], ppl, acc, restIds);
        if (r !== 'next') return;
      }
    }
    // Joy bor, lekin barcha poyezdlarda chegirma sotilmaydi va to'liq narx o'chiq: kuzatuvni to'xtatib, tushuntiramiz.
    if (seatTrains > 0 && blocked >= seatTrains && !w.fullPriceOk) {
      setStatus(w, 'paused', 'Bu yo\'nalish poyezdlarida chegirma sotilmaydi (' + dmy(date) + ')');
      alertUser('Chegirma bu poyezdlarda yo\'q', w.name + ': ' + dmy(date) + ' — bu yo\'nalishdagi poyezdlarda tanlangan chegirma sotilmaydi. To\'liq narxda olish uchun sozlamalarda "To\'liq narx"ni yoqing, yoki yo\'lovchidan chegirmani olib tashlang.', false);
    }
  }

  async function take(w, date, tr, pick, ppl, acc, extraRest) {
    var plan = L.planOrders(ppl, pick.seats);
    if (!plan) return 'next';
    var parts = plan.map(function (pl) { return { people: pl.people, pick: Object.assign({}, pick, { seats: pl.seats }) }; });
    var made = [];
    for (var i = 0; i < parts.length; i++) {
      var body = L.reserveBody({ train: tr, pick: parts[i].pick, people: parts[i].people, date: date,
                                 dep: w.dep, arv: w.arv, customer: customer(acc) });
      var res = await reserve(body);
      if (res.oid) { made.push({ oid: res.oid, seats: parts[i].pick.seats, car: pick.car }); continue; }
      if (made.length) {
        // Birinchi qism(lar) band bo'ldi, keyingisi bo'lmadi (masalan: sayt bir akkauntda bitta to'lanmagan bronga
        // ruxsat beradi). Band bo'lganini saqlaymiz; qolganlar shu poyezdga to'lovdan keyin band qilinadi.
        var restPeople = [];
        for (var q = i; q < parts.length; q++) parts[q].people.forEach(function (pp) { restPeople.push(pp); });
        var usedLow = 0; made.forEach(function (m) { m.seats.forEach(function (x) { if (x % 2) usedLow++; }); });
        w.rest = { people: restPeople.map(function (pp) { return pp.id || pp.friendId; }),
                   lowerFor: restPeople.filter(function (pp) { return pp.lower; }).map(function (pp) { return pp.id || pp.friendId; }),
                   lowerCount: Math.max(0, Math.min(restPeople.length, (+w.lowerCount || 0) - usedLow)),
                   date: date, train: tr.number, car: pick.car, why: String(res.refused || res.unknown || '').slice(0, 120) };
        log(w.name + ': ' + made.length + '-qism band qilindi, qolgan ' + restPeople.length + ' kishi to\'lovdan keyin (' + (res.refused || res.unknown) + ')', 'hit');
        break;
      }
      if (res.unknown) {
        setStatus(w, 'paused', 'Natija noma\'lum (' + res.unknown + '). Saytdagi buyurtmalarni tekshiring.');
        alertUser('Tekshirib ko\'ring', w.name + ': band qilish natijasi noma\'lum. Saytdagi "Buyurtmalarim"ni oching.', true);
        return 'stop';
      }
      var low = String(res.refused).toLowerCase();
      log(w.name + ': rad etildi (' + res.code + '): ' + res.refused, 'err');
      if (res.code === 403 || res.code === 429) return 'stop';
      if (res.code === 409 && low.indexOf('faol') >= 0) {
        setStatus(w, 'paused', 'Akkauntda to\'lanmagan bron bor: avval uni to\'lang yoki bekor qiling');
        alertUser('Kuzatuv to\'xtadi', w.name + ': akkauntda to\'lanmagan bron bor. Uni to\'lang yoki bekor qiling, keyin kuzatuvni davom ettiring.', true);
        return 'stop';
      }
      if (res.code === 409 && low.indexOf('lovchi') >= 0) {
        setStatus(w, 'paused', 'Yo\'lovchida to\'lanmagan buyurtma bor: ' + res.refused);
        alertUser('Kuzatuv to\'xtadi', w.name + ': yo\'lovchida to\'lanmagan buyurtma bor.', true);
        return 'stop';
      }
      return 'next';
    }
    if (!made.length) return 'next';
    // Sayt reserve'ga 200 qaytarsa ham, ba'zan bron chindan ushlanmaydi (saytda ko'rinmaydi). Shuni tekshiramiz:
    // get-snapshot bilan holatni so'raymiz, Jurnalga yozamiz, va AGAR aniq bekor/xato bo'lsa — "band qilindi" demaymiz.
    var snapStates = [];
    for (var v = 0; v < made.length; v++) {
      var sState = '';
      try { sState = await lifecycle(made[v].oid, acc); } catch (e) {}
      snapStates.push(sState || '—');
    }
    log(w.name + ': reserve OK — buyurtma ' + made.map(function (m) { return m.oid; }).join(',') + ' | saytdagi holat: ' + snapStates.join(','), 'hit');
    if (snapStates.length && snapStates.every(function (s) { return s === 'CANCELLED' || s === 'FAILED'; })) {
      w.rest = null;
      log(w.name + ': sayt bronni darhol bekor qildi (' + snapStates.join(',') + '). "Band qilindi" demayman, qayta qidiryapman.', 'err');
      return 'next';
    }
    if (extraRest && extraRest.length) {
      // Qisman band qilindi: qolganlar shu sanaga (xohishga ko'ra shu poyezdga) to'lovdan keyin.
      var usedLow2 = 0; made.forEach(function (m) { m.seats.forEach(function (x) { if (x % 2) usedLow2++; }); });
      var prev = (w.rest && w.rest.people) || [];
      var allRest = prev.concat(extraRest.filter(function (x) { return prev.indexOf(x) < 0; }));
      w.rest = { people: allRest, lowerFor: (w.lowerFor || []).filter(function (x) { return allRest.indexOf(x) >= 0; }),
                 lowerCount: Math.max(0, Math.min(allRest.length, (+w.lowerCount || 0) - usedLow2)),
                 date: date, train: w.restSameTrain === false ? '' : tr.number, car: pick.car, why: 'joy yetmadi' };
    }
    var until = now() + 12 * 60 * 1000;
    w.orders = made.map(function (m) { return { oid: m.oid, car: m.car, seats: m.seats, date: date, train: tr.number, until: until }; });
    var seatsTxt = made.map(function (m) { return m.seats.join(','); }).join(' + ');
    var label = L.KIND_LABEL[pick.kind] + ', ' + L.berthLabel(pick.seats, pick.total, pick.kind);
    setStatus(w, 'held', dmy(date) + ' №' + tr.number + ', ' + pick.car + '-vagon, joy ' + seatsTxt + ' (' + label + ')');
    st.autoLink = st.autoLink || {}; st.autoLink[w.id] = 0;   // yangi bronda avto-havola uchun hisobni tiklash
    var text = w.name + ': ' + w.note + '. ' + hhmm(until) + ' gacha to\'lang! To\'lov havolasi bir necha soniyada keladi.' +
      (w.rest ? '\nQolgan ' + w.rest.people.length + ' kishi: to\'lov o\'tishi bilan ' + (w.rest.train ? 'o\'sha poyezdga' : 'o\'sha sanaga') + ' qidirishda davom etaman.' : '') +
      '\nBuyurtmalarim: https://eticket.uzrailpass.uz/uz/cabinet/orders';
    log('BAND QILINDI. ' + text, 'ok');
    alertUser('🎉 Bilet band qilindi!', text, true);
    if (ui.open) render(); else openPanel('home');
    makeLinks(w, acc).catch(function () {});
    return 'held';
  }

  /* ---- Bilet bor, lekin saytga kirilmagan: foydalanuvchini chaqirish va kirishi bilan band qilish ---- */
  var TAB = uid();
  function leader() {
    var l = load(K.leader, null), vis = D.visibilityState === 'visible';
    // Ko'rinib turgan varaq har doim boshqaradi (fondagi varaqni brauzer uxlatadi).
    if (vis || !l || l.id === TAB || now() - l.t > 15000) { if (!l || l.id !== TAB || now() - l.t > 2000) save(K.leader, { id: TAB, t: now(), vis: vis }); return true; }
    return !!(l && !l.vis && now() - l.t > 15000);
  }
  setInterval(function () { var l = load(K.leader, null); if (l && l.id === TAB) save(K.leader, { id: TAB, t: now(), vis: D.visibilityState === 'visible' }); }, 5000);
  function pendingNow() {
    var p = load(K.pending, null);
    if (!p) return null;
    var w = find(p.wid);
    if (!w || w.status !== 'active' || now() - p.seen > 4 * 60 * 1000 || now() - p.at > 25 * 60 * 1000) {
      save(K.pending, null);
      try { A.stopAlarm(); } catch (e) {}
      if (w && w.status === 'active') log(w.name + ': joy endi ko\'rinmayapti, kuzatuv davom etyapti.');
      return null;
    }
    return p;
  }
  function callUser(w, date, tr, pick, only) {
    var label = dmy(date) + ' №' + tr.number + ', ' + L.KIND_LABEL[pick.kind] + (pick.car ? ' ' + pick.car + '-vagon' : ' (' + pick.free + ' ta bo\'sh joy)') + (only ? ' (' + only + ' kishiga)' : '');
    var p = load(K.pending, null);
    if (p && p.wid === w.id && p.date === date && now() - p.at < 25 * 60 * 1000) {
      p.seen = now(); p.label = label; save(K.pending, p); paintBanner(); return;
    }
    p = { wid: w.id, date: date, label: label, name: w.name, at: now(), seen: now(), rang: now(), ack: false };
    save(K.pending, p);
    log('🚨 BILET BOR: ' + w.name + ', ' + label + '. Saytga kiring: kirishingiz bilan darhol band qilaman.', 'hit');
    alertUser('🚨 BILET BOR! Tez kiring', w.name + ': ' + label +
      '.\nKIRISH tugmasini bosing, kirishingiz bilan o\'zi band qiladi.\nhttps://eticket.uzrailpass.uz/uz/auth/login', true);
    paintBanner();
  }
  async function bookNow(p, w, acc) {
    var lk = load(K.lock, null);
    if (lk && lk.id !== TAB && now() - lk.t < 60000) return;
    save(K.lock, { id: TAB, t: now() });
    st.booking = true; st.fast = true; st.lastBook = now();
    log('Kirildi! ' + w.name + ': darhol band qilyapman…', 'hit');
    try {
      var trains = await trainsList(p.date, w.dep.code, w.arv.code);
      await tryDate(w, p.date, trains, acc);
      if (w.status === 'held') save(K.pending, null);
      else if (w.status === 'active') log('Hozircha band qilinmadi (joy olib ketilgan bo\'lishi mumkin). Qidirishda davom etyapman.', 'err');
      else save(K.pending, null);
    } catch (e) { log('Band qilishda xato: ' + e.message, 'err'); }
    finally { st.booking = false; st.fast = false; save(K.lock, null); paintBanner(); if (ui.open) render(); }
  }
  async function hotCheck(p, w) {
    st.busy = true; st.busyAt = now();
    try { var trains = await trainsList(p.date, w.dep.code, w.arv.code); await tryDate(w, p.date, trains, null); }
    catch (e) {} finally { st.busy = false; }
  }
  setInterval(function () {
    var p = pendingNow();
    if (!p) { paintBanner(); return; }
    var w = find(p.wid), acc = account();
    if (acc) {
      if (!st.booking && !st.busy && now() - (st.lastBook || 0) > 15000) bookNow(p, w, acc);
    } else {
      if (!p.ack && now() - p.rang > 60000) {             // turmaguningizcha har daqiqada qaytariladi
        p.rang = now(); save(K.pending, p);
        try { A.notify('🚨 BILET BOR!', p.name + ': ' + p.label + '. Saytga kiring!', true); } catch (e) {}
      }
      // Siz kirguningizcha joy hali bormi: har 20 soniyada shu sanani qayta ko'ramiz.
      if (!st.busy && running && leader() && now() - (st.hotAt || 0) > 20000 && st.blockedUntil < now()) { st.hotAt = now(); hotCheck(p, w); }
    }
    paintBanner();
  }, 1000);

  function paintBanner() {
    if (!ui.root) return;
    var b = ui.root.getElementById('ban'); if (!b) return;
    var p = load(K.pending, null), acc = account();
    if (!p) { b.style.display = 'none'; b.innerHTML = ''; return; }
    var onLogin = /\/auth\/login/.test(W.location.pathname);
    var html;
    if (acc || st.booking) html = '<b>✅ Kirildi — band qilinyapti…</b><div>' + esc(p.label) + '</div>';
    else if (onLogin) html = '<b>🚨 BILET BOR: ' + esc(p.label) + '</b><div>Raqam va parolni kiriting va <b>KIRISH</b>ni bosing. Kirishingiz bilan o\'zi band qilaman.</div>' +
      '<button data-a="silence2">🔕 Ovozni o\'chirish</button>';
    else html = '<b>🚨 BILET BOR: ' + esc(p.name) + '</b><div>' + esc(p.label) + '</div>' +
      '<button class="go" data-a="gologin">KIRISH</button><button data-a="silence2">🔕</button>';
    if (b.innerHTML !== html) b.innerHTML = html;
    b.style.display = 'block';
  }

  var timer = null;
  function normalEvery() { return Math.max(30, Math.min(600, +cfg.interval || 60)) * 1000; }
  function todayEvery() { return Math.max(20, Math.min(normalEvery() / 1000, +cfg.todayInterval || 20)) * 1000; }
  function schedule() {
    clearTimeout(timer);
    var t0 = todayIso();
    var hasToday = activeWatches().some(function (w) { return (w.dates || []).indexOf(t0) >= 0; });
    var every = hasToday ? todayEvery() : normalEvery();
    var wait = Math.max(1000, (st.lastTick + every) - now());
    st.nextAt = now() + wait;
    timer = setTimeout(function () { tick().catch(function (e) { log('Xato: ' + e.message, 'err'); }).then(schedule); }, wait);
  }
  function setRunning(on) {
    running = !!on; save(K.run, running);
    if (running) { st.lastTick = 0; log('Kuzatuv yoqildi.', 'ok'); schedule(); }
    else { clearTimeout(timer); log('Kuzatuv to\'xtatildi.'); }
    pushStatus(); render();
  }
  function pushStatus() {
    var act = activeWatches().length, held = watches.filter(function (w) { return w.status === 'held'; }).length;
    var on = running && (act + held) > 0;
    try { A.watching(on, held ? ('✅ ' + held + ' ta bron to\'lovni kutyapti') : (act + ' ta kuzatuv · ' + (st.msg || 'ishlayapti'))); } catch (e) {}
    try { A.keepScreenOn(on && !!cfg.screenOn); } catch (e) {}
    paintFab();
  }

  /* ===================== 5. Kabinet (interfeys) ===================== */
  var ui = { open: false, view: 'home', edit: null, host: null, root: null, stationHits: [], stationFor: '' };

  var CSS = '' +
    ':host{all:initial}*{box-sizing:border-box;font-family:system-ui,-apple-system,Roboto,sans-serif}' +
    '.fab{position:fixed;left:6px;top:42%;width:44px;height:44px;border-radius:22px;border:0;color:#fff;font-size:20px;opacity:.92;' +
    'box-shadow:0 4px 14px rgba(0,0,0,.35);z-index:2147483647;display:flex;align-items:center;justify-content:center}' +
    '.fab.on{background:#0b6e4f}.fab.off{background:#6b7280}.fab.alert{background:#d9480f;animation:p 1s infinite}' +
    '@keyframes p{50%{transform:scale(1.12)}}' +
    '.pan{position:fixed;inset:0;background:#f4f6f5;z-index:2147483646;overflow:auto;color:#14211c;font-size:15px;padding-bottom:90px}' +
    '.top{position:sticky;top:0;background:#0b6e4f;color:#fff;padding:12px 14px;display:flex;align-items:center;gap:10px;z-index:2}' +
    '.top b{font-size:18px;flex:1}.top button{background:rgba(255,255,255,.18);color:#fff;border:0;border-radius:8px;padding:7px 11px;font-size:14px}' +
    '.wrap{padding:12px}.card{background:#fff;border-radius:12px;padding:12px;margin-bottom:10px;box-shadow:0 1px 3px rgba(0,0,0,.08)}' +
    '.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.sp{flex:1}' +
    'h3{margin:4px 0 8px;font-size:15px;color:#0b6e4f}.mut{color:#6b7280;font-size:13px}' +
    '.btn{border:0;border-radius:9px;padding:10px 14px;font-size:15px;background:#e7eeeb;color:#14211c}' +
    '.btn.p{background:#0b6e4f;color:#fff}.btn.r{background:#fde8e8;color:#b42318}.btn.w{width:100%;margin-top:6px}' +
    '.btn.big{padding:14px;font-size:17px;font-weight:600}' +
    'label.ck{display:flex;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid #eef1f0}' +
    'input,select{font-size:15px;padding:9px;border:1px solid #cfd8d4;border-radius:8px;background:#fff;color:#14211c;max-width:100%}' +
    'input[type=checkbox],input[type=radio]{width:20px;height:20px}' +
    '.chip{display:inline-flex;align-items:center;gap:6px;background:#e3f2ec;color:#0b6e4f;border-radius:16px;padding:5px 10px;margin:3px 4px 3px 0;font-size:14px}' +
    '.chip button{border:0;background:none;color:#b42318;font-size:16px;padding:0}' +
    '.st{display:inline-block;border-radius:6px;padding:2px 7px;font-size:12px;font-weight:600}' +
    '.st.active{background:#e3f2ec;color:#0b6e4f}.st.paused{background:#eceff1;color:#555}.st.held{background:#fff3bf;color:#8a5a00}.st.done{background:#d3f9d8;color:#2b8a3e}' +
    '.held{background:#fff3bf;border:2px solid #f59f00}.alert{background:#fff4e6;border-left:4px solid #d9480f}' +
    '.log div{font-size:12px;padding:4px 0;border-bottom:1px solid #eef1f0;font-family:monospace}.log .err{color:#b42318}.log .ok{color:#2b8a3e}.log .hit{color:#8a5a00}' +
    '.grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px}.hint{font-size:12px;color:#6b7280;margin-top:4px}' +
    '.ban{position:fixed;left:8px;right:8px;top:8px;z-index:2147483647;background:#c92a2a;color:#fff;border-radius:12px;padding:12px 14px;' +
    'font-size:15px;box-shadow:0 6px 20px rgba(0,0,0,.4)}.ban b{font-size:17px;display:block;margin-bottom:4px}' +
    '.ban button{margin-top:8px;margin-right:8px;border:0;border-radius:9px;padding:12px 16px;font-size:16px;background:rgba(255,255,255,.2);color:#fff}' +
    '.ban button.go{background:#fff;color:#c92a2a;font-weight:700;font-size:20px;padding:14px 30px}';

  function attach() {
    if (ui.host && D.documentElement.contains(ui.host)) return;
    ui.host = D.createElement('div');
    ui.host.id = 'uzbron-host';
    D.documentElement.appendChild(ui.host);
    ui.root = ui.host.attachShadow({ mode: 'open' });
    ui.root.innerHTML = '<style>' + CSS + '</style><div id="pan"></div><div id="ban" class="ban" style="display:none"></div><button class="fab off" id="fab">🚆</button>';
    ui.root.getElementById('fab').onclick = function () { ui.open ? closePanel() : openPanel('home'); };
    ui.root.addEventListener('click', onClick);
    ui.root.addEventListener('change', onChange);
    ui.root.addEventListener('input', onInput);
    paintFab();
    if (ui.open) render();
  }

  function paintFab() {
    if (!ui.root) return;
    var f = ui.root.getElementById('fab'); if (!f) return;
    var held = watches.some(function (w) { return w.status === 'held'; });
    f.className = 'fab ' + (held || st.authLost ? 'alert' : running ? 'on' : 'off');
    f.textContent = ui.open ? '✕' : '🚆';
  }

  function openPanel(view) { ui.open = true; ui.view = view || 'home'; render(); }
  function closePanel() { ui.open = false; var p = ui.root.getElementById('pan'); p.innerHTML = ''; p.className = ''; paintFab(); }
  W.__uzbBack = function () {
    if (!ui.open) return false;
    if (ui.view !== 'home') { openPanel('home'); return true; }
    closePanel(); return true;
  };

  function render() {
    if (!ui.root || !ui.open) return;
    var p = ui.root.getElementById('pan');
    p.className = 'pan';
    var v = ui.view, body = v === 'edit' ? vEdit() : v === 'people' ? vPeople() : v === 'settings' ? vSettings() : v === 'log' ? vLog() : vHome();
    var title = { home: 'UzBron', edit: ui.edit && ui.edit.id && find(ui.edit.id) ? 'Kuzatuvni o\'zgartirish' : 'Yangi kuzatuv',
                  people: 'Yo\'lovchilar', settings: 'Sozlamalar', log: 'Jurnal' }[v];
    p.innerHTML = '<div class="top">' + (v !== 'home' ? '<button data-a="home">←</button>' : '') +
      '<b>' + esc(title) + '</b><button data-a="site">Sayt</button></div><div class="wrap">' + body + '</div>';
    paintFab();
  }

  function find(id) { for (var i = 0; i < watches.length; i++) if (watches[i].id === id) return watches[i]; return null; }
  function namesOf(w) { return (w.people || []).map(function (id) { return friendNames[id] || '?'; }).join(', '); }

  /* Bron kartasidagi to'lov qismi: havola o'zi yasaladi (3 martagacha avto-urinish), tayyor bo'lsa
     "💳 Hamkorbank orqali to'lash" tugmasi chiqadi — foydalanuvchi Sozlamalarga kirmaydi. */
  function heldPaySection(w) {
    var orders = w.orders || [];
    var h = orders.filter(function (o) { return o.payUrl; }).map(function (o, i) {
      return '<a class="btn p w big" data-a="paylink" style="display:block;text-align:center;text-decoration:none" href="' + esc(o.payUrl) + '" target="_blank" rel="noopener">💳 Hamkorbank orqali to\'lash' + ((orders.length > 1) ? ' (' + (i + 1) + ')' : '') + '</a>';
    }).join('');
    var need = orders.some(function (o) { return !o.payUrl; });
    if (need) {
      if (!account()) {
        h += '<button class="btn p w" data-a="login">Qayta kirib havola yarating</button>';
      } else if (linkBusy[w.id]) {
        h += '<div class="btn w" style="text-align:center">⏳ Hamkorbank havolasi tayyorlanyapti…</div>';
      } else {
        st.autoLink = st.autoLink || {};
        var tries = st.autoLink[w.id] || 0;
        if (tries < 3) {                                   // kartaning o'zida avtomatik yasashga 3 marta urinadi
          st.autoLink[w.id] = tries + 1;
          setTimeout(function () {
            var ac = account();
            if (ac && !linkBusy[w.id] && (w.orders || []).some(function (o) { return !o.payUrl; })) makeLinks(w, ac);
          }, 50);
          h += '<div class="btn w" style="text-align:center">⏳ Hamkorbank havolasi tayyorlanyapti…</div>';
        } else {
          h += '<button class="btn p w" data-a="mklink" data-id="' + w.id + '">🔗 Qayta urinish — Hamkorbank havolasi</button>';
        }
      }
    }
    h += '<button class="btn w" data-a="pay">Buyurtmalarim (saytda to\'lash)</button><button class="btn w" data-a="silence">🔕 Ovozni o\'chirish</button>';
    return h;
  }

  function vHome() {
    var acc = account(), h = '';
    if (!acc) h += '<div class="card"><b>Saytga kirilmagan</b><div class="mut">Kuzatuv kirishsiz ham ishlaydi. Bilet chiqsa, signal chalinadi va "KIRISH" tugmasi chiqadi: ' +
      'kirasiz, dastur o\'sha zahoti band qiladi. Kirib qo\'ysangiz (sessiya ~1 soat), sizni kutmay o\'zi band qiladi.</div>' +
      '<button class="btn w" data-a="login">Hozir kirib qo\'yish</button></div>';
    else {
      var soon = acc.exp && acc.exp * 1000 - now() < 15 * 60 * 1000;
      h += '<div class="card' + (soon ? ' alert' : '') + '"><div class="row"><div class="sp">Akkaunt: +' + esc(acc.phone) +
        (acc.exp ? '<div class="mut">Sayt sessiyasi ' + hhmm(acc.exp * 1000) + ' gacha</div>' : '') + '</div>' +
        (soon ? '<button class="btn p" data-a="login">Qayta kirish</button>' : '') + '</div></div>';
    }
    watches.filter(function (w) { return w.status === 'held'; }).forEach(function (w) {
      var until = Math.max.apply(null, (w.orders || []).map(function (o) { return o.until; }).concat([0]));
      h += '<div class="card held"><b>✅ Band qilindi: ' + esc(w.name) + '</b><div>' + esc(w.note) + '</div>' +
        '<div class="mut">Yo\'lovchilar: ' + esc(namesOf(w)) + '</div><div style="margin:6px 0"><b>' + hhmm(until) + ' gacha to\'lang!</b></div>' +
        heldPaySection(w) + '</div>';
    });
    h += '<div class="card"><div class="row"><div class="sp"><b>' + (running ? '🟢 Kuzatuv yoqilgan' : '⚪ Kuzatuv o\'chirilgan') + '</b>' +
      '<div class="mut">' + esc(st.blockedUntil > now() ? ('Sayt cheklovi: ' + hhmm(st.blockedUntil) + ' gacha kutyapman') : (st.msg || (running ? 'Birinchi tekshiruv tez orada' : ''))) + '</div></div>' +
      '<button class="btn ' + (running ? 'r' : 'p') + '" data-a="toggle">' + (running ? 'To\'xtatish' : 'Yoqish') + '</button></div></div>';
    if (!watches.length) {
      var s1 = !!acc || Object.keys(friendNames).length > 0, s2 = Object.keys(friendNames).length > 0, s3 = !!load('uzb_sound_ok_v1', false);
      var step = function (ok, num, title, text, btn) {
        return '<div class="row" style="padding:8px 0;border-bottom:1px solid #eef1f0"><span style="font-size:20px">' + (ok ? '✅' : num) + '</span>' +
          '<div class="sp"><b>' + title + '</b><div class="mut">' + text + '</div></div>' + (ok ? '' : btn) + '</div>';
      };
      h += '<div class="card"><h3>Boshlash — 3 qadam</h3>' +
        step(s1 && s2, '1️⃣', 'Saytga kiring', 'Yo\'lovchilaringiz ro\'yxati shundan olinadi (bir marta kifoya).', '<button class="btn p" data-a="login">Kirish</button>') +
        step(s3, '2️⃣', 'Ovozni sinang', 'Bilet chiqqanda shunday signal chaladi.', '<button class="btn p" data-a="testalarm">Sinash</button>') +
        step(false, '3️⃣', 'Kuzatuv qo\'shing', 'Yo\'nalish, sana va yo\'lovchilarni tanlaysiz — tamom.', '') +
        '</div>';
    }
    h += '<button class="btn p w big" data-a="new">＋ Yangi kuzatuv</button><div style="height:10px"></div>';
    watches.slice().reverse().forEach(function (w) {
      var stLabel = { active: 'qidirilmoqda', paused: 'to\'xtatilgan', held: 'band, to\'lov kutilmoqda', done: 'olindi' }[w.status] || w.status;
      h += '<div class="card"><div class="row"><b class="sp">' + esc(w.name) + '</b><span class="st ' + esc(w.status) + '">' + esc(stLabel) + '</span></div>' +
        '<div>' + esc(w.dep.name) + ' → ' + esc(w.arv.name) + '</div>' +
        '<div class="mut">Sanalar: ' + esc((w.dates || []).map(dmy).join(', ')) + '</div>' +
        '<div class="mut">Yo\'lovchilar: ' + esc(namesOf(w)) + '</div>' +
        '<div class="mut">' + esc(w.kinds.map(function (k) { return L.KIND_LABEL[k]; }).join('/') + ' · ' +
          ({ any: 'istalgan o\'rin', lower: 'faqat pastki', upper: 'faqat yuqori', mix: (+w.lowerCount || 0) + ' pastki + ' + Math.max(0, w.people.length - (+w.lowerCount || 0)) + ' yuqori' }[w.berth]) + (w.together ? ' · yonma-yon' : '') +
          (w.together && w.nearOk ? ' (bo\'lmasa yaqinrog\'i)' : '') + (w.partialOk ? ' · bo\'lib olsa ham bo\'ladi' : '') + (w.bokovoy ? ' · bokovoy ham' : '') + (w.train ? ' · №' + w.train : '') + (w.timeFrom || w.timeTo ? ' · ' + (w.timeFrom || '00:00') + '–' + (w.timeTo || '23:59') : '')) + '</div>' +
        (w.note && w.status !== 'held' ? '<div class="mut" style="color:#8a5a00">' + esc(w.note) + '</div>' : '') +
        (w.status === 'active' ? '<div class="mut" style="margin-top:4px">🔎 ' + routeText(w).map(esc).join('<br>🔎 ') + '</div>' : '') +
        '<div class="row" style="margin-top:8px">' +
        (w.status === 'active' ? '<button class="btn" data-a="pause" data-id="' + w.id + '">⏸ To\'xtatish</button>' :
         w.status !== 'held' ? '<button class="btn p" data-a="resume" data-id="' + w.id + '">▶ Davom</button>' : '') +
        '<button class="btn" data-a="edit" data-id="' + w.id + '">✎</button>' +
        '<button class="btn r" data-a="del" data-id="' + w.id + '">🗑</button></div></div>';
    });
    h += '<div class="grid2"><button class="btn" data-a="people">👥 Yo\'lovchilar</button><button class="btn" data-a="settings">⚙ Sozlamalar</button></div>' +
      '<button class="btn w" data-a="log">📜 Jurnal</button>';
    return h;
  }

  function stationSelect(which, cur) {
    var opts = STATIONS.map(function (s) { return '<option value="' + s[0] + '"' + (cur && cur.code === s[0] ? ' selected' : '') + '>' + esc(s[1]) + '</option>'; });
    var known = STATIONS.some(function (s) { return cur && s[0] === cur.code; });
    if (cur && !known) opts.unshift('<option value="' + esc(cur.code) + '" selected>' + esc(cur.name) + '</option>');
    var hits = ui.stationFor === which ? ui.stationHits : [];
    return '<select data-f="' + which + '">' + opts.join('') + '</select>' +
      '<input data-s="' + which + '" placeholder="Boshqa stansiya qidirish" style="margin-top:6px;width:100%">' +
      (hits.length ? '<div>' + hits.map(function (s) { return '<span class="chip" data-a="pickst" data-w="' + which + '" data-code="' + esc(s.code) + '" data-name="' + esc(s.name) + '">' + esc(s.name) + '</span>'; }).join('') + '</div>' : '');
  }

  function vEdit() {
    if (!ui.edit) { ui.view = 'home'; return vHome(); }
    var w = ui.edit, fl = friendsCache.map, h = '';
    h += '<div class="card"><h3>Nom</h3><input data-e="name" value="' + esc(w.name) + '" style="width:100%" placeholder="Masalan: Singlim Nukusga"></div>';
    h += '<div class="card"><h3>Yo\'nalish</h3><div class="mut">Qayerdan</div>' + stationSelect('dep', w.dep) +
      '<div style="text-align:center;margin:6px 0"><button class="btn" data-a="swap">⇅ Almashtirish</button></div><div class="mut">Qayerga</div>' + stationSelect('arv', w.arv) + '</div>';
    h += '<div class="card"><h3>Ketish sanalari</h3><div class="row"><input type="date" data-e="newdate" min="' + todayIso() + '"><button class="btn p" data-a="adddate">Qo\'shish</button></div><div style="margin-top:6px">' +
      (w.dates.length ? w.dates.slice().sort().map(function (d) { return '<span class="chip">' + esc(dmy(d)) + '<button data-a="rmdate" data-d="' + d + '">×</button></span>'; }).join('') : '<span class="mut">Kamida bitta sana qo\'shing</span>') +
      '</div><div class="hint">Bir nechta sana qo\'shsangiz, birinchi mos kelgan kunga band qiladi.</div></div>';
    h += '<div class="card"><h3>Yo\'lovchilar</h3>';
    if (!account()) h += '<div class="mut">Yo\'lovchilar ro\'yxati uchun avval saytga kiring.</div>';
    else if (!fl) h += '<div class="mut">Yuklanmoqda…</div>';
    else {
      var ids = Object.keys(fl);
      if (!ids.length) h += '<div class="mut">Akkauntingizda saqlangan yo\'lovchi yo\'q. Saytdagi kabinetda "Yo\'lovchilar" bo\'limida qo\'shing.</div>';
      ids.forEach(function (id) {
        var on = w.people.indexOf(id) >= 0, low = (w.lowerFor || []).indexOf(id) >= 0, ex = people[id] || {};
        h += '<label class="ck"><input type="checkbox" data-p="' + esc(id) + '"' + (on ? ' checked' : '') + '><span class="sp">' + esc(friendNames[id]) +
          (ex.discount ? ' <span class="mut">(' + esc(discName(ex.discount)) + ')</span>' : '') + '</span>' +
          (on ? '<span class="mut">pastki</span><input type="checkbox" data-low="' + esc(id) + '"' + (low ? ' checked' : '') + '>' : '') + '</label>';
      });
      h += '<div class="hint">"pastki" belgisi: shu odamga albatta pastki o\'rin. Chegirmani "Yo\'lovchilar" bo\'limida sozlaysiz.</div>' +
        '<button class="btn w" data-a="reloadfr">↻ Ro\'yxatni yangilash</button>';
    }
    h += '</div>';
    h += '<div class="card"><h3>Vagon turi</h3>' +
      ['plaskart', 'kupe'].map(function (k) { return '<label class="ck"><input type="checkbox" data-k="' + k + '"' + (w.kinds.indexOf(k) >= 0 ? ' checked' : '') + '>' + L.KIND_LABEL[k] + '</label>'; }).join('') +
      '<div class="hint">Ikkalasini belgilasangiz, qaysi biri chiqsa o\'shani oladi.</div>' +
      '<h3 style="margin-top:12px">O\'rin</h3>' +
      [['any', 'Istalgan (avval pastki)'], ['lower', 'Faqat pastki'], ['upper', 'Faqat yuqori'], ['mix', 'Aralash: belgilangan sonda pastki, qolgani yuqori']].map(function (b) {
        return '<label class="ck"><input type="radio" name="berth" data-b="' + b[0] + '"' + (w.berth === b[0] ? ' checked' : '') + '>' + b[1] + '</label>'; }).join('') +
      (w.berth === 'mix' ? '<div class="row" style="margin:6px 0"><span class="sp">Nechtasi pastki?</span><select data-e="lowerCount">' +
        [0, 1, 2, 3, 4].filter(function (k) { return k <= Math.max(1, w.people.length); }).map(function (k) {
          return '<option value="' + k + '"' + ((+w.lowerCount || 0) === k ? ' selected' : '') + '>' + k + ' ta pastki, ' + Math.max(0, w.people.length - k) + ' ta yuqori</option>'; }).join('') +
        '</select></div><div class="hint">Masalan 4 kishi: 2 pastki + 2 yuqori — bitta kupe yoki plaskart bo\'limiga to\'g\'ri keladi. Kim pastkiga tushishini ism yonidagi "pastki" belgisi bilan tanlaysiz.</div>' : '') +
      '<label class="ck"><input type="checkbox" data-e="together"' + (w.together ? ' checked' : '') + '>Hammasi yonma-yon (bitta kupe/bo\'lim)</label></div>' +
      '<button class="btn w" data-a="adv" style="margin-bottom:10px">' + (ui.adv ? '▲ Qo\'shimcha sozlamalarni yopish' : '▼ Qo\'shimcha sozlamalar (shart emas)') + '</button>';
    if (!ui.adv) { h += '<button class="btn p w big" data-a="savew">💾 Saqlash va qidirishni boshlash</button>'; return h; }
    h += '<div class="card"><h3>Joy topilmasa</h3>' +
      '<label class="ck"><input type="checkbox" data-e="nearOk"' + (w.nearOk ? ' checked' : '') + '>Bitta bo\'lim topilmasa, shu vagondagi eng yaqin joylarni olaver</label>' +
      '<label class="ck"><input type="checkbox" data-e="partialOk"' + (w.partialOk ? ' checked' : '') + '>Hammaga joy bo\'lmasa, borini olaver (masalan 1-2 kishiga), qolganlarga qidirishda davom et</label>' +
      (w.partialOk ? '<label class="ck" style="padding-left:28px"><input type="checkbox" data-e="restSameTrain"' + (w.restSameTrain !== false ? ' checked' : '') + '>Qolganlarini faqat o\'sha poyezdga</label>' +
        '<div class="hint">Birinchi navbatda ro\'yxatdagi tartib bo\'yicha: avval belgilagan odamingiz. Qolganlari birinchi bron to\'langach band qilinadi (bir akkauntda bitta to\'lanmagan bron).</div>' : '') +
      '<label class="ck"><input type="checkbox" data-e="bokovoy"' + (w.bokovoy ? ' checked' : '') + '>Asosiy joy bo\'lmasa, bokovoy ham bo\'ladi</label></div>';
    h += '<div class="card"><h3>Qo\'shimcha filtrlar</h3><div class="mut">Poyezd raqami (bo\'sh = istalgan)</div><input data-e="train" value="' + esc(w.train) + '" placeholder="masalan 054" style="width:100%">' +
      '<div class="grid2" style="margin-top:8px"><div><div class="mut">Jo\'nash, dan</div><input type="time" data-e="timeFrom" value="' + esc(w.timeFrom) + '"></div>' +
      '<div><div class="mut">gacha</div><input type="time" data-e="timeTo" value="' + esc(w.timeTo) + '"></div></div>' +
      '<label class="ck"><input type="checkbox" data-e="fullPriceOk"' + (w.fullPriceOk ? ' checked' : '') + '>Chegirma tasdiqlanmasa, to\'liq narxda olaver</label>' +
      '<label class="ck"><input type="checkbox" data-e="autoResume"' + (w.autoResume ? ' checked' : '') + '>Bron to\'lanmay qolsa, qayta qidirishni davom ettir</label></div>';
    h += '<button class="btn p w big" data-a="savew">💾 Saqlash va qidirishni boshlash</button>';
    return h;
  }

  function discName(code) { for (var i = 0; i < DISCOUNTS.length; i++) if (DISCOUNTS[i][0] === code) return DISCOUNTS[i][1]; return code; }

  function vPeople() {
    var fl = friendsCache.map, h = '<div class="card mut">Yo\'lovchilar eticket akkauntingizdagi "Yo\'lovchilar" ro\'yxatidan olinadi. Yangi odamni saytning kabinetida qo\'shasiz, keyin "Yangilash"ni bosing. ' +
      'Pasport ma\'lumotlari ilovada saqlanmaydi, faqat saytda turadi.</div>';
    var ids = fl ? Object.keys(fl) : Object.keys(friendNames);
    if (!ids.length) {
      if (!account()) return h + '<div class="card alert">Ro\'yxatni olish uchun bir marta saytga kiring.</div><button class="btn p w" data-a="login">Saytga kirish</button>';
      if (!fl) return h + '<div class="card mut">Yuklanmoqda…</div>';
    }
    ids.forEach(function (id) {
      var ex = people[id] || {}, f = (fl && fl[id]) || {};
      h += '<div class="card"><b>' + esc(friendNames[id]) + '</b><div class="mut">' + esc(f.birthDay || '') + '</div>' +
        '<div class="mut" style="margin-top:8px">Chegirma</div><select data-disc="' + esc(id) + '">' +
        DISCOUNTS.map(function (d) { return '<option value="' + d[0] + '"' + ((ex.discount || '') === d[0] ? ' selected' : '') + '>' + esc(d[1]) + '</option>'; }).join('') + '</select>' +
        (ex.discount ? '<div class="mut" style="margin-top:8px">JSHSHIR (PINFL, 14 raqam) — chegirmani sayt shu orqali tekshiradi</div>' +
          '<input data-pinfl="' + esc(id) + '" type="tel" inputmode="numeric" autocomplete="off" maxlength="14" value="' + esc(ex.pinfl || '') + '" style="width:100%">' +
          '<div class="hint" data-pok="' + esc(id) + '">' + ((ex.pinfl || '').length === 14 ? '✔ saqlandi' : ((ex.pinfl || '').length + '/14 raqam')) + '</div>' +
          '<div class="hint">JSHSHIR — pasportdagi 14 xonali shaxsiy raqam (ID-kartaning orqa tomonida yoki pasportning ma\'lumot sahifasida).</div>' : '') + '</div>';
    });
    h += '<button class="btn w" data-a="reloadfr">↻ Yangilash</button>';
    return h;
  }

  function vSettings() {
    var bat = true; try { bat = A.batteryFree(); } catch (e) {}
    return '<div class="card"><h3>Tekshirish oralig\'i</h3><select data-c="interval">' +
      [30, 45, 60, 90, 120, 180].map(function (s) { return '<option value="' + s + '"' + (+cfg.interval === s ? ' selected' : '') + '>har ' + s + ' soniyada</option>'; }).join('') +
      '</select><div class="mut" style="margin-top:8px">Bugungi sana</div><select data-c="todayInterval">' +
      [20, 30, 45, 60].map(function (s2) { return '<option value="' + s2 + '"' + (+cfg.todayInterval === s2 ? ' selected' : '') + '>har ' + s2 + ' soniyada</option>'; }).join('') +
      '</select><div class="hint">Bugungi sana tezroq, qolgan kunlar yuqoridagi oraliqda tekshiriladi. Har bir sana uchun bitta so\'rov; juda tez so\'rasangiz, sayt cheklov qo\'yishi mumkin.</div></div>' +
      '<div class="card"><h3>Telefon ishlashi</h3><label class="ck"><input type="checkbox" data-c="screenOn"' + (cfg.screenOn ? ' checked' : '') + '>Kuzatuv paytida ekranni o\'chirma</label>' +
      '<button class="btn w ' + (bat ? '' : 'p') + '" data-a="battery">' + (bat ? '🔋 Batareya cheklovi o\'chirilgan ✔' : '🔋 Batareya cheklovini o\'chirish (muhim!)') + '</button>' +
      '<div class="hint">Redmi (MIUI): Sozlamalar → Ilovalar → UzBron → "Avtomatik ishga tushirish"ni yoqing va "Batareya tejash" → "Cheklovsiz" qiling.</div>' +
      '<button class="btn w" data-a="testalarm">🔔 Ovozli xabarni sinash</button>' +
      (A.web ? '<button class="btn w" data-a="notifyperm">Bildirishnomaga ruxsat berish</button>' +
        '<div class="hint">Brauzerda: Firefox sahifasi ochiq va ekran yoqiq tursin. Telegram xabarini ham sozlang: telefon qulf bo\'lsa ham eshitiladi.</div>' : '') +
      '</div>' +
      '<div class="card"><h3>Akkaunt telefon raqami</h3><input data-c="phone" value="' + esc(cfg.phone) + '" placeholder="998901234567" inputmode="numeric" style="width:100%">' +
      '<div class="hint">Odatda o\'zi aniqlanadi. Bron qilishda xato chiqsa, eticket\'ga kiradigan raqamingizni yozing.</div></div>' +
      '<div class="card"><h3>Telegram xabar (ixtiyoriy)</h3><div class="mut">Bot tokeni</div><input data-c="tgToken" value="' + esc(cfg.tgToken) + '" style="width:100%">' +
      '<div class="mut" style="margin-top:6px">Chat ID</div><input data-c="tgChat" value="' + esc(cfg.tgChat) + '" inputmode="numeric" style="width:100%">' +
      '<button class="btn w" data-a="testtg">Sinov xabari</button></div>' +
      '<div class="card"><h3>Buyurtma raqami bilan to\'lov havolasi</h3>' +
      '<input data-e="manoid" value="' + esc(ui.manOid || '') + '" placeholder="UO7820KWGRQYZV" autocapitalize="characters" style="width:100%">' +
      '<button class="btn p w" data-a="manlink"' + (ui.manBusy ? ' disabled' : '') + '>' + (ui.manBusy ? '⏳ Havola tayyorlanyapti…' : '🔗 Hamkorbank havolasini yaratish') + '</button>' +
      (ui.manUrl ? '<a class="btn p w big" style="display:block;text-align:center;text-decoration:none" href="' + esc(ui.manUrl) + '" target="_blank" rel="noopener">💳 Hamkorbank orqali to\'lash</a>' : '') +
      (ui.manErr ? '<div class="alert" style="margin-top:8px">' + esc(ui.manErr) + '</div>' : '') +
      '<div class="hint">Faqat to\'lanmagan, muddati o\'tmagan (odatda 12 daqiqa ichidagi) faol bron uchun ishlaydi. Buyurtma raqamini "Buyurtmalarim" sahifasidan oling.</div></div>' +
      (A.checkUpdate ? '<div class="card"><h3>Yangilanish</h3><button class="btn w" data-a="checkupd">⬇️ Yangilanishni tekshirish</button>' +
        '<div class="hint">Ilova o\'zi yangi versiyani yuklab, o\'rnatishni taklif qiladi.</div></div>' : '') +
      '<div class="mut">Versiya ' + esc(A.version ? A.version() : '') + '</div>';
  }

  async function manualLink(oid) {
    var ac = account();
    if (!ac) { ui.manErr = 'Avval saytga kiring.'; render(); return; }
    ui.manBusy = true; ui.manErr = ''; ui.manUrl = ''; render();
    try {
      ui.manUrl = await payLink(oid, ac);
      log('To\'lov havolasi tayyor (' + oid + ').', 'ok');
    } catch (e) {
      ui.manErr = e.message + ' — bron to\'langan yoki muddati o\'tgan bo\'lishi mumkin.';
      log('Qo\'lda havola (' + oid + '): ' + e.message, 'err');
    } finally { ui.manBusy = false; render(); }
  }

  function vLog() {
    return '<div class="card"><h3>Diagnostika</h3><pre style="white-space:pre-wrap;font-size:12px;margin:0">' + esc(diagText()) + '</pre>' +
      '<button class="btn w" data-a="log">↻ Yangilash</button></div><div class="card log">' + (logs.length ? logs.map(function (l) {
      return '<div class="' + esc(l.k) + '">' + hhmm(l.t) + ' ' + esc(l.m) + '</div>'; }).join('') : '<span class="mut">Bo\'sh</span>') + '</div>';
  }

  function newWatch() {
    return { id: uid(), name: '', dep: { code: '2900000', name: 'TOSHKENT' }, arv: { code: '2900970', name: 'NUKUS' }, dates: [], people: [], lowerFor: [],
             kinds: ['plaskart', 'kupe'], berth: 'any', together: true, nearOk: true, bokovoy: false, train: '', timeFrom: '', timeTo: '',
             fullPriceOk: false, autoResume: true, status: 'active', note: '', orders: [] };
  }

  function stationName(code) { for (var i = 0; i < STATIONS.length; i++) if (STATIONS[i][0] === code) return STATIONS[i][1].toUpperCase(); return null; }

  async function loadFriends(force) {
    if (!account()) {
      if (force) A.toast('Ro\'yxatni yangilash uchun shu sahifada saytga kiring (sessiya tugagan bo\'lishi mumkin).');
      return;
    }
    try {
      var m = await friends(force);
      if (force) A.toast('Yangilandi: ' + Object.keys(m).length + ' ta yo\'lovchi');
    } catch (e) {
      log('Yo\'lovchilar: ' + e.message, 'err');
      A.toast('Yo\'lovchilarni olib bo\'lmadi: ' + e.message);
    }
    render();
  }

  var searchT = null;
  function onInput(ev) {
    var t = ev.target;
    if (t.dataset.pinfl) {
      var v = t.value.replace(/\D/g, '').slice(0, 14);
      if (v !== t.value) t.value = v;
      people[t.dataset.pinfl] = Object.assign({}, people[t.dataset.pinfl], { pinfl: v }); saveAll();
      var ok = ui.root.querySelector('[data-pok="' + t.dataset.pinfl + '"]');
      if (ok) ok.textContent = v.length === 14 ? '✔ saqlandi' : (v.length + '/14 raqam');
      return;
    }
    if (t.dataset.s) {
      clearTimeout(searchT);
      var which = t.dataset.s, q = t.value.trim();
      if (q.length < 3) return;
      searchT = setTimeout(async function () {
        try { ui.stationHits = await stationSearch(q); ui.stationFor = which; render(); } catch (e) {}
      }, 600);
    }
  }

  function onChange(ev) {
    var t = ev.target, d = t.dataset, w = ui.edit;
    if (d.e && w) {
      if (t.type === 'checkbox') { w[d.e] = t.checked; if (d.e === 'partialOk') render(); }
      else if (d.e !== 'newdate') w[d.e] = t.value.trim();
    }
    if (d.f && w) { var nm = stationName(t.value) || (t.options[t.selectedIndex] || {}).text || t.value; w[d.f] = { code: t.value, name: String(nm).toUpperCase() }; }
    if (d.p && w) {
      var i = w.people.indexOf(d.p);
      if (t.checked && i < 0) w.people.push(d.p);
      if (!t.checked && i >= 0) { w.people.splice(i, 1); w.lowerFor = (w.lowerFor || []).filter(function (x) { return x !== d.p; }); }
      render();
    }
    if (d.low && w) {
      w.lowerFor = (w.lowerFor || []).filter(function (x) { return x !== d.low; });
      if (t.checked) w.lowerFor.push(d.low);
    }
    if (d.k && w) {
      w.kinds = w.kinds.filter(function (k) { return k !== d.k; });
      if (t.checked) w.kinds.push(d.k);
      w.kinds.sort(function (a, b) { return ['plaskart', 'kupe'].indexOf(a) - ['plaskart', 'kupe'].indexOf(b); });
    }
    if (d.b && w && t.checked) { w.berth = d.b; if (d.b === 'mix' && w.lowerCount == null) w.lowerCount = Math.ceil(w.people.length / 2); render(); }
    if (d.disc) { people[d.disc] = Object.assign({}, people[d.disc], { discount: t.value }); saveAll(); render(); }
    if (d.pinfl) { people[d.pinfl] = Object.assign({}, people[d.pinfl], { pinfl: t.value.replace(/\D/g, '') }); saveAll(); }
    if (d.c) {
      cfg[d.c] = t.type === 'checkbox' ? t.checked : ((d.c === 'interval' || d.c === 'todayInterval') ? +t.value : t.value.trim());
      saveAll(); pushStatus();
      if ((d.c === 'interval' || d.c === 'todayInterval') && running) schedule();
    }
  }

  function onClick(ev) {
    var el = ev.target.closest('[data-a]'); if (!el) return;
    var a = el.dataset.a, id = el.dataset.id, w;
    try { A.unlockAudio && A.unlockAudio(); } catch (e) {}
    if (a === 'gologin' || a === 'silence2') {
      var pp = load(K.pending, null); if (pp) { pp.ack = true; save(K.pending, pp); }
      try { A.stopAlarm(); } catch (e) {}
      if (a === 'gologin') { closePanel(); W.location.href = '/uz/auth/login'; }
      paintBanner(); return;
    }
    if (a === 'mklink') {
      try { A.stopAlarm(); } catch (e) {}
      var wl = find(id), ac = account();
      if (!ac) { A.toast('Avval saytga kiring'); return; }
      if (wl) { st.autoLink = st.autoLink || {}; st.autoLink[wl.id] = 0; A.toast('Havola yaratilyapti…'); makeLinks(wl, ac); }
      return;
    }
    if (a === 'manlink') {
      var mi = ui.root.querySelector('[data-e=manoid]'), ov = mi && String(mi.value || '').trim().toUpperCase();
      ui.manOid = ov || '';
      if (!ov) { A.toast('Buyurtma raqamini kiriting'); return; }
      manualLink(ov); return;
    }
    if (a === 'checkupd') { try { A.checkUpdate(); A.toast('Yangilanish tekshirilyapti…'); } catch (e) {} return; }
    if (a === 'notifyperm') { try { A.askNotify(); A.notify('UzBron', 'Bildirishnomalar ishlayapti.', false); } catch (e) {} return; }
    if (a === 'home') openPanel('home');
    else if (a === 'site') closePanel();
    else if (a === 'login') { closePanel(); W.location.href = '/uz/auth/login'; }
    else if (a === 'pay') { try { A.stopAlarm(); } catch (e) {} closePanel(); W.location.href = '/uz/cabinet/orders'; }
    else if (a === 'paylink') { try { A.stopAlarm(); } catch (e) {} }
    else if (a === 'silence') { try { A.stopAlarm(); } catch (e) {} }
    else if (a === 'toggle') setRunning(!running);
    else if (a === 'new') { ui.edit = newWatch(); ui.stationHits = []; openPanel('edit'); loadFriends(false); }
    else if (a === 'edit') { w = find(id); if (w) { ui.edit = JSON.parse(JSON.stringify(w)); ui.stationHits = []; openPanel('edit'); loadFriends(false); } }
    else if (a === 'del') { w = find(id); if (w && W.confirm('"' + w.name + '" kuzatuvini o\'chiraymi?')) { watches = watches.filter(function (x) { return x.id !== id; }); saveAll(); pushStatus(); render(); } }
    else if (a === 'pause') { w = find(id); if (w) { setStatus(w, 'paused', ''); pushStatus(); render(); } }
    else if (a === 'resume') { w = find(id); if (w) { w.orders = []; st.lastAt = {}; setStatus(w, 'active', ''); if (!running) setRunning(true); else { pushStatus(); render(); } } }
    else if (a === 'people') { openPanel('people'); loadFriends(false); }
    else if (a === 'settings') openPanel('settings');
    else if (a === 'log') openPanel('log');
    else if (a === 'reloadfr') loadFriends(true);
    else if (a === 'swap') { w = ui.edit; var t0 = w.dep; w.dep = w.arv; w.arv = t0; render(); }
    else if (a === 'pickst') { ui.edit[el.dataset.w] = { code: el.dataset.code, name: String(el.dataset.name).toUpperCase() }; ui.stationHits = []; render(); }
    else if (a === 'adddate') {
      var inp = ui.root.querySelector('[data-e=newdate]'), v = inp && inp.value;
      if (v && v >= todayIso() && ui.edit.dates.indexOf(v) < 0) { ui.edit.dates.push(v); render(); }
    }
    else if (a === 'rmdate') { ui.edit.dates = ui.edit.dates.filter(function (x) { return x !== el.dataset.d; }); render(); }
    else if (a === 'savew') saveWatch();
    else if (a === 'adv') { ui.adv = !ui.adv; render(); }
    else if (a === 'battery') { try { A.batterySettings(); } catch (e) {} }
    else if (a === 'testalarm') {
      try { A.askNotify && A.askNotify(); A.notify('UzBron sinovi', 'Bilet band qilinganda shunday xabar keladi.', true); } catch (e) {}
      save('uzb_sound_ok_v1', true); setTimeout(function () { try { A.stopAlarm(); } catch (e) {} render(); }, 6000);
    }
    else if (a === 'testtg') {
      if (!cfg.tgToken || !cfg.tgChat) { A.toast('Token va Chat ID kiriting'); return; }
      alertUser('UzBron', 'Sinov xabari: Telegram ulandi.', false); A.toast('Yuborildi, Telegram\'ni tekshiring');
    }
  }

  function saveWatch() {
    var w = ui.edit, err = '';
    if (!w.dates.length) err = 'Kamida bitta sana qo\'shing';
    else if (!w.people.length) err = 'Kamida bitta yo\'lovchini belgilang';
    else if (!w.kinds.length) err = 'Vagon turini tanlang';
    else if (w.dep.code === w.arv.code) err = 'Qayerdan va qayerga bir xil';
    else if (w.berth === 'lower' && w.bokovoy) w.bokovoy = false;
    else if (w.berth === 'mix' && (w.lowerFor || []).length > (+w.lowerCount || 0)) err = '"pastki" belgisi ' + w.lowerFor.length + ' kishida, lekin pastki joy soni ' + (+w.lowerCount || 0);
    if (w.berth === 'mix') { w.lowerCount = Math.min(+w.lowerCount || 0, w.people.length); w.bokovoy = false; }
    if (err) { A.toast(err); return; }
    w.dates = w.dates.filter(function (d) { return d >= todayIso(); }).sort();
    if (!w.name) w.name = w.arv.name.charAt(0) + w.arv.name.slice(1).toLowerCase() + ' · ' + w.people.map(function (id) { return (friendNames[id] || '').split(' ')[1] || friendNames[id] || ''; }).join(', ');
    var missing = w.people.filter(function (id) { var ex = people[id] || {}; return ex.discount && !/^\d{14}$/.test(ex.pinfl || ''); });
    if (missing.length) { A.toast('Chegirma uchun JSHSHIR kiritilmagan: ' + missing.map(function (id) { return friendNames[id]; }).join(', ')); return; }
    var old = find(w.id);
    if (old && old.status === 'held') { A.toast('Bu kuzatuvda to\'lanmagan bron bor: avval to\'lang yoki kuting'); return; }
    w.status = 'active'; w.note = ''; w.orders = [];
    if (old) watches[watches.indexOf(old)] = w; else watches.push(w);
    saveAll();
    log('Kuzatuv saqlandi: ' + w.name + ' (' + w.dates.map(dmy).join(', ') + ')', 'ok');
    ui.edit = null; ui.view = 'home';
    st.lastAt = {};
    if (!running) setRunning(true); else { st.lastTick = 0; schedule(); }
    openPanel('home');
  }

  /* ===================== 6. Ishga tushirish ===================== */
  root.__uzb = { attach: attach, tick: tick, L: L };
  // Ilova (APK) har 15 soniyada chaqiradi: ekran o'chganda brauzer taymerlari sekinlashsa ham tekshiruv vaqtida bo'ladi.
  W.__uzbPoke = function () {
    if (running && !st.busy && st.nextAt && now() > st.nextAt + 2000) { clearTimeout(timer); tick().catch(function () {}).then(schedule); }
    return running ? 1 : 0;
  };
  function boot() {
    attach();
    // SPA sahifa qayta chizilsa ham tugma yo'qolmasin.
    setInterval(attach, 3000);
    var signed = !!account();
    setInterval(function () {
      var now1 = !!account();
      if (now1 !== signed) { signed = now1; log(now1 ? 'Saytga kirildi.' : 'Sayt sessiyasi yo\'q.', now1 ? 'ok' : ''); if (ui.open) render(); pushStatus(); }
    }, 2000);
    if (running) schedule();
    // Telefon ochilib sahifaga qaytilganda navbatdagi tekshiruvni kutmaymiz: darhol tekshiramiz.
    try {
      D.addEventListener('visibilitychange', function () {
        if (D.visibilityState === 'visible' && running && now() - st.lastTick > 5000) { st.lastAt = {}; st.lastTick = 0; schedule(); }
      });
    } catch (e) {}
    pushStatus();
    if (!load('uzb_seen_v1', false)) { save('uzb_seen_v1', true); openPanel('home'); }
    if (tgFromLink) {
      toast('Telegram ulandi ✔');
      alertUser('UzBron', 'Telegram ulandi ✔ Bron va to\'lov havolalari shu yerga keladi.', false);
    }
  }
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', boot); else boot();
})(typeof window !== 'undefined' ? window : this);
