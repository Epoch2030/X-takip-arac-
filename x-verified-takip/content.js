// X sayfasında çalışır. Yalnızca eklentinin açtığı "çalışma sekmesi"nde iş yapar.
(function () {
  'use strict';
  const V = self.VFT;
  if (!V || !chrome.runtime || !chrome.runtime.id) return;

  const HOUR = V.HOUR;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (a, b) => a + Math.random() * (b - a);

  let myTabId = null;
  let loopActive = false;
  let page = null;
  let dead = false;
  let curProfileId = null; // olayların hangi profile yazılacağı

  async function send(msg) {
    try {
      return await chrome.runtime.sendMessage(Object.assign({ profileId: curProfileId }, msg));
    } catch (e) {
      if (/context invalidated/i.test(String(e))) dead = true;
      return null;
    }
  }

  // ---------------------------------------------------------------- gezinme
  const targetPath = (t) => `/${t}/verified_followers`;
  const onPath = (t) => location.pathname.replace(/\/$/, '').toLowerCase() === targetPath(t).toLowerCase();
  function goTo(t) {
    if (!t) {
      if (location.pathname !== '/home') location.assign(`${location.origin}/home`);
      return;
    }
    if (onPath(t)) location.reload();
    else location.assign(`${location.origin}${targetPath(t)}`);
  }

  // ---------------------------------------------------------------- giriş yapılan X hesabı
  function readTwid() {
    const m = document.cookie.match(/(?:^|;\s*)twid=([^;]+)/);
    if (!m) return '';
    try {
      return decodeURIComponent(m[1]).replace(/^"|"$/g, '');
    } catch {
      return m[1];
    }
  }
  const pageTwid = readTwid(); // sayfa yüklendiğindeki hesap

  // Sol menüdeki profil bağlantısından giriş yapılan hesabın adı ('' = algılanamadı)
  function loggedInHandle() {
    const a = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    return a ? (a.getAttribute('href') || '').split('/')[1] || '' : '';
  }

  // Seçili profil ile X'te açık hesap uyuşmuyor mu? (algılanamazsa uyuşuyor sayılır)
  function mismatch(profileHandle) {
    const me = loggedInHandle();
    if (!me || !profileHandle) return '';
    return me.toLowerCase() === profileHandle.toLowerCase() ? '' : me;
  }

  // ---------------------------------------------------------------- bilgi şeridi
  let banner = null;
  function setBanner(text, warn) {
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'vft-banner';
      banner.style.cssText =
        'position:fixed;top:8px;right:8px;z-index:2147483647;max-width:320px;background:#15181c;color:#e7e9ea;' +
        'border:1px solid #1d9bf0;border-radius:10px;padding:8px 10px;font:12px/1.4 system-ui,sans-serif;' +
        'box-shadow:0 4px 16px rgba(0,0,0,.5);pointer-events:none;';
      document.documentElement.appendChild(banner);
    }
    banner.style.borderColor = warn ? '#f59e0b' : '#1d9bf0';
    banner.textContent = '';
    const a = document.createElement('div');
    a.style.fontWeight = '600';
    a.textContent = `🟢 X Verified Takip çalışıyor${bannerProfile ? ' · profil @' + bannerProfile : ''}`;
    const b = document.createElement('div');
    b.style.cssText = `color:${warn ? '#fbbf24' : '#1d9bf0'};margin-top:2px;`;
    b.textContent = text;
    const c = document.createElement('div');
    c.style.cssText = 'color:#8b98a5;margin-top:4px;font-size:11px;';
    c.textContent = 'Bu pencereyi simge durumuna küçültme. X\'te gezinmek için başka pencere kullan.';
    banner.append(a, b, c);
  }
  let bannerProfile = '';
  function removeBanner() {
    if (banner) {
      banner.remove();
      banner = null;
    }
  }

  let sentKey = '';
  async function status(text, until = 0) {
    const warn = /^⚠/.test(text);
    setBanner(until ? `${text} (${V.fmtDur(until - Date.now())})` : text, warn);
    const key = `${curProfileId}|${text}|${until}`;
    if (key !== sentKey) {
      sentKey = key;
      await send({ type: 'status', text, until });
    }
  }

  let lastBeat = 0;
  async function beat() {
    if (Date.now() - lastBeat > 60000) {
      lastBeat = Date.now();
      await send({ type: 'beat' });
    }
  }

  async function amWorker() {
    const { runtime } = await V.getAll();
    return runtime.running && runtime.workerTabId === myTabId;
  }

  // Tıklamadan önce: hâlâ çalışma sekmesi miyiz, profil ve işlenen hesap aynı mı, X'te doğru hesap mı açık?
  async function safeToAct(target) {
    const { config, runtime } = await V.getAll();
    if (!runtime.running || runtime.workerTabId !== myTabId) return false;
    if (runtime.profileId !== curProfileId) return false;
    // Bu arada "Sonraki hesap"a basıldıysa eski hesabın listesinde takip yapma
    if (target && String(config.targets[runtime.idx] || '').toLowerCase() !== target.toLowerCase()) return false;
    if (pageTwid && readTwid() && readTwid() !== pageTwid) return false;
    return !mismatch(runtime.profileHandle);
  }

  // ---------------------------------------------------------------- liste işleme
  function newPage(target, rt) {
    const now = Date.now();
    return {
      key: `${rt.profileId}|${target}`,
      target,
      seen: new Set(),
      noProgress: 0, // art arda kaç kaydırmada listede yeni kimse çıkmadı
      streak: 0,
      fails: 0,
      retries: 0,
      startedAt: now,
      lastProgressAt: now, // listede en son yeni birinin görüldüğü an
      lastStepAt: now,
      completedOnce: !!(rt.accounts[target] && rt.accounts[target].completedOnce),
      doneNote: '',
    };
  }

  const atBottom = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 80;
  const HIDDEN_WARN =
    '⚠ Çalışma penceresi görünmüyor (simge durumunda ya da tamamen başka bir pencerenin arkasında). Liste kaydırılamıyor; pencerenin bir kısmını açıkta bırak.';

  // Sayfada henüz görülmemiş kaç kişi var
  function freshCount(col, p) {
    return [...col.querySelectorAll('[data-testid="UserCell"]')].map(getHandle).filter((h) => h && !p.seen.has(h)).length;
  }

  function getHandle(cell) {
    const a = cell.querySelector('a[href^="/"]');
    if (!a) return '';
    return (a.getAttribute('href') || '').split('/')[1] || '';
  }

  function clickRetryIfAny(col) {
    const btns = [...col.querySelectorAll('button, [role="button"]')];
    const retry = btns.find((b) => /^(retry|yeniden dene|tekrar dene)$/i.test((b.innerText || '').trim()));
    if (retry) {
      retry.click();
      return true;
    }
    return false;
  }

  // Listede bir adım ilerler: takip edilecek birini takip eder ya da aşağı kaydırıp tarar.
  // nextFollowAt: iki takip arası beklemenin bittiği an (kalıcı; sayfa değişse de korunur).
  async function step(p, s, nextFollowAt) {
    const now = Date.now();
    // Uzun bir aradan (bekleme, uyarı) sonra dönüldüyse "yeni kimse yok" süresini baştan say
    if (now - p.lastStepAt > 10000) {
      p.lastProgressAt = now;
      p.noProgress = 0;
    }
    p.lastStepAt = now;
    const endIdleMs = Math.max(5, Number(s.endIdleSec) || 15) * 1000;

    const col = document.querySelector('[data-testid="primaryColumn"]');
    const cells = col ? [...col.querySelectorAll('[data-testid="UserCell"]')] : [];

    // Liste henüz hiç yüklenmedi
    if (!cells.length && !p.seen.size) {
      if (col && p.retries < 3 && clickRetryIfAny(col)) {
        p.retries++;
        await status('X hata gösterdi, yeniden deneniyor…');
        await sleep(4000);
        return 'wait';
      }
      if (col && col.querySelector('[data-testid="emptyState"]') && now - p.startedAt > 3000) {
        p.doneNote = `@${p.target}: hiç verified takipçisi yok, sonraki hesaba geçiliyor.`;
        return 'done';
      }
      if (!document.hidden && now - p.startedAt > Math.max(20000, endIdleMs)) {
        p.doneNote = `@${p.target}: verified takipçi listesi yüklenemedi veya boş, sonraki hesaba geçiliyor.`;
        return 'done';
      }
      await status(document.hidden ? HIDDEN_WARN : `@${p.target} listesi yükleniyor…`);
      await sleep(2000);
      return 'wait';
    }

    for (const cell of cells) {
      const handle = getHandle(cell);
      if (!handle || p.seen.has(handle)) continue;
      p.lastProgressAt = Date.now(); // listede yeni biri var → liste bitmedi
      p.noProgress = 0;

      if (cell.querySelector('button[data-testid$="-unfollow"], button[data-testid$="-cancel"]')) {
        p.seen.add(handle);
        p.streak++;
        if (p.completedOnce && p.streak >= s.caughtUpStreak) {
          p.doneNote = `@${p.target}: yeni verified takipçi yok (güncel).`;
          return 'done';
        }
        continue;
      }
      const btn = cell.querySelector('button[data-testid$="-follow"]');
      if (!btn) {
        p.seen.add(handle); // kendi hesabın vb.
        continue;
      }

      const wait = nextFollowAt - Date.now();
      if (wait > 0) {
        // İki takip arası bekleme dolmadı: kişiyi ekranda tutup bekle (kaydırma yok)
        await status(`@${p.target}: sonraki takip bekleniyor`, nextFollowAt);
        await sleep(Math.min(1000, wait));
        return 'wait';
      }
      p.seen.add(handle);
      p.streak = 0;
      const r = await doFollow(p, s, btn, handle);
      if (r === 'stopped') p.seen.delete(handle); // tekrar denenebilsin
      return r;
    }

    // Görünürde takip edilecek kimse yok → aşağı kaydırıp listeyi tara
    if (document.hidden) {
      // Gizli pencerede X yeni satır yüklemez; yanlışlıkla "bitti" sayma
      p.lastProgressAt = Date.now();
      p.noProgress = 0;
      await status(HIDDEN_WARN);
      await sleep(5000);
      return 'wait';
    }

    if (p.noProgress > 0) {
      await status(`@${p.target}: listede yeni kimse çıkmıyor, sonraki hesaba geçilecek`, p.lastProgressAt + endIdleMs);
    } else {
      await status(`@${p.target} listesi taranıyor…`);
      setBanner(`@${p.target} listesi taranıyor… (${p.seen.size} kişi görüldü)`);
    }

    if (p.noProgress > 0 && atBottom()) {
      // Dipteyiz ve yeni kimse gelmedi: biraz yukarı çıkıp yeniden en alta in ki
      // X'in "daha fazla yükle" tetikleyicisi tekrar çalışsın
      window.scrollBy(0, -Math.round(window.innerHeight * 0.5));
      await sleep(rand(300, 600));
      window.scrollTo(0, document.documentElement.scrollHeight);
    } else {
      window.scrollBy(0, Math.round(window.innerHeight * 0.8));
    }
    await sleep(rand(1200, 2200));

    const col2 = document.querySelector('[data-testid="primaryColumn"]');
    if (col2 && freshCount(col2, p) > 0) {
      p.lastProgressAt = Date.now();
      p.noProgress = 0;
      return 'wait';
    }
    if (col2 && p.retries < 3 && clickRetryIfAny(col2)) {
      p.retries++;
      p.lastProgressAt = Date.now();
      p.noProgress = 0;
      await status('X hata gösterdi, yeniden deneniyor…');
      await sleep(4000);
      return 'wait';
    }

    // Yeni kimse çıkmadı. "Dipte miyim" kontrolüne güvenilmez (X listenin altında boşluk /
    // yükleme alanı bırakabiliyor); bu yüzden karar süreye göre verilir.
    p.noProgress++;
    if (p.noProgress >= 3 && Date.now() - p.lastProgressAt >= endIdleMs) {
      p.doneNote = `@${p.target}: listenin sonuna gelindi (${p.seen.size} kişi tarandı).`;
      return 'done';
    }
    return 'wait';
  }

  async function doFollow(p, s, btn, handle) {
    const uid = (btn.getAttribute('data-testid') || '').replace(/-follow$/, '');
    btn.scrollIntoView({ block: 'center' });
    await sleep(rand(600, 1400));
    if (!(await safeToAct(p.target))) return 'stopped';
    // Arada X satırı yeniden çizmiş olabilir; butonu tekrar bul
    const live = (uid && document.querySelector(`[data-testid="${CSS.escape(uid)}-follow"]`)) || btn;
    if (!live.isConnected) return 'stopped';
    live.click();

    let ok = false;
    for (let i = 0; i < 10; i++) {
      await sleep(500);
      if (document.querySelector(`[data-testid="${CSS.escape(uid)}-unfollow"], [data-testid="${CSS.escape(uid)}-cancel"]`)) {
        ok = true;
        break;
      }
    }

    if (ok) {
      p.fails = 0;
      // Sonraki takibin en erken zamanı arka plana yazılır: hesap atlansa, sayfa yenilense de korunur
      const nextAt = Date.now() + rand(s.minDelaySec, s.maxDelaySec) * 1000;
      await send({ type: 'followed', handle, src: p.target, nextAt });
      return 'followed';
    }

    const toast = document.querySelector('[data-testid="toast"]');
    await send({ type: 'log', msg: `✗ @${handle} takip edilemedi${toast ? ': ' + toast.innerText.trim() : ''}` });
    p.fails++;
    if (toast || p.fails >= 2) return 'blocked';
    return 'wait';
  }

  // ---------------------------------------------------------------- ana döngü
  async function mainLoop() {
    if (loopActive || dead) return;
    loopActive = true;
    try {
      while (!dead) {
        await sleep(200);
        const { config, runtime: rt } = await V.getAll();
        if (!rt.running || rt.workerTabId !== myTabId) break;
        curProfileId = rt.profileId;
        bannerProfile = rt.profileHandle;
        await beat();
        const s = config.settings;
        const now = Date.now();

        if (!rt.profileId) {
          await status('⚠ Seçili profil yok. Eklentiden bir X hesabı seç.');
          await sleep(10000);
          continue;
        }

        // X'te hesap değiştirilmişse sayfa eski hesabı gösteriyordur → yenile
        if (pageTwid && readTwid() && readTwid() !== pageTwid) {
          await status('X\'te hesap değişti, sayfa yenileniyor…');
          await sleep(1000);
          location.reload();
          return;
        }

        // Seçili profil ile X'te açık hesap uyuşmuyorsa takip yapma, uyar ve bekle
        const other = mismatch(rt.profileHandle);
        if (other) {
          page = null;
          await status(`⚠ X'te @${other} açık ama seçili profil @${rt.profileHandle}. Takip yapılmıyor.`);
          await sleep(5000);
          continue;
        }

        if (!config.targets.length) {
          await status('⚠ Bu profilin takip listesi boş.');
          await sleep(10000);
          continue;
        }

        // Bekleme
        if (rt.resumeAt && now < rt.resumeAt) {
          await status(`⏸ ${rt.resumeReason}`, rt.resumeAt);
          await sleep(Math.min(10000, rt.resumeAt - now + 500));
          continue;
        }
        if (rt.resumeAt) {
          const reload = rt.reloadOnResume;
          await send({ type: 'resumed' });
          if (reload) {
            page = null;
            const st = await V.getAll();
            goTo(st.config.targets[Math.min(st.runtime.idx, st.config.targets.length - 1)]);
            return;
          }
          continue;
        }

        // Limitler
        if (rt.dayCount >= s.dailyLimit) {
          await send({
            type: 'pause',
            until: V.nextMidnight() + rand(5, 30) * 60000,
            reason: `Günlük limit doldu (${rt.dayCount})`,
            reload: true,
            resetTop: true,
          });
          continue;
        }
        if (rt.hourStamps.length >= s.hourlyLimit) {
          await send({ type: 'pause', until: Math.min(...rt.hourStamps) + HOUR + 60000, reason: 'Saatlik limit doldu', reload: false });
          continue;
        }

        // Tüm hesaplar bitti → bir süre sonra en baştan tekrar kontrol
        if (rt.idx >= config.targets.length) {
          await send({ type: 'log', msg: '✔ Tüm hesapların verified takipçileri tamamlandı.' });
          await send({
            type: 'pause',
            until: now + s.recheckHours * HOUR,
            reason: 'Yeni takipçiler için tekrar kontrol bekleniyor',
            reload: true,
            resetTop: true,
          });
          continue;
        }

        const target = config.targets[rt.idx];
        if (!onPath(target)) {
          await status(`@${target} sayfasına gidiliyor…`);
          await sleep(1500);
          goTo(target);
          return;
        }
        if (!page || page.key !== `${rt.profileId}|${target}`) {
          page = newPage(target, rt);
          await send({ type: 'log', msg: `→ @${target} verified takipçileri işleniyor (öncelik ${rt.idx + 1}/${config.targets.length}).` });
        }

        // İki takip arası bekleme step içinde uygulanır; bekleme sürerken liste taranmaya devam eder,
        // "Sonraki hesap"a basılırsa en geç birkaç saniyede fark edilir.
        const r = await step(page, s, Number(rt.nextFollowAt) || 0);
        if (r === 'done') {
          await send({ type: 'accountDone', target, note: page.doneNote });
          page = null;
          continue;
        }
        if (r === 'blocked') {
          await send({
            type: 'pause',
            until: Date.now() + s.limitPauseHours * HOUR,
            reason: 'X takip işlemini reddetti (muhtemelen limit)',
            reload: true,
          });
          page = null;
          continue;
        }
      }
    } catch (e) {
      if (/context invalidated/i.test(String(e))) {
        dead = true;
      } else {
        console.error('[VFT]', e);
        await send({ type: 'log', msg: `Hata: ${e && e.message ? e.message : e}. 1 dk sonra sayfa yenilenecek.` });
        await sleep(60000);
        if (!dead && (await amWorker().catch(() => false))) location.reload();
      }
    } finally {
      loopActive = false;
      let still = false;
      if (!dead) still = await amWorker().catch(() => false);
      if (!still) removeBanner();
    }
  }

  // ---------------------------------------------------------------- başlangıç
  async function maybeStart() {
    if (dead || myTabId == null) return;
    try {
      if (await amWorker()) mainLoop();
      else if (!loopActive) removeBanner();
    } catch (e) {
      if (/context invalidated/i.test(String(e))) dead = true;
    }
  }

  (async () => {
    myTabId = await send({ type: 'whoami' });
    if (myTabId == null) return;
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'local' && (ch.engine || ch.profiles)) maybeStart();
    });
    setTimeout(maybeStart, 2500);
  })();
})();
