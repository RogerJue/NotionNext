/* ==========================================================================
   风花雪月 · 旅行日志
   纯原生 JS：渲染行程 / 高德地图（GCJ-02 纠偏）/ 日志 / 备忘
   ========================================================================== */
(function () {
  'use strict';

  var T = window.TRIP;
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var DAY_COLORS = ['#b8442a', '#2c6a68', '#8a5a3b', '#3c5a78', '#6e7a4f'];
  var TYPE_LABEL = {
    transport: '交通', sight: '景点', food: '吃', hotel: '住',
    view: '看', cafe: '坐坐', market: '逛'
  };
  var TYPE_ICON = {
    transport: 'i-plane', sight: 'i-camera', food: 'i-food', hotel: 'i-bed',
    view: 'i-mountain', cafe: 'i-coffee', market: 'i-pin'
  };

  var state = {
    tab: 'home',
    scroll: { home: 0, map: 0, journal: 0, info: 0 },
    mapDay: 'all',
    satellite: false,
    map: null,
    layers: null,
    lightbox: { list: [], index: 0 }
  };

  /* ---------------- 工具 ---------------- */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function parseDate(str) {
    var p = String(str).split('-').map(Number);
    return new Date(p[0], p[1] - 1, p[2]);
  }

  var WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  function shortDate(str) {
    var d = parseDate(str);
    if (isNaN(d.getTime())) return '';
    return (d.getMonth() + 1) + '.' + d.getDate();
  }

  function fullDate(str) {
    var d = parseDate(str);
    if (isNaN(d.getTime())) return '';
    return shortDate(str) + ' ' + WEEK[d.getDay()];
  }

  function dayColor(i) { return DAY_COLORS[i % DAY_COLORS.length]; }

  function dayById(id) { return T.days.filter(function (d) { return d.id === id; })[0]; }

  function typeLabel(t) { return TYPE_LABEL[t] || '停一下'; }
  function typeIcon(t) { return TYPE_ICON[t] || 'i-pin'; }

  function svgIcon(id, cls) {
    return '<svg class="ico ' + (cls || '') + '"><use href="#' + id + '"/></svg>';
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('#toast');
    el.textContent = msg;
    el.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-on'); }, 1900);
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { toast('已复制'); });
    }
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('已复制'); } catch (e) { toast('复制失败，请手动选择'); }
    document.body.removeChild(ta);
    return Promise.resolve();
  }

  /* ---------------- 坐标纠偏（WGS-84 → GCJ-02） ---------------- */

  var PI = Math.PI, AA = 6378245.0, EE = 0.00669342162296594323;

  function outOfChina(lat, lng) {
    return !(lng > 73.66 && lng < 135.05 && lat > 3.86 && lat < 53.55);
  }
  function tLat(x, y) {
    var r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
    r += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3;
    r += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3;
    return r;
  }
  function tLng(x, y) {
    var r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
    r += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3;
    r += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3;
    return r;
  }
  function wgs2gcj(lat, lng) {
    if (outOfChina(lat, lng)) return [lat, lng];
    var dLat = tLat(lng - 105, lat - 35);
    var dLng = tLng(lng - 105, lat - 35);
    var rad = lat / 180 * PI;
    var magic = Math.sin(rad);
    magic = 1 - EE * magic * magic;
    var sq = Math.sqrt(magic);
    dLat = (dLat * 180) / ((AA * (1 - EE)) / (magic * sq) * PI);
    dLng = (dLng * 180) / (AA / sq * Math.cos(rad) * PI);
    return [lat + dLat, lng + dLng];
  }

  /* 页面里所有坐标：数据写 WGS-84；中国境内展示时转 GCJ-02 */
  function displayLatLng(lat, lng) {
    if (T.meta.region === 'china') {
      var p = wgs2gcj(lat, lng);
      return { lat: p[0], lng: p[1] };
    }
    return { lat: lat, lng: lng };
  }

  /* ---------------- 渲染：首页 ---------------- */

  function renderStats() {
    $('#stats').innerHTML = T.meta.stats.map(function (s) {
      return '<div class="stat"><div class="stat__value">' + esc(s.value) +
        '</div><div class="stat__label">' + esc(s.label) + '</div></div>';
    }).join('');
  }

  function renderDayStrip() {
    var strip = $('#daystrip');
    strip.innerHTML = T.days.map(function (d, i) {
      return '<button class="pill' + (i === 0 ? ' is-active' : '') + '" type="button" data-day="' + esc(d.id) + '">' +
        '<b>D' + (i + 1) + '</b><span>' + shortDate(d.date) + '</span></button>';
    }).join('');
    strip.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-day]');
      if (!btn) return;
      scrollToDay(btn.getAttribute('data-day'));
    });
  }

  function scrollToDay(id) {
    var el = document.getElementById('day-' + id);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderDays() {
    $('#days').innerHTML = T.days.map(function (day, i) {
      var color = dayColor(i);
      var stops = day.spots.map(function (spot, si) {
        return '<li>' +
          '<button class="stop" type="button" data-spot="' + esc(spot.id) + '" data-day="' + esc(day.id) + '" style="--c:' + color + '">' +
            '<span class="stop__time">' + esc(spot.time) + '</span>' +
            '<span class="stop__rail"><span class="stop__dot">' + svgIcon(typeIcon(spot.type)) + '</span></span>' +
            '<span class="stop__body">' +
              '<span class="stop__name">' + esc(spot.name) +
                '<span class="stop__type">' + esc(typeLabel(spot.type)) + '</span>' +
              '</span>' +
              '<span class="stop__note">' + esc(spot.note) + '</span>' +
              '<span class="stop__chips">' +
                (spot.stay ? '<span class="chip-static">' + esc(spot.stay) + '</span>' : '') +
                '<span class="chip-static">查看详情</span>' +
              '</span>' +
            '</span>' +
            svgIcon('i-chev', 'stop__chev') +
          '</button></li>';
      }).join('');

      return '<article class="day reveal" id="day-' + esc(day.id) + '">' +
        (day.photo ?
          '<div class="day__media">' +
            '<img src="' + esc(day.photo) + '" alt="' + esc(day.photoAlt || '') + '" loading="lazy" decoding="async">' +
            '<span class="day__badge"><b>DAY ' + String(i + 1).padStart(2, '0') + '</b><span>' + esc(shortDate(day.date)) + '</span></span>' +
          '</div>' : '') +
        '<div class="day__meta">' +
          '<span>' + esc(fullDate(day.date)) + '</span><i>·</i>' +
          '<span>' + esc(day.city) + ' · ' + esc(day.area) + '</span><i>·</i>' +
          '<span>' + esc(day.weather) + '</span>' +
        '</div>' +
        '<h2 class="day__title">' + esc(day.title) + '</h2>' +
        '<p class="day__summary">' + esc(day.summary) + '</p>' +
        '<ol class="timeline">' + stops + '</ol>' +
        (day.budget ? '<div class="day__foot"><span>当天花费</span><b>' + esc(day.budget) + '</b></div>' : '') +
      '</article>';
    }).join('');

    $('#days').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-spot]');
      if (!btn) return;
      var spot = findSpot(btn.getAttribute('data-spot'));
      if (spot) openSpot(spot.spot, spot.day);
    });
  }

  function findSpot(id) {
    for (var i = 0; i < T.days.length; i++) {
      var day = T.days[i];
      for (var j = 0; j < day.spots.length; j++) {
        if (day.spots[j].id === id) return { spot: day.spots[j], day: day, dayIndex: i, index: j };
      }
    }
    return null;
  }

  /* ---------------- 渲染：日志 ---------------- */

  function renderJournal() {
    var sub = $('#journalSub');
    if (sub) sub.textContent = T.journal.length + ' 篇 · ' + T.meta.dates.replace('—', '至');

    $('#entries').innerHTML = T.journal.length ? T.journal.map(function (entry) {
      var media = entry.photo
        ? '<figure class="entry__media" data-lightbox="' + esc(entry.photo) + '" data-caption="' + esc(entry.title) + '">' +
            '<img src="' + esc(entry.photo) + '" alt="' + esc(entry.photoAlt || '') + '" loading="lazy" decoding="async">' +
            '<span class="entry__date">' + esc(shortDate(entry.date)) + '</span>' +
          '</figure>'
        : '';
      return '<article class="entry reveal">' +
        media +
        '<h3 class="entry__title">' + esc(entry.title) + '</h3>' +
        '<div class="entry__text">' + entry.text.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') + '</div>' +
        (entry.tags && entry.tags.length ? '<div class="entry__tags">' + entry.tags.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') + '</div>' : '') +
      '</article>';
    }).join('') : '<p class="empty-note">这次旅行还没有写日志。在 Notion 的「旅行 · 日志」里写一篇，下次同步就会带过来。</p>';

    if (T.photos.length) {
      $('#gallery').innerHTML = T.photos.map(function (p, i) {
        return '<button type="button" data-gallery="' + i + '" aria-label="查看照片：' + esc(p.alt) + '">' +
          '<img src="' + esc(p.src) + '" alt="' + esc(p.alt) + '" loading="lazy" decoding="async"></button>';
      }).join('');
      $('.gallery-wrap').hidden = false;
    } else {
      $('.gallery-wrap').hidden = true;
    }

    // 竖图单独放宽比例
    $$('.entry__media img').forEach(function (img) {
      var mark = function () {
        if (img.naturalHeight > img.naturalWidth * 1.05) {
          img.parentElement.classList.add('is-portrait');
        }
      };
      if (img.complete) mark(); else img.addEventListener('load', mark, { once: true });
    });

    $('#entries').addEventListener('click', function (e) {
      var fig = e.target.closest('[data-lightbox]');
      if (!fig) return;
      openLightbox([{ src: fig.getAttribute('data-lightbox'), caption: fig.getAttribute('data-caption') }], 0);
    });

    $('#gallery').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-gallery]');
      if (!btn) return;
      var list = T.photos.map(function (p) { return { src: p.src, caption: p.alt }; });
      openLightbox(list, Number(btn.getAttribute('data-gallery')));
    });
  }

  /* ---------------- 渲染：备忘 ---------------- */

  var STORE_KEY = 'travel-checklist:' + T.meta.title;

  function readChecks() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '[]'); } catch (e) { return []; }
  }
  function writeChecks(list) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch (e) { /* 隐私模式忽略 */ }
  }

  function renderInfo() {
    var checked = readChecks();

    var groups = {};
    T.checklist.forEach(function (item) {
      (groups[item.group] = groups[item.group] || []).push(item);
    });

    var checkHtml = Object.keys(groups).map(function (g) {
      return '<div class="check-group"><div class="check-group__name">' + esc(g) + '</div>' +
        groups[g].map(function (item) {
          var on = checked.indexOf(item.id) > -1;
          return '<label class="check">' +
            '<input type="checkbox" data-check="' + esc(item.id) + '"' + (on ? ' checked' : '') + '>' +
            '<span class="check__box">' + svgIcon('i-check') + '</span>' +
            '<span class="check__text">' + esc(item.text) + '</span>' +
          '</label>';
        }).join('') + '</div>';
    }).join('');

    var bookings = T.bookings.map(function (b) {
      var icon = b.kind === 'flight' ? 'i-plane' : b.kind === 'train' ? 'i-train' : 'i-bed';
      return '<div class="booking">' +
        '<span class="booking__icon">' + svgIcon(icon) + '</span>' +
        '<span><span class="booking__title">' + esc(b.title) + '</span>' +
          '<span class="booking__meta">' + esc(b.meta) + '</span>' +
          '<span class="booking__note">' + esc(b.note) + '</span></span>' +
        '<button class="copy-btn" type="button" data-copy="' + esc(b.title + '\n' + b.meta + '\n' + b.code) + '" aria-label="复制预订信息">' +
          svgIcon('i-copy') + '</button>' +
      '</div>';
    }).join('');

    var tips = T.tips.map(function (t) {
      return '<details class="tip"><summary>' + esc(t.q) + '</summary><p>' + esc(t.a) + '</p></details>';
    }).join('');

    var total = T.budget.reduce(function (s, b) { return s + b.amount; }, 0);
    var budget = T.budget.map(function (b) {
      return '<div class="budget-row"><span class="budget-row__label">' + esc(b.label) + '</span>' +
        '<span class="budget-row__note">' + esc(b.note) + '</span>' +
        '<span class="budget-row__amount">¥' + b.amount.toLocaleString('zh-CN') + '</span></div>';
    }).join('') +
      '<div class="budget-total"><span>人均合计</span><b>¥' + total.toLocaleString('zh-CN') + '</b></div>';

    var blocks = [];

    if (T.bookings.length) {
      blocks.push('<div class="block reveal"><div class="block__title">预订 <small>' + T.bookings.length + ' 项</small></div><div class="card">' + bookings + '</div></div>');
    }

    if (T.checklist.length) {
      blocks.push('<div class="block reveal"><div class="block__title">打包清单 <small id="checkCount"></small></div>' +
        '<div class="card"><div class="checklist">' + checkHtml + '</div><div class="progress"><i id="checkBar"></i></div></div>' +
      '</div>');
    }

    if (T.tips.length) {
      blocks.push('<div class="block reveal"><div class="block__title">实用贴士 <small>点开看</small></div><div class="card"><div class="tips">' + tips + '</div></div></div>');
    }

    if (T.budget.length) {
      blocks.push('<div class="block reveal"><div class="block__title">花费 <small>人均</small></div><div class="card" style="padding:14px 16px">' + budget + '</div></div>');
    }

    if (!blocks.length) {
      blocks.push('<div class="block reveal"><div class="card empty-card">这趟旅行的备忘还没写。在 Notion 的行程页面正文里加「贴士 / 打包清单 / 预订 / 花费」四段，下次同步就会带过来。</div></div>');
    }

    blocks.push('<div class="block reveal"><div class="block__title">带着走 <small>加到主屏</small></div>' +
      '<div class="card share-card">' +
        '<button class="btn-primary" type="button" id="btnShare2">' + svgIcon('i-share') + '分享 / 复制链接</button>' +
        '<p class="hint">iPhone：Safari 打开后点底部「分享」→「添加到主屏幕」，图标会出现在桌面，全屏打开，像 App 一样。</p>' +
      '</div>' +
    '</div>');

    var credit = esc(T.credits.note || '');
    if (T.credits.photographers) credit += '<br>摄影：' + esc(T.credits.photographers);

    $('#infoContent').innerHTML = blocks.join('') + '<p class="credits">' + credit + '</p>';

    updateCheckProgress();

    $('#infoContent').addEventListener('change', function (e) {
      var input = e.target.closest('[data-check]');
      if (!input) return;
      var id = input.getAttribute('data-check');
      var list = readChecks();
      var idx = list.indexOf(id);
      if (input.checked && idx < 0) list.push(id);
      if (!input.checked && idx > -1) list.splice(idx, 1);
      writeChecks(list);
      updateCheckProgress();
    });

    $('#infoContent').addEventListener('click', function (e) {
      var copyBtn = e.target.closest('[data-copy]');
      if (copyBtn) copyText(copyBtn.getAttribute('data-copy'));
    });
  }

  function updateCheckProgress() {
    var checked = readChecks();
    var total = T.checklist.length;
    var done = T.checklist.filter(function (i) { return checked.indexOf(i.id) > -1; }).length;
    var bar = $('#checkBar');
    var count = $('#checkCount');
    if (bar) bar.style.width = (total ? (done / total * 100) : 0) + '%';
    if (count) count.textContent = done + ' / ' + total;
  }

  /* ---------------- 地图 ---------------- */

  function ensureMap() {
    if (state.map) return state.map;

    var map = L.map('map', {
      zoomControl: false,
      attributionControl: true,
      preferCanvas: true,
      zoomSnap: 0.5,
      minZoom: 4,
      maxZoom: 18
    }).setView([25.85, 100.24], 10);

    map.attributionControl.setPrefix('');
    map.attributionControl.addAttribution('© <a href="https://www.amap.com/" target="_blank" rel="noopener">高德地图</a>');

    state.map = map;

    state.layers = {
      tiles: null,
      routes: L.layerGroup().addTo(map),
      pins: L.layerGroup().addTo(map)
    };

    applyTiles();
    drawRoutes();
    drawPins();
    setTimeout(function () { map.invalidateSize(); fitAll(); }, 60);
    return map;
  }

  function applyTiles() {
    var map = state.map;
    if (!map) return;
    if (state.layers.tiles) {
      map.removeLayer(state.layers.tiles);
      state.layers.tiles = null;
    }
    var layer;
    if (T.meta.region === 'china') {
      var style = state.satellite ? 6 : 8;
      var host = state.satellite ? 'webst0{s}' : 'webrd0{s}';
      layer = L.tileLayer('https://' + host + '.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=' + style + '&x={x}&y={y}&z={z}', {
        subdomains: '1234',
        maxZoom: 18,
        attribution: ''
      });
    } else {
      layer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      });
    }
    layer.addTo(map);
    layer.bringToBack();
    state.layers.tiles = layer;
  }

  function spotLatLng(spot) {
    if (typeof spot.lat !== 'number' || typeof spot.lng !== 'number') return null;
    var p = displayLatLng(spot.lat, spot.lng);
    return [p.lat, p.lng];
  }

  function drawRoutes() {
    if (!state.layers) return;
    state.layers.routes.clearLayers();
    T.days.forEach(function (day, i) {
      var pts = day.spots.map(spotLatLng).filter(Boolean);
      if (pts.length < 2) return;
      L.polyline(pts, {
        color: dayColor(i),
        weight: 2.5,
        opacity: 0.75,
        dashArray: '1 7',
        lineCap: 'round',
        className: 'route-line'
      }).addTo(state.layers.routes);
    });
  }

  function drawPins() {
    if (!state.layers) return;
    state.layers.pins.clearLayers();
    T.days.forEach(function (day, i) {
      day.spots.forEach(function (spot, j) {
        var latlng = spotLatLng(spot);
        if (!latlng) return;
        var color = dayColor(i);
        var icon = L.divIcon({
          className: 'pin-wrap',
          html: '<div class="pin" style="--c:' + color + '"><span>' + (j + 1) + '</span></div>',
          iconSize: [30, 30],
          iconAnchor: [15, 30],
          popupAnchor: [0, -26]
        });
        var marker = L.marker(latlng, {
          icon: icon,
          title: spot.name,
          riseOnHover: true,
          keyboard: false
        });
        marker.on('click', function () { openSpot(spot, day); });
        marker.dayId = day.id;
        state.layers.pins.addLayer(marker);
      });
    });
    applyDayFilter(state.mapDay, false);
  }

  function applyDayFilter(dayId, fit) {
    if (!state.layers) return;
    state.layers.pins.eachLayer(function (marker) {
      var on = dayId === 'all' || marker.dayId === dayId;
      var el = marker.getElement();
      if (el) {
        var pin = el.querySelector('.pin');
        if (pin) pin.classList.toggle('is-dim', !on);
        el.style.pointerEvents = on ? '' : 'none';
      }
      marker.setOpacity(1);
    });
    state.layers.routes.eachLayer(function (line) {
      var el = line.getElement();
      if (el) el.style.opacity = 1;
    });
    if (fit) fitDay(dayId);
  }

  function boundsFor(dayId) {
    var pts = [];
    T.days.forEach(function (day, i) {
      if (dayId !== 'all' && day.id !== dayId) return;
      day.spots.forEach(function (s) {
        var point = spotLatLng(s);
        if (point) pts.push(point);
      });
    });
    return pts.length ? L.latLngBounds(pts) : null;
  }

  function fitAll() { fitDay('all'); }

  function fitDay(dayId) {
    if (!state.map) return;
    var b = boundsFor(dayId);
    if (!b) return;
    state.map.fitBounds(b, {
      paddingTopLeft: [26, 108],
      paddingBottomRight: [26, 74],
      maxZoom: dayId === 'all' ? 11 : 13
    });
  }

  function buildMapFilters() {
    var box = $('#mapFilters');
    var items = [{ id: 'all', label: '全部' }].concat(T.days.map(function (d, i) {
      return { id: d.id, label: 'D' + (i + 1) + ' ' + d.city };
    }));
    box.innerHTML = items.map(function (it) {
      return '<button class="chip' + (it.id === 'all' ? ' is-active' : '') + '" type="button" data-mapday="' + esc(it.id) + '">' + esc(it.label) + '</button>';
    }).join('');

    box.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-mapday]');
      if (!btn) return;
      state.mapDay = btn.getAttribute('data-mapday');
      $$('.chip', box).forEach(function (c) { c.classList.toggle('is-active', c === btn); });
      applyDayFilter(state.mapDay, true);
    });
  }

  /* ---------------- 详情抽屉 ---------------- */

  function openSpot(spot, day) {
    var idx = T.days.indexOf(day);
    var color = dayColor(idx);
    var name = encodeURIComponent(spot.name);
    var hasCoords = typeof spot.lat === 'number' && typeof spot.lng === 'number';
    var amap;
    var apple;
    if (hasCoords) {
      var ll = displayLatLng(spot.lat, spot.lng);
      amap = 'https://uri.amap.com/marker?position=' + ll.lng + ',' + ll.lat +
        '&name=' + name + '&coordinate=gaode&callnative=1';
      apple = 'https://maps.apple.com/?ll=' + ll.lat + ',' + ll.lng + '&q=' + name;
    } else {
      amap = 'https://uri.amap.com/search?keyword=' + name + '&city=' + encodeURIComponent(day.city || '');
      apple = 'https://maps.apple.com/?q=' + name;
    }

    var html =
      '<div class="spot-sheet__kicker" style="color:' + color + '">DAY ' + String(idx + 1).padStart(2, '0') +
        ' · ' + esc(spot.time) + ' · ' + esc(typeLabel(spot.type)) + '</div>' +
      '<h2 class="spot-sheet__title" id="sheetTitle">' + esc(spot.name) + '</h2>' +
      '<p class="spot-sheet__note">' + esc(spot.note) + '</p>' +
      '<div class="spot-sheet__meta">' +
        (spot.stay ? '<span class="chip-static">停留 ' + esc(spot.stay) + '</span>' : '') +
        '<span class="chip-static">' + esc(day.city) + ' · ' + esc(day.area) + '</span>' +
        '<span class="chip-static">' + esc(fullDate(day.date)) + '</span>' +
      '</div>' +
      (spot.desc ? '<p class="spot-sheet__desc">' + esc(spot.desc) + '</p>' : '') +
      (spot.tips && spot.tips.length ?
        '<div class="spot-sheet__tips"><h4>TIPS</h4><ul>' +
          spot.tips.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') +
        '</ul></div>' : '') +
      '<div class="spot-sheet__actions">' +
        '<a class="action-btn action-btn--primary" href="' + amap + '" target="_blank" rel="noopener">' + svgIcon('i-pin') + '高德导航</a>' +
        '<a class="action-btn" href="' + apple + '" target="_blank" rel="noopener">' + svgIcon('i-map') + '苹果地图</a>' +
      '</div>';

    $('#sheetBody').innerHTML = html;
    $('#sheetBody').scrollTop = 0;

    var sheet = $('#sheet');
    sheet.classList.add('is-open');
    sheet.setAttribute('aria-hidden', 'false');
    document.body.classList.add('is-locked');
  }

  function closeSheet() {
    var sheet = $('#sheet');
    if (!sheet.classList.contains('is-open')) return;
    sheet.classList.remove('is-open');
    sheet.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('is-locked');
    var panel = $('.sheet__panel', sheet);
    panel.style.transform = '';
  }

  /* ---------------- 灯箱 ---------------- */

  function openLightbox(list, index) {
    state.lightbox.list = list;
    state.lightbox.index = index;
    renderLightbox();
    var lb = $('#lightbox');
    lb.classList.add('is-open');
    lb.setAttribute('aria-hidden', 'false');
    document.body.classList.add('is-locked');
  }

  function renderLightbox() {
    var lb = state.lightbox;
    var item = lb.list[lb.index];
    if (!item) return;
    $('#lightboxImg').src = item.src;
    $('#lightboxImg').alt = item.caption || '';
    $('#lightboxCap').textContent = item.caption || '';
    var multi = lb.list.length > 1;
    $('#lbCount').textContent = multi ? (lb.index + 1) + ' / ' + lb.list.length : '';
    $('#lbPrev').style.visibility = multi ? 'visible' : 'hidden';
    $('#lbNext').style.visibility = multi ? 'visible' : 'hidden';
  }

  function closeLightbox() {
    var lb = $('#lightbox');
    lb.classList.remove('is-open');
    lb.setAttribute('aria-hidden', 'true');
    if (!$('#sheet').classList.contains('is-open')) document.body.classList.remove('is-locked');
  }

  function stepLightbox(dir) {
    var lb = state.lightbox;
    if (lb.list.length < 2) return;
    lb.index = (lb.index + dir + lb.list.length) % lb.list.length;
    renderLightbox();
  }

  /* ---------------- 标签切换 ---------------- */

  function switchTab(tab) {
    if (tab === state.tab) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    state.scroll[state.tab] = window.scrollY;
    state.tab = tab;
    $('#app').setAttribute('data-tab', tab);

    Object.keys(state.scroll).forEach(function (name) {
      var view = document.getElementById('view-' + name);
      if (!view) return;
      var active = name === tab;
      view.hidden = !active;
      if (active) view.classList.add('is-active'); else view.classList.remove('is-active');
    });

    $$('.tab').forEach(function (btn) {
      var on = btn.getAttribute('data-tab') === tab;
      btn.classList.toggle('is-active', on);
      if (on) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
    });

    if (tab === 'map') {
      ensureMap();
      setTimeout(function () { state.map.invalidateSize(); }, 80);
    }

    window.scrollTo(0, state.scroll[tab] || 0);
  }

  /* ---------------- 分享 ---------------- */

  function shareTrip() {
    var data = {
      title: T.meta.title + ' · ' + T.meta.subtitle,
      text: T.meta.intro,
      url: location.href
    };
    if (navigator.share) {
      navigator.share(data).catch(function (err) {
        if (err && err.name === 'AbortError') return;
        copyText(location.href);
      });
    } else {
      copyText(location.href);
    }
  }

  /* ---------------- 滚动动效 / 观察 ---------------- */

  function setupReveal() {
    var els = $$('.reveal');
    if (!('IntersectionObserver' in window)) {
      els.forEach(function (el) { el.classList.add('is-in'); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          io.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.06 });
    els.forEach(function (el) { io.observe(el); });
  }

  function setupDaySpy() {
    if (!('IntersectionObserver' in window)) return;
    var pills = $$('#daystrip .pill');
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        var id = entry.target.id.replace('day-', '');
        pills.forEach(function (p) { p.classList.toggle('is-active', p.getAttribute('data-day') === id); });
      });
    }, { rootMargin: '-45% 0px -50% 0px', threshold: 0 });
    $$('.day').forEach(function (el) { io.observe(el); });
  }

  function setupTopbar() {
    var bar = $('#topbar');
    var onScroll = function () {
      bar.classList.toggle('is-scrolled', window.scrollY > 8);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  function setupSheetDrag() {
    var sheet = $('#sheet');
    var panel = $('.sheet__panel', sheet);
    var body = $('#sheetBody');
    var startY = 0, dy = 0, dragging = false;

    panel.addEventListener('touchstart', function (e) {
      if (body.scrollTop > 0) return;
      startY = e.touches[0].clientY;
      dy = 0;
      dragging = true;
    }, { passive: true });

    panel.addEventListener('touchmove', function (e) {
      if (!dragging) return;
      dy = e.touches[0].clientY - startY;
      if (dy <= 0) { panel.style.transform = ''; return; }
      sheet.classList.add('is-dragging');
      panel.style.transform = 'translateY(' + dy + 'px)';
    }, { passive: true });

    panel.addEventListener('touchend', function () {
      if (!dragging) return;
      dragging = false;
      sheet.classList.remove('is-dragging');
      panel.style.transform = '';
      if (dy > 88) closeSheet();
      dy = 0;
    });
  }

  /* ---------------- 事件绑定 ---------------- */

  function bind() {
    $$('.tab').forEach(function (btn) {
      btn.addEventListener('click', function () { switchTab(btn.getAttribute('data-tab')); });
    });

    $('#btnShare').addEventListener('click', shareTrip);
    document.addEventListener('click', function (e) {
      var share2 = e.target.closest('#btnShare2');
      if (share2) shareTrip();

      var closer = e.target.closest('[data-close]');
      if (closer) {
        if (closer.getAttribute('data-close') === 'sheet') closeSheet();
        if (closer.getAttribute('data-close') === 'lightbox') closeLightbox();
      }
    });

    $('#lbPrev').addEventListener('click', function () { stepLightbox(-1); });
    $('#lbNext').addEventListener('click', function () { stepLightbox(1); });

    $('#btnFit').addEventListener('click', function () {
      state.mapDay = 'all';
      $$('#mapFilters .chip').forEach(function (c) {
        c.classList.toggle('is-active', c.getAttribute('data-mapday') === 'all');
      });
      applyDayFilter('all', true);
      toast('显示全部地点');
    });

    $('#btnSat').addEventListener('click', function () {
      state.satellite = !state.satellite;
      $('#btnSat').classList.toggle('is-on', state.satellite);
      applyTiles();
      toast(state.satellite ? '卫星图' : '标准地图');
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closeSheet(); closeLightbox(); }
      if ($('#lightbox').classList.contains('is-open')) {
        if (e.key === 'ArrowLeft') stepLightbox(-1);
        if (e.key === 'ArrowRight') stepLightbox(1);
      }
    });
  }

  /* ---------------- 启动 ---------------- */

  function start() {
    document.title = T.meta.title + ' · ' + T.meta.subtitle + ' | 旅行日志';

    // 首屏静态文案与数据保持一致
    $('.hero__title').textContent = T.meta.title;
    $('.hero__subtitle').textContent = T.meta.subtitle;
    $('.hero__dates').textContent = T.meta.dates;
    $('.hero__kicker').textContent = T.meta.kicker;
    $('.hero__status').textContent = T.meta.status;
    $('.hero__img').src = T.meta.cover;
    $('.hero__img').alt = T.meta.coverAlt || '';
    $('.intro__text').textContent = T.meta.intro;
    $('.topbar__mark').textContent = T.meta.title;

    renderStats();
    renderDayStrip();
    renderDays();
    renderJournal();
    renderInfo();
    buildMapFilters();

    $('#footCredit').textContent = T.credits.note;

    bind();
    setupReveal();
    setupDaySpy();
    setupTopbar();
    setupSheetDrag();

    // 打开地图标签时再初始化，节省首屏流量
    if (location.hash === '#map') switchTab('map');

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('sw.js').catch(function () { /* 忽略 */ });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
