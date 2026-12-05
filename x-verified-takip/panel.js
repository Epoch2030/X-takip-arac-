(function () {
  'use strict';
  const V = self.VFT;
  const $ = (id) => document.getElementById(id);
  const SETTING_KEYS = ['dailyLimit', 'hourlyLimit', 'minDelaySec', 'maxDelaySec', 'recheckHours', 'limitPauseHours', 'caughtUpStreak', 'endIdleSec'];

  let data = null; // { profiles, engine, active, config, runtime }
  let filledFor = null; // ayar kutularının hangi profil için dolduğu
  let msgTimer = null;

  async function send(m) {
    try {
      return await chrome.runtime.sendMessage(m);
    } catch (e) {
      return { error: String(e) };
    }
  }

  function flash(text) {
    $('msg').textContent = text;
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => ($('msg').textContent = ''), 6000);
  }

  async function refresh() {
    data = await V.getAll();
    const { logs = [] } = await chrome.storage.local.get('logs');
    render(logs);
  }

  // ------------------------------------------------------------------ çizim
  function render(logs) {
    const { profiles, active, config: cfg, runtime: rt } = data;

    // Profil seçici
    // Menü açıkken kapanmasın diye yalnızca içerik değiştiğinde yeniden çiz
    const sel = $('profileSel');
    const sig = JSON.stringify([profiles.order.map((id) => profiles.items[id].handle), profiles.activeId, rt.running]);
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.textContent = '';
      for (const id of profiles.order) {
        const p = profiles.items[id];
        const o = document.createElement('option');
        o.value = id;
        o.textContent = '@' + p.handle + (rt.running && id === profiles.activeId ? '  — çalışıyor' : '');
        sel.append(o);
      }
      if (!profiles.order.length) {
        const o = document.createElement('option');
        o.textContent = 'Hesap yok';
        o.value = '';
        sel.append(o);
      }
      sel.value = profiles.activeId || '';
    }
    sel.disabled = !profiles.order.length;
    $('removeProfileBtn').disabled = !active;

    $('noProfile').hidden = !!active;
    $('profileBody').hidden = !active;
    if (!profiles.order.length && $('addForm').hidden) openAddForm();

    const st = $('state');
    const paused = rt.running && rt.resumeAt > Date.now();
    st.textContent = !rt.running ? 'Durdu' : paused ? 'Beklemede' : 'Çalışıyor';
    st.className = 'pill' + (!rt.running ? '' : paused ? ' wait' : ' run');

    renderLog(logs);
    if (!active) return;

    $('startBtn').disabled = rt.running || !cfg.targets.length;
    $('stopBtn').disabled = !rt.running;
    $('showBtn').disabled = !rt.running;

    $('sToday').textContent = `${rt.dayCount}/${cfg.settings.dailyLimit}`;
    $('sHour').textContent = `${rt.hourStamps.length}/${cfg.settings.hourlyLimit}`;
    $('sTotal').textContent = rt.total;
    $('listTitle').textContent = `@${active.handle} takip listesi`;
    $('settingsTitle').textContent = `Ayarlar (@${active.handle})`;
    renderStatus();

    // Takip listesi
    const ol = $('accounts');
    ol.textContent = '';
    cfg.targets.forEach((t, i) => {
      const a = rt.accounts[t] || {};
      const li = document.createElement('li');
      if (rt.running && i === rt.idx) li.className = 'current';

      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = i + 1;

      const h = document.createElement('span');
      h.className = 'handle';
      const link = document.createElement('a');
      link.href = `https://x.com/${t}/verified_followers`;
      link.target = '_blank';
      link.textContent = '@' + t;
      h.append(link);

      const meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = `${a.followed || 0} takip`;
      if (a.completedOnce) {
        const d = document.createElement('span');
        d.className = 'done';
        d.textContent = ' ✔';
        d.title = 'Liste en az bir kez bitirildi';
        meta.append(d);
      }

      li.append(
        num,
        h,
        meta,
        iconBtn('↑', 'Yukarı taşı', i === 0, () => move(i, -1)),
        iconBtn('↓', 'Aşağı taşı', i === cfg.targets.length - 1, () => move(i, 1)),
        iconBtn('✕', 'Kaldır', false, () => removeAt(i))
      );
      ol.append(li);
    });
    $('emptyAccounts').style.display = cfg.targets.length ? 'none' : '';
    $('clearAccounts').disabled = !cfg.targets.length;

    if (filledFor !== active.id) {
      for (const k of SETTING_KEYS) $(k).value = cfg.settings[k];
      filledFor = active.id;
    }
  }

  function renderLog(logs) {
    $('log').textContent = logs.slice(-80).reverse().join('\n') || 'Henüz kayıt yok.';
  }

  function renderStatus() {
    if (!data || !data.active) return;
    const { runtime: rt, config: cfg } = data;
    const now = Date.now();
    $('resumeBtn').style.display = rt.running && rt.resumeAt > now ? '' : 'none';
    const cur = rt.running ? cfg.targets[rt.idx] : '';
    $('skipBtn').style.display = cur ? '' : 'none';
    if (cur) {
      const next = cfg.targets[rt.idx + 1];
      $('skipBtn').title = next
        ? `@${cur} hesabını atla, @${next} hesabına geç`
        : `@${cur} listedeki son hesap: atlarsan tur biter, ${cfg.settings.recheckHours} saat sonra baştan kontrol edilir`;
    }
    let t = '';
    if (rt.running) {
      if (rt.resumeAt > now && !/^⚠/.test(rt.status || '')) t = `⏸ ${rt.resumeReason} — ${V.fmtDur(rt.resumeAt - now)} sonra devam`;
      else {
        t = rt.status || 'Başlıyor…';
        if (rt.statusUntil > now) t += ` (${V.fmtDur(rt.statusUntil - now)})`;
      }
    } else if (!cfg.targets.length) {
      t = 'Başlatmak için takip listesine en az bir hesap ekle.';
    }
    $('status').textContent = t;
    $('status').className = 'status' + (/^⚠/.test(t) ? ' warn' : '');
  }

  function iconBtn(text, title, disabled, onClick) {
    const b = document.createElement('button');
    b.className = 'icon';
    b.textContent = text;
    b.title = title;
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
  }

  // ------------------------------------------------------------------ profiller
  function openAddForm() {
    const cf = $('copyFrom');
    cf.textContent = '';
    const opts = [
      ['', 'Boş liste ile başla'],
      ['defaults', 'Varsayılan 4 hesapla başla'],
    ];
    for (const id of data.profiles.order) opts.push([id, `@${data.profiles.items[id].handle} profilini kopyala`]);
    for (const [v, label] of opts) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label;
      cf.append(o);
    }
    $('addForm').hidden = false;
    $('newHandle').value = '';
    $('newHandle').focus();
  }

  async function addProfile() {
    const r = await send({ type: 'addProfile', handle: $('newHandle').value, copyFrom: $('copyFrom').value });
    if (r && r.error) return flash(r.error);
    $('addForm').hidden = true;
    filledFor = null;
    await refresh();
    flash(`@${data.active.handle} eklendi ve seçildi.`);
  }

  // ------------------------------------------------------------------ takip listesi
  async function saveTargets(targets) {
    const r = await send({ type: 'setConfig', config: { targets, settings: data.config.settings } });
    if (r && r.error) flash(r.error);
    await refresh();
  }

  function move(i, d) {
    const list = data.config.targets.slice();
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    saveTargets(list);
  }

  function removeAt(i) {
    const list = data.config.targets.slice();
    list.splice(i, 1);
    saveTargets(list);
  }

  async function addFromInput() {
    const { valid, invalid } = V.parseHandles($('addInput').value);
    if (!valid.length) {
      flash(invalid.length ? `Geçersiz: ${invalid.join(', ')}` : 'Bir kullanıcı adı yaz.');
      return;
    }
    const existing = new Set(data.config.targets.map((t) => t.toLowerCase()));
    const added = valid.filter((h) => !existing.has(h.toLowerCase()));
    if (!added.length) {
      flash('Bu hesap(lar) zaten listede.');
      return;
    }
    $('addInput').value = '';
    await saveTargets(data.config.targets.concat(added));
    flash(`Eklendi: ${added.map((h) => '@' + h).join(', ')}${invalid.length ? ` · Geçersiz: ${invalid.join(', ')}` : ''}`);
  }

  // ------------------------------------------------------------------ olaylar
  $('profileSel').addEventListener('change', async (e) => {
    if (!e.target.value) return;
    const r = await send({ type: 'selectProfile', id: e.target.value });
    if (r && r.error) flash(r.error);
    filledFor = null;
    refresh();
  });
  $('addProfileBtn').addEventListener('click', () => ($('addForm').hidden ? openAddForm() : ($('addForm').hidden = true)));
  $('addProfileCancel').addEventListener('click', () => ($('addForm').hidden = true));
  $('addProfileOk').addEventListener('click', addProfile);
  $('newHandle').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addProfile();
  });
  $('removeProfileBtn').addEventListener('click', async () => {
    const p = data.active;
    if (!p) return;
    if (!confirm(`@${p.handle} profili kaldırılsın mı? Bu hesabın takip listesi, ayarları ve ilerlemesi silinir.`)) return;
    const r = await send({ type: 'removeProfile', id: p.id });
    if (r && r.error) flash(r.error);
    filledFor = null;
    refresh();
  });

  $('startBtn').addEventListener('click', async () => {
    const r = await send({ type: 'start' });
    if (r && r.error) flash(r.error);
    refresh();
  });
  $('stopBtn').addEventListener('click', async () => {
    await send({ type: 'stop' });
    refresh();
  });
  $('showBtn').addEventListener('click', async () => {
    const r = await send({ type: 'showWorker' });
    if (r && r.error) flash(r.error);
  });
  $('skipBtn').addEventListener('click', async () => {
    if (!data || !data.active) return;
    const cur = data.config.targets[data.runtime.idx];
    if (!cur) return flash('Şu an işlenen bir hesap yok.');
    const btn = $('skipBtn');
    btn.disabled = true;
    const r = await send({ type: 'skipAccount', target: cur });
    btn.disabled = false;
    if (r && r.error) flash(r.error);
    else if (r && r.skipped)
      flash(
        r.next
          ? `⏭ @${r.skipped} atlandı, @${r.next} hesabına geçiliyor.`
          : `⏭ @${r.skipped} atlandı. Listenin sonuydu; tur bitti, ${data.config.settings.recheckHours} saat sonra baştan kontrol edilecek.`
      );
    refresh();
  });
  $('resumeBtn').addEventListener('click', async () => {
    const r = await send({ type: 'resumeNow' });
    if (r && r.error) flash(r.error);
    refresh();
  });

  $('addBtn').addEventListener('click', addFromInput);
  $('addInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addFromInput();
  });
  $('clearAccounts').addEventListener('click', () => {
    if (confirm(`@${data.active.handle} takip listesindeki tüm hesaplar kaldırılsın mı?`)) saveTargets([]);
  });
  $('restoreDefaults').addEventListener('click', async () => {
    const existing = new Set(data.config.targets.map((t) => t.toLowerCase()));
    const missing = V.DEFAULT_TARGETS.filter((t) => !existing.has(t.toLowerCase()));
    if (!missing.length) return flash('Varsayılan hesapların hepsi zaten listede.');
    await saveTargets(data.config.targets.concat(missing));
  });

  $('saveSettings').addEventListener('click', async () => {
    const settings = Object.assign({}, data.config.settings);
    const bad = [];
    for (const k of SETTING_KEYS) {
      const raw = String($(k).value).trim().replace(',', '.');
      const v = Number(raw);
      if (raw !== '' && Number.isFinite(v) && v >= 0) settings[k] = v;
      else bad.push(k);
    }
    const r = await send({ type: 'setConfig', config: { targets: data.config.targets, settings } });
    if (r && r.error) return flash(r.error);
    filledFor = null;
    await refresh();
    const notes = [];
    if (bad.length) notes.push('Geçersiz alanlar eski değerinde bırakıldı');
    if (settings.maxDelaySec < settings.minDelaySec) notes.push('Max bekleme, min beklemeden küçük olamaz; min değerine eşitlendi');
    flash(`@${data.active.handle} ayarları kaydedildi.` + (notes.length ? ' ' + notes.join('. ') + '.' : ''));
  });

  $('csvBtn').addEventListener('click', async () => {
    const { followed = [] } = await chrome.storage.local.get('followed');
    if (!followed.length) return flash('Henüz kimse takip edilmedi.');
    const csv =
      '﻿takip_eden_hesap,takip_edilen,kaynak,tarih\n' + followed.map((r) => `${r.acc || ''},${r.h},${r.src},${r.t}`).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `verified-takip-${V.today()}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });
  $('resetBtn').addEventListener('click', async () => {
    if (!data.active) return flash('Önce bir profil seç.');
    if (!confirm(`@${data.active.handle} ilerlemesi sıfırlansın mı? Liste en baştan taranır (takip edilenler etkilenmez).`)) return;
    const r = await send({ type: 'resetProgress' });
    if (r && r.error) flash(r.error);
    refresh();
  });
  $('clearLog').addEventListener('click', async () => {
    await send({ type: 'clearLog' });
    refresh();
  });
  $('openFull').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });

  let refreshTimer = null;
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 250);
  });
  setInterval(renderStatus, 1000);
  refresh();
})();
