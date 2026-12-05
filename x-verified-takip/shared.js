// Eklentinin tüm parçalarının (arka plan, sayfa script'i, panel) ortak kullandığı ayarlar ve yardımcılar.
(function (g) {
  'use strict';

  const HOUR = 3600 * 1000;

  const DEFAULT_TARGETS = ['StarkLaunchy', 'EkuboProtocol', 'vesuxyz', '0xvoyageronline'];

  const DEFAULT_SETTINGS = {
    dailyLimit: 150, // günde en fazla takip
    hourlyLimit: 25, // saatte en fazla takip
    minDelaySec: 45, // iki takip arası en az bekleme (sn)
    maxDelaySec: 120, // iki takip arası en fazla bekleme (sn)
    recheckHours: 6, // liste bitince yeni takipçiler için tekrar kontrol aralığı (saat)
    caughtUpStreak: 40, // bitirilmiş hesapta art arda bu kadar "zaten takipte" → yeni takipçi yok
    limitPauseHours: 3, // X takibi reddederse bekleme (saat)
    endIdleSec: 15, // liste taranırken bu kadar sn yeni kişi çıkmazsa liste bitti say, sonraki hesaba geç
  };

  function today() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function nextMidnight() {
    const d = new Date();
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }

  function fmtDur(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h) return `${h} sa ${m} dk`;
    if (m) return `${m} dk ${sec} sn`;
    return `${sec} sn`;
  }

  // "@kullanici", "kullanici", "https://x.com/kullanici" → "kullanici"
  function normalizeHandle(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    s = s.replace(/^https?:\/\/(www\.|mobile\.)?(x|twitter)\.com\//i, '');
    s = s.replace(/^@/, '').split(/[/?#\s]/)[0];
    return /^[A-Za-z0-9_]{1,15}$/.test(s) ? s : '';
  }

  function dedupe(list) {
    const seen = new Set();
    const out = [];
    for (const h of list) {
      const k = h.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        out.push(h);
      }
    }
    return out;
  }

  // Serbest metinden (virgül, boşluk, satır) hesapları çıkarır
  function parseHandles(text) {
    const parts = String(text || '').split(/[\s,;]+/).filter(Boolean);
    const valid = [];
    const invalid = [];
    for (const p of parts) {
      const h = normalizeHandle(p);
      if (h) valid.push(h);
      else invalid.push(p);
    }
    return { valid: dedupe(valid), invalid };
  }

  // Kullanıcı ayarları serbesttir; yalnızca anlamsız değerler (negatif, sayı olmayan) düzeltilir.
  function clampSettings(s) {
    const out = Object.assign({}, DEFAULT_SETTINGS);
    for (const [k, v] of Object.entries(s || {})) {
      const n = Number(v);
      if (k in DEFAULT_SETTINGS && Number.isFinite(n) && n >= 0) out[k] = n;
    }
    out.dailyLimit = Math.max(1, Math.round(out.dailyLimit));
    out.hourlyLimit = Math.max(1, Math.round(out.hourlyLimit));
    out.caughtUpStreak = Math.max(1, Math.round(out.caughtUpStreak));
    out.endIdleSec = Math.max(5, out.endIdleSec); // daha kısası, X yavaş yüklerken listeyi yarıda bırakır
    if (out.maxDelaySec < out.minDelaySec) out.maxDelaySec = out.minDelaySec;
    return out;
  }

  function normConfig(c) {
    c = c || {};
    return {
      targets: Array.isArray(c.targets) ? c.targets.slice() : [],
      settings: clampSettings(c.settings),
    };
  }

  // ---------------------------------------------------------------- profil durumu
  // Her X hesabı profilinin kendine ait ilerlemesi, sayaçları ve beklemesi
  function defaultState() {
    return {
      idx: 0,
      accounts: {},
      day: today(),
      dayCount: 0,
      hourStamps: [],
      total: 0,
      resumeAt: 0,
      resumeReason: '',
      reloadOnResume: false,
      nextFollowAt: 0, // iki takip arası bekleme: bu andan önce takip yapılmaz (sayfa değişse de korunur)
      status: '',
      statusUntil: 0,
    };
  }

  function normState(s) {
    const st = Object.assign(defaultState(), s || {});
    if (st.day !== today()) {
      st.day = today();
      st.dayCount = 0;
    }
    const now = Date.now();
    st.hourStamps = (st.hourStamps || []).filter((t) => now - t < HOUR);
    st.accounts = st.accounts || {};
    return st;
  }

  function normProfile(p) {
    return {
      id: String(p.id),
      handle: normalizeHandle(p.handle) || String(p.handle || ''),
      config: normConfig(p.config),
      state: normState(p.state),
    };
  }

  function normProfiles(raw) {
    raw = raw || {};
    const items = {};
    const order = [];
    for (const id of Array.isArray(raw.order) ? raw.order : []) {
      const p = raw.items && raw.items[id];
      if (p && !items[id]) {
        items[id] = normProfile(p);
        order.push(id);
      }
    }
    let activeId = raw.activeId && items[raw.activeId] ? raw.activeId : order[0] || null;
    return { activeId, order, items };
  }

  // Motor: hangi sekmede çalıştığı ve açık/kapalı durumu (tüm profiller için tek)
  function defaultEngine() {
    return { running: false, workerTabId: null, workerWindowId: null, lastBeat: 0 };
  }

  function newProfileId() {
    return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  // Seçili profilin ayarlarını ve durumunu, motor bilgisiyle birleştirerek döndürür.
  async function getAll() {
    const o = await chrome.storage.local.get(['profiles', 'engine']);
    const profiles = normProfiles(o.profiles);
    const engine = Object.assign(defaultEngine(), o.engine || {});
    const active = profiles.activeId ? profiles.items[profiles.activeId] : null;
    const config = active ? active.config : normConfig(null);
    const runtime = Object.assign({}, active ? active.state : defaultState(), engine, {
      profileId: active ? active.id : null,
      profileHandle: active ? active.handle : '',
    });
    return { profiles, engine, active, config, runtime };
  }

  g.VFT = {
    HOUR,
    DEFAULT_TARGETS,
    DEFAULT_SETTINGS,
    today,
    nextMidnight,
    fmtDur,
    normalizeHandle,
    parseHandles,
    dedupe,
    clampSettings,
    normConfig,
    defaultState,
    normState,
    normProfiles,
    defaultEngine,
    newProfileId,
    getAll,
  };
})(typeof self !== 'undefined' ? self : globalThis);
