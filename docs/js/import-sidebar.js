'use strict';

// Import panel shown in the games page side drawer. It reads the games the
// player ticked on the cards (stored in localStorage by shared.js) and copies
// them to an SD card or an SSH device, updating gamelist.xml.
(function () {
  const $ = id => document.getElementById(id);
  const KEY = 'pm_import_selection';
  const CREDS_KEY = 'pm_ssh_creds';

  let drives = [];
  let mode = 'offline';
  let sshReady = false;

  function getSelected() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch (error) {
      return [];
    }
  }

  function clearSelected() {
    try {
      localStorage.setItem(KEY, '[]');
    } catch (error) {
      // ignore
    }
    document.querySelectorAll('.import-select').forEach(cb => { cb.checked = false; });
  }

  function refresh() {
    const n = getSelected().length;
    const badge = $('importSelBadge');
    if (badge) { badge.textContent = n; badge.classList.toggle('d-none', n === 0); }
    const count = $('sbSelectedCount');
    if (count) { count.textContent = n; }
    updateStart();
  }

  function updateStart() {
    const hasSelection = getSelected().length > 0;
    let ready = false;
    if (mode === 'offline') {
      ready = !!($('sbTarget') && $('sbTarget').value) && !($('sbTarget').value === '');
    } else {
      ready = sshReady && !!($('sbRoms') && $('sbRoms').value);
    }
    if ($('sbStart')) {
      $('sbStart').disabled = !(hasSelection && ready);
    }
  }

  async function getJson(url) {
    const res = await fetch(url);
    return res.json();
  }

  async function postJson(url, body) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return await res.json();
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  }

  async function loadDrives() {
    const driveSel = $('sbDrive');
    if (!driveSel) { return; }
    driveSel.innerHTML = '<option value="">扫描中...</option>';
    $('sbTarget').innerHTML = '';
    try {
      const data = await getJson('/api/import/drives');
      drives = data.drives || [];
      driveSel.innerHTML = '';
      if (!drives.length) {
        driveSel.innerHTML = '<option value="">未发现可访问盘符</option>';
      }
      for (const drive of drives) {
        const opt = document.createElement('option');
        opt.value = drive.letter;
        opt.textContent = drive.letter + (drive.targets.length ? ' · ' + drive.targets.length + ' ports' : ' · 无 ports');
        driveSel.appendChild(opt);
      }
      onDriveChange();
    } catch (error) {
      driveSel.innerHTML = '<option value="">扫描失败</option>';
    }
  }

  function onDriveChange() {
    const drive = drives.find(d => d.letter === $('sbDrive').value);
    const targetSel = $('sbTarget');
    targetSel.innerHTML = '';
    const targets = drive ? drive.targets : [];
    if (!targets.length) {
      targetSel.innerHTML = '<option value="">该盘符没有 ports 目录</option>';
    }
    for (const target of targets) {
      const opt = document.createElement('option');
      opt.value = target;
      opt.textContent = target;
      targetSel.appendChild(opt);
    }
    updateStart();
  }

  // Remember the device SSH target so it is not retyped every time.
  function loadCreds() {
    try {
      const saved = JSON.parse(localStorage.getItem(CREDS_KEY) || '{}');
      if (saved.host) { $('sbHost').value = saved.host; }
      if (saved.port) { $('sbPort').value = saved.port; }
      if (saved.username) { $('sbUser').value = saved.username; }
      if (typeof saved.password === 'string' && saved.password !== '') { $('sbPass').value = saved.password; }
    } catch (error) {
      // ignore
    }
  }

  function saveCreds() {
    try {
      localStorage.setItem(CREDS_KEY, JSON.stringify({
        host: $('sbHost').value.trim(),
        port: $('sbPort').value.trim(),
        username: $('sbUser').value.trim(),
        password: $('sbPass').value,
      }));
    } catch (error) {
      // ignore
    }
  }

  function creds() {
    return {
      host: $('sbHost').value.trim(),
      port: $('sbPort').value.trim(),
      username: $('sbUser').value.trim(),
      password: $('sbPass').value,
    };
  }

  async function sshTest() {
    sshReady = false;
    saveCreds();
    $('sbStatus').textContent = '连接中...';
    const c = creds();
    if (!c.host) {
      $('sbStatus').textContent = '请填写 IP 地址';
      return;
    }
    const r = await postJson('/api/ssh/test', c);
    if (!r.ok) {
      $('sbStatus').textContent = '连接失败：' + r.error;
      updateStart();
      return;
    }
    $('sbStatus').textContent = '已连接：' + String(r.info || '').replace(/\s+/g, ' ');
    const rr = await postJson('/api/ssh/roms', c);
    const romSel = $('sbRoms');
    romSel.innerHTML = '';
    if (rr.ok && rr.roms && rr.roms.length) {
      for (const rom of rr.roms) {
        const opt = document.createElement('option');
        opt.value = rom.root;
        opt.textContent = rom.root + (rom.ports ? '' : ' (无 ports)');
        romSel.appendChild(opt);
      }
      sshReady = true;
    } else {
      const opt = document.createElement('option');
      opt.value = '/roms';
      opt.textContent = '/roms（默认）';
      romSel.appendChild(opt);
      sshReady = true;
    }
    updateStart();
  }

  function log(kind, message) {
    const line = document.createElement('div');
    line.className = 'sb-log sb-log-' + kind;
    line.textContent = message;
    $('sbLog').appendChild(line);
    $('sbLog').scrollTop = $('sbLog').scrollHeight;
  }

  function setProgress(pct) {
    const bar = $('sbProgress');
    if (!bar) { return; }
    bar.style.width = pct + '%';
    bar.textContent = pct + '%';
  }

  async function startImport() {
    const names = getSelected();
    if (!names.length) {
      log('err', '没有选中游戏，请先在卡片右上角勾选。');
      return;
    }
    const conf = {};
    if (mode === 'offline') {
      conf.target = $('sbTarget').value;
      if (!conf.target) { log('err', '请选择目标 ports 目录。'); return; }
    } else {
      Object.assign(conf, creds());
      conf.roms = $('sbRoms').value;
      if (!conf.host || !conf.roms) { log('err', '请先测试连接并选择 ROMs 目录。'); return; }
    }

    $('sbStart').disabled = true;
    $('sbLog').innerHTML = '';
    $('sbProgressWrap').style.display = '';
    setProgress(0);
    log('info', '目标：' + (mode === 'offline' ? conf.target : conf.host + ' → ' + conf.roms + '/ports') + '，共 ' + names.length + ' 个');

    let ok = 0;
    let fail = 0;
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      const r = mode === 'offline'
        ? await postJson('/api/import/local', { name, target: conf.target })
        : await postJson('/api/import/ssh', {
            name,
            host: conf.host,
            port: conf.port,
            username: conf.username,
            password: conf.password,
            roms: conf.roms,
          });
      if (r.ok) {
        ok++;
        log('ok', '✓ ' + name + ' → ' + (r.remote || r.target || ''));
      } else {
        fail++;
        log('err', '✗ ' + name + '：' + r.error);
      }
      setProgress(Math.round((i + 1) / names.length * 100));
    }
    if (ok > 0) {
      if (mode === 'online') {
        log('info', '刷新 EmulationStation…');
        const rr = await postJson('/api/ssh/restart-es', {
          host: conf.host,
          port: conf.port,
          username: conf.username,
          password: conf.password,
        });
        log(rr.ok ? 'ok' : 'warn', rr.ok
          ? '已重启 EmulationStation，回到主菜单即可看到新游戏。'
          : ('重启 ES 失败：' + rr.error + '，请手动重启 ES 或设备'));
      } else {
        log('info', '请把 SD 卡插回掌机开机，EmulationStation 即可看到新游戏。');
      }
    }
    log(fail ? 'warn' : 'ok', '完成：成功 ' + ok + '，失败 ' + fail);
    $('sbStart').disabled = false;
    updateStart();
  }

  function setMode(value) {
    mode = value;
    document.querySelectorAll('#sbModeTabs [data-mode]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === value);
    });
    $('sbOffline').classList.toggle('d-none', value !== 'offline');
    $('sbOnline').classList.toggle('d-none', value !== 'online');
    updateStart();
  }

  window.addEventListener('DOMContentLoaded', () => {
    if (!$('importSidebar')) {
      return;
    }
    loadCreds();
    loadDrives();
    setMode('offline');
    refresh();

    $('sbRefresh').addEventListener('click', loadDrives);
    $('sbDrive').addEventListener('change', onDriveChange);
    $('sbTarget').addEventListener('change', updateStart);
    $('sbRoms').addEventListener('change', updateStart);
    $('sbTest').addEventListener('click', sshTest);
    $('sbStart').addEventListener('click', startImport);
    $('sbClear').addEventListener('click', () => { clearSelected(); refresh(); });
    document.querySelectorAll('#sbModeTabs [data-mode]').forEach(btn => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });
    $('importSidebar').addEventListener('show.bs.offcanvas', refresh);
    $('importSidebar').addEventListener('hide.bs.offcanvas', saveCreds);
    window.addEventListener('pm-selection-change', refresh);
  });
})();
