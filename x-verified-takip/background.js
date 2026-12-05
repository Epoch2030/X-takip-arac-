// Arka plan: tüm durumu tek elden yazar, çalışma penceresini açık ve canlı tutar.
importScripts('shared.js');
const V = self.VFT;

const STALE_MS = 5 * 60 * 1000;

// Tüm durum yazımları sırayla yapılır (yarış durumlarını önler)
let chain = Promise.resolve();
function serial(fn) {
  const run = chain.then(fn);
  chain = run.catch((e) => console.error('[VFT]', e));
  return run;
}

const stamp = () => new Date().toLocaleString('tr-TR');
const targetUrl = (t) => `https://x.com/${t}/verified_followers`;
const acct = (st, name) => (st.accounts[name] ||= { completedOnce: false, followed: 0, lastDone: 0 });

async function loadRaw() {
  const o = await chrome.storage.local.get(['profiles', 'engine']);
  return { profiles: V.normProfiles(o.profiles), engine: Object.assign(V.defaultEngine(), o.engine || {}) };
}
async function saveProfiles(profiles) {
  await chrome.storage.local.set({ profiles });
}
async function saveEngine(engine) {
  await chrome.storage.local.set({ engine });
}

async function pushLog(msg, handle) {
  const { logs = [] } = await chrome.storage.local.get('logs');
  logs.push(`[${stamp()}]${handle ? ' [@' + handle + ']' : ''} ${msg}`);
  if (logs.length > 500) logs.splice(0, logs.length - 500);
  await chrome.storage.local.set({ logs });
}

function setupAlarm() {
  chrome.alarms.create('vft-tick', { periodInMinutes: 1 });
}

// ------------------------------------------------------------ kurulum / v1 verisini taşıma
chrome.runtime.onInstalled.addListener(() => {
  setupAlarm();
  serial(migrateV1);
  // Eklenti güncellenince açık çalışma sekmesindeki eski betik ölür; sekmeyi yeni kodla yeniden yükle
  serial(() => ensureWorker(false, 'Eklenti güncellendi, çalışma sekmesi yeni sürümle yeniden yüklendi.'));
  updateBadge();
});

async function migrateV1() {
  const o = await chrome.storage.local.get(['profiles', 'config', 'runtime']);
  if (o.profiles || (!o.config && !o.runtime)) return;
  const oldCfg = V.normConfig(o.config || { targets: V.DEFAULT_TARGETS });
  if (!o.config) oldCfg.targets = V.DEFAULT_TARGETS.slice();
  const rt = o.runtime || {};
  const STATE_KEYS = Object.keys(V.defaultState());
  const profiles = { activeId: null, order: [], items: {} };
  const add = (handle, snap) => {
    const h = V.normalizeHandle(handle);
    if (!h || profiles.order.some((id) => profiles.items[id].handle.toLowerCase() === h.toLowerCase())) return;
    const st = {};
    for (const k of STATE_KEYS) if (snap && k in snap) st[k] = snap[k];
    const id = V.newProfileId() + profiles.order.length;
    profiles.items[id] = { id, handle: h, config: JSON.parse(JSON.stringify(oldCfg)), state: st };
    profiles.order.push(id);
  };
  add(rt.xAccountHandle, rt);
  for (const snap of Object.values(rt.perAccount || {})) add(snap.handle, snap);
  profiles.activeId = profiles.order[0] || null;
  await chrome.storage.local.set({ profiles, engine: V.defaultEngine() });
  await chrome.storage.local.remove(['config', 'runtime']);
  await pushLog(
    profiles.order.length
      ? `Profil sistemine geçildi. Taşınan profiller: ${profiles.order.map((id) => '@' + profiles.items[id].handle).join(', ')}`
      : 'Profil sistemine geçildi. Başlamak için X hesabını ekle.'
  );
}

chrome.runtime.onStartup.addListener(() => {
  setupAlarm();
  serial(() => ensureWorker(false));
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'vft-tick') serial(() => ensureWorker(false));
});

chrome.tabs.onRemoved.addListener((tabId) => {
  serial(async () => {
    const { engine } = await loadRaw();
    if (engine.workerTabId !== tabId) return;
    engine.workerTabId = null;
    engine.workerWindowId = null;
    await saveEngine(engine);
    if (engine.running) await pushLog('Çalışma penceresi kapandı. Çalışma devam ediyor; 1 dk içinde yeniden açılacak. Tamamen durdurmak için "Durdur"a bas.');
  });
});

// Çalışma penceresi yoksa açar; uyutulmuş/takılmış sekmeyi yeniden yükler.
// reload: sekme sağlam görünse de yeniden yükle (true ya da kayda yazılacak açıklama).
async function ensureWorker(focus, reload) {
  const { profiles, engine } = await loadRaw();
  const p = profiles.activeId ? profiles.items[profiles.activeId] : null;
  if (!engine.running || !p) return;
  const targets = p.config.targets;
  const url = targets.length ? targetUrl(targets[Math.min(p.state.idx, targets.length - 1)]) : 'https://x.com/home';

  let tab = null;
  if (engine.workerTabId != null) {
    try {
      tab = await chrome.tabs.get(engine.workerTabId);
    } catch {
      tab = null;
    }
  }

  if (!tab) {
    const win = await chrome.windows.create({ url, focused: !!focus, width: 560, height: 900 });
    const t = win.tabs && win.tabs[0];
    engine.workerTabId = t ? t.id : null;
    engine.workerWindowId = win.id;
    engine.lastBeat = Date.now();
    await saveEngine(engine);
    if (t) {
      try {
        await chrome.tabs.update(t.id, { autoDiscardable: false });
      } catch {}
    }
    await pushLog('Çalışma penceresi açıldı.');
    return;
  }

  if (focus) {
    try {
      await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' });
    } catch {}
  }

  const stale = Date.now() - (engine.lastBeat || 0) > STALE_MS;
  if (reload || tab.discarded || stale) {
    engine.lastBeat = Date.now();
    await saveEngine(engine);
    await chrome.tabs.update(tab.id, { url });
    const note = tab.discarded
      ? 'Sekme Chrome tarafından uyutulmuştu, yeniden yüklendi.'
      : stale
        ? 'Çalışma sekmesinden 5 dk haber alınamadı, yeniden yüklendi.'
        : typeof reload === 'string'
          ? reload
          : '';
    if (note) await pushLog(note);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  if (msg.type === 'whoami') {
    sendResponse(sender.tab ? sender.tab.id : null);
    return false;
  }
  serial(() => handle(msg, sender)).then(
    (r) => sendResponse(r === undefined ? { ok: true } : r),
    (e) => sendResponse({ error: String(e && e.message ? e.message : e) })
  );
  return true;
});

const WORKER_ONLY = new Set(['beat', 'status', 'log', 'followed', 'accountDone', 'pause', 'resumed']);

function cleanNums(obj) {
  const out = {};
  for (const k of Object.keys(V.DEFAULT_SETTINGS)) {
    const raw = obj && obj[k];
    if (raw === '' || raw == null) continue;
    const v = Number(raw);
    if (Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
}

async function handle(msg, sender) {
  const { profiles, engine } = await loadRaw();
  const active = profiles.activeId ? profiles.items[profiles.activeId] : null;

  // Sayfa script'inden gelen olaylar yalnızca çalışma sekmesinden kabul edilir
  // ve gönderildiği profile işlenir (arada profil değişmiş olsa bile).
  if (WORKER_ONLY.has(msg.type)) {
    if (!sender.tab || sender.tab.id !== engine.workerTabId) return { ignored: true };
    engine.lastBeat = Date.now();
    await saveEngine(engine);
    const p = msg.profileId ? profiles.items[msg.profileId] : active;
    if (!p) return { ignored: true };
    return workerEvent(msg, profiles, p);
  }

  switch (msg.type) {
    // ---------------- profiller ----------------
    case 'addProfile': {
      const h = V.normalizeHandle(msg.handle);
      if (!h) return { error: 'Geçerli bir X kullanıcı adı yaz.' };
      if (profiles.order.some((id) => profiles.items[id].handle.toLowerCase() === h.toLowerCase()))
        return { error: `@${h} zaten ekli.` };
      let config;
      const src = msg.copyFrom;
      if (src && profiles.items[src]) config = JSON.parse(JSON.stringify(profiles.items[src].config));
      else if (src === 'defaults') config = { targets: V.DEFAULT_TARGETS.slice(), settings: { ...V.DEFAULT_SETTINGS } };
      else config = { targets: [], settings: { ...V.DEFAULT_SETTINGS } };
      const id = V.newProfileId();
      profiles.items[id] = { id, handle: h, config, state: V.defaultState() };
      profiles.order.push(id);
      profiles.activeId = id;
      await saveProfiles(profiles);
      await pushLog('Profil eklendi ve seçildi.', h);
      return { ok: true, id };
    }
    case 'removeProfile': {
      const p = profiles.items[msg.id];
      if (!p) return { error: 'Profil bulunamadı.' };
      delete profiles.items[msg.id];
      profiles.order = profiles.order.filter((x) => x !== msg.id);
      if (profiles.activeId === msg.id) profiles.activeId = profiles.order[0] || null;
      await saveProfiles(profiles);
      await pushLog('Profil kaldırıldı.', p.handle);
      if (!profiles.activeId && engine.running) {
        engine.running = false;
        await saveEngine(engine);
        await pushLog('Hiç profil kalmadığı için durduruldu.');
      }
      return { ok: true };
    }
    case 'selectProfile': {
      if (!profiles.items[msg.id]) return { error: 'Profil bulunamadı.' };
      if (profiles.activeId === msg.id) return { ok: true };
      profiles.activeId = msg.id;
      await saveProfiles(profiles);
      await pushLog('Profil seçildi.', profiles.items[msg.id].handle);
      return { ok: true };
    }
    case 'moveProfile': {
      const i = profiles.order.indexOf(msg.id);
      const j = i + (msg.dir < 0 ? -1 : 1);
      if (i < 0 || j < 0 || j >= profiles.order.length) return { ok: true };
      [profiles.order[i], profiles.order[j]] = [profiles.order[j], profiles.order[i]];
      await saveProfiles(profiles);
      return { ok: true };
    }

    // ---------------- motor ----------------
    case 'start': {
      if (!active) return { error: 'Önce bir X hesabı (profil) ekle ve seç.' };
      if (!active.config.targets.length) return { error: `@${active.handle} için takip edilecek hesap listesi boş.` };
      engine.running = true;
      engine.lastBeat = Date.now();
      if (active.state.idx >= active.config.targets.length) active.state.idx = 0;
      await saveProfiles(profiles);
      await saveEngine(engine);
      await pushLog('▶ Başlatıldı.', active.handle);
      await ensureWorker(true, true); // pencere açık kaldıysa da taze sayfayla başla
      return { ok: true };
    }
    case 'stop': {
      engine.running = false;
      await saveEngine(engine);
      if (active) {
        active.state.status = 'Durduruldu.';
        active.state.statusUntil = 0;
        await saveProfiles(profiles);
      }
      await pushLog('■ Durduruldu.', active && active.handle);
      return { ok: true };
    }
    case 'showWorker': {
      if (engine.workerWindowId != null) {
        try {
          await chrome.windows.update(engine.workerWindowId, { focused: true, state: 'normal' });
          return { ok: true };
        } catch {}
      }
      return { error: 'Çalışma penceresi açık değil.' };
    }

    // ---------------- seçili profilin ayarları ----------------
    case 'setConfig': {
      if (!active) return { error: 'Önce bir profil seç.' };
      const incoming = msg.config || {};
      const targets = V.dedupe((incoming.targets || []).map(V.normalizeHandle).filter(Boolean));
      const settings = V.clampSettings(Object.assign({}, active.config.settings, cleanNums(incoming.settings)));
      const listChanged = targets.join('\n').toLowerCase() !== active.config.targets.join('\n').toLowerCase();
      active.config = { targets, settings };
      // Bekleme ayarı düşürüldüyse önceden kalan uzun beklemeyi yeni üst sınıra kırp
      const maxNext = Date.now() + settings.maxDelaySec * 1000;
      if (active.state.nextFollowAt > maxNext) active.state.nextFollowAt = maxNext;
      if (listChanged) {
        active.state.idx = 0; // liste değişince en öncelikli hesaptan yeniden başla
        await pushLog(`Takip listesi güncellendi (${targets.length} hesap): ${targets.map((t) => '@' + t).join(', ') || '—'}`, active.handle);
      } else {
        await pushLog('Ayarlar kaydedildi.', active.handle);
      }
      await saveProfiles(profiles);
      if (listChanged && !targets.length && engine.running) {
        engine.running = false;
        await saveEngine(engine);
        await pushLog('Takip listesi boş olduğu için durduruldu.', active.handle);
      }
      return { ok: true };
    }
    case 'resetProgress': {
      if (!active) return { error: 'Önce bir profil seç.' };
      Object.assign(active.state, { idx: 0, accounts: {}, resumeAt: 0, resumeReason: '', reloadOnResume: false });
      await saveProfiles(profiles);
      await pushLog('İlerleme sıfırlandı (takip edilenler listesi korunur).', active.handle);
      return { ok: true };
    }
    case 'skipAccount': {
      // Panelden "Sonraki hesap": işlenen hesabı bitmiş saymadan atla
      if (!active) return { error: 'Önce bir profil seç.' };
      if (!engine.running) return { error: 'Eklenti çalışmıyor.' };
      const st = active.state;
      const targets = active.config.targets;
      const cur = targets[st.idx];
      if (!cur) return { error: 'Şu an işlenen bir hesap yok.' };
      // Panel eski hesabı gösteriyorsa (çift tıklama vb.) ikinci kez atlama
      if (msg.target && cur.toLowerCase() !== String(msg.target).toLowerCase()) return { ok: true, already: true };
      st.idx++;
      const next = targets[st.idx] || '';
      await saveProfiles(profiles);
      await pushLog(
        next ? `⏭ @${cur} elle atlandı, @${next} hesabına geçiliyor.` : `⏭ @${cur} elle atlandı (listedeki son hesaptı, tur bitiyor).`,
        active.handle
      );
      return { ok: true, skipped: cur, next };
    }
    case 'resumeNow': {
      if (!active || !(active.state.resumeAt > Date.now())) return { error: 'Şu an bekleme yok.' };
      active.state.resumeAt = Date.now();
      active.state.reloadOnResume = true;
      await saveProfiles(profiles);
      await pushLog('Bekleme elle sonlandırıldı.', active.handle);
      return { ok: true };
    }
    case 'clearLog': {
      await chrome.storage.local.set({ logs: [] });
      return { ok: true };
    }
  }
  return { error: 'bilinmeyen mesaj' };
}

// Çalışma sekmesinden gelen olaylar, ait oldukları profile işlenir.
async function workerEvent(msg, profiles, p) {
  const st = p.state;
  switch (msg.type) {
    case 'beat':
      return { ok: true };
    case 'status': {
      st.status = String(msg.text || '');
      st.statusUntil = Number(msg.until) || 0;
      await saveProfiles(profiles);
      return { ok: true };
    }
    case 'log': {
      await pushLog(String(msg.msg || ''), p.handle);
      return { ok: true };
    }
    case 'followed': {
      st.dayCount++;
      st.total++;
      st.hourStamps.push(Date.now());
      st.nextFollowAt = Number(msg.nextAt) || 0;
      acct(st, msg.src).followed++;
      await saveProfiles(profiles);
      const { followed = [] } = await chrome.storage.local.get('followed');
      followed.push({ h: msg.handle, src: msg.src, acc: p.handle, t: new Date().toISOString() });
      await chrome.storage.local.set({ followed });
      await pushLog(`✓ @${msg.handle} takip edildi (kaynak: @${msg.src})`, p.handle);
      return { ok: true };
    }
    case 'accountDone': {
      const cur = p.config.targets[st.idx];
      if (cur && cur.toLowerCase() === String(msg.target).toLowerCase()) {
        const a = acct(st, cur);
        a.completedOnce = true;
        a.lastDone = Date.now();
        st.idx++;
      }
      await saveProfiles(profiles);
      if (msg.note) await pushLog(msg.note, p.handle);
      return { ok: true };
    }
    case 'pause': {
      st.resumeAt = Number(msg.until) || Date.now();
      st.resumeReason = String(msg.reason || 'Bekleniyor');
      st.reloadOnResume = !!msg.reload;
      if (msg.resetTop) st.idx = 0;
      await saveProfiles(profiles);
      await pushLog(`⏸ ${st.resumeReason}. ${new Date(st.resumeAt).toLocaleString('tr-TR')} itibarıyla devam edilecek.`, p.handle);
      return { ok: true };
    }
    case 'resumed': {
      st.resumeAt = 0;
      st.resumeReason = '';
      st.reloadOnResume = false;
      await saveProfiles(profiles);
      await pushLog('▶ Bekleme bitti, devam ediliyor.', p.handle);
      return { ok: true };
    }
  }
  return { error: 'bilinmeyen olay' };
}

// Simgedeki rozet: seçili profilin bugünkü takip sayısı (mavi = çalışıyor, turuncu = beklemede/uyarı)
let badgeTimer = null;
function updateBadge() {
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(async () => {
    const { runtime: rt, active } = await V.getAll();
    if (!rt.running || !active) {
      await chrome.action.setBadgeText({ text: '' });
      return;
    }
    const paused = rt.resumeAt > Date.now() || /^⚠/.test(rt.status || '');
    await chrome.action.setBadgeBackgroundColor({ color: paused ? '#f59e0b' : '#1d9bf0' });
    await chrome.action.setBadgeText({ text: String(rt.dayCount) });
  }, 300);
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && (ch.profiles || ch.engine)) updateBadge();
});
