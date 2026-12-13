'use strict';

(function () {
  const $ = id => document.getElementById(id);
  const CREDS_KEY = 'pm_ssh_creds';

  let drives = [];
  let mode = 'offline';
  let source = null;

  function escapeHtml(value) {
    return String(value).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  async function getJson(url) {
    return (await fetch(url)).json();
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

  function log(kind, message) {
    const line = document.createElement('div');
    line.className = 'log-' + kind;
    line.textContent = message;
    $('mgLog').appendChild(line);
    $('mgLog').scrollTop = $('mgLog').scrollHeight;
  }

  function loadCreds() {
    try {
      const saved = JSON.parse(localStorage.getItem(CREDS_KEY) || '{}');
      if (saved.host) { $('mgHost').value = saved.host; }
      if (saved.port) { $('mgPort').value = saved.port; }
      if (saved.username) { $('mgUser').value = saved.username; }
      if (typeof saved.password === 'string' && saved.password !== '') { $('mgPass').value = saved.password; }
    } catch (error) {
      // ignore
    }
  }

  function saveCreds() {
    try {
      localStorage.setItem(CREDS_KEY, JSON.stringify({
        host: $('mgHost').value.trim(),
        port: $('mgPort').value.trim(),
        username: $('mgUser').value.trim(),
        password: $('mgPass').value,
      }));
    } catch (error) {
      // ignore
    }
  }

  function creds() {
    return {
      host: $('mgHost').value.trim(),
      port: $('mgPort').value.trim(),
      username: $('mgUser').value.trim(),
      password: $('mgPass').value,
    };
  }

  async function loadDrives() {
    $('mgDrive').innerHTML = '<option value="">扫描中...</option>';
    $('mgTarget').innerHTML = '';
    try {
      const data = await getJson('/api/import/drives');
      drives = data.drives || [];
      const sel = $('mgDrive');
      sel.innerHTML = '';
      if (!drives.length) {
        sel.innerHTML = '<option value="">未发现可访问盘符</option>';
      }
      for (const drive of drives) {
        const opt = document.createElement('option');
        opt.value = drive.letter;
        opt.textContent = drive.letter + (drive.targets.length ? ' · ' + drive.targets.length + ' ports' : ' · 无 ports');
        sel.appendChild(opt);
      }
      onDriveChange();
    } catch (error) {
      $('mgDrive').innerHTML = '<option value="">扫描失败</option>';
    }
  }

  function onDriveChange() {
    const drive = drives.find(d => d.letter === $('mgDrive').value);
    const sel = $('mgTarget');
    sel.innerHTML = '';
    const targets = drive ? drive.targets : [];
    if (!targets.length) {
      sel.innerHTML = '<option value="">该盘符没有 ports 目录</option>';
    }
    for (const target of targets) {
      const opt = document.createElement('option');
      opt.value = target;
      opt.textContent = target;
      sel.appendChild(opt);
    }
  }

  function setMode(value) {
    mode = value;
    document.querySelectorAll('#mgModeTabs [data-mode]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === value);
    });
    $('mgOffline').classList.toggle('d-none', value !== 'offline');
    $('mgOnline').classList.toggle('d-none', value !== 'online');
  }

  async function sshTest() {
    saveCreds();
    const c = creds();
    if (!c.host) {
      $('mgStatus').textContent = '请填写 IP 地址';
      return;
    }
    $('mgStatus').textContent = '连接中...';
    const r = await postJson('/api/ssh/test', c);
    if (!r.ok) {
      $('mgStatus').textContent = '连接失败：' + r.error;
      return;
    }
    $('mgStatus').textContent = '已连接：' + String(r.info || '').replace(/\s+/g, ' ');
    const rr = await postJson('/api/ssh/roms', c);
    const sel = $('mgRoms');
    sel.innerHTML = '';
    if (rr.ok && rr.roms && rr.roms.length) {
      for (const rom of rr.roms) {
        const opt = document.createElement('option');
        opt.value = rom.root;
        opt.textContent = rom.root + (rom.ports ? '' : ' (无 ports)');
        sel.appendChild(opt);
      }
    } else {
      const opt = document.createElement('option');
      opt.value = '/roms';
      opt.textContent = '/roms（默认）';
      sel.appendChild(opt);
    }
  }

  function renderList(games) {
    const list = $('mgList');
    $('mgCount').textContent = String(games.length);
    if (!games.length) {
      list.innerHTML = '<div class="text-body-secondary p-2">没有已安装的游戏。</div>';
      return;
    }
    list.innerHTML = games.map(game => {
      const dirs = game.dirs && game.dirs.length ? ' · 数据: ' + game.dirs.join(', ') : '';
      const miss = game.shExists === false ? ' <span class="badge text-bg-warning">启动器缺失</span>' : '';
      const cover = game.image
        ? '<img class="mg-cover" src="' + game.image + '" alt="" loading="lazy">'
        : '<div class="mg-cover mg-cover-empty"><i class="bi bi-image"></i></div>';
      const desc = game.desc
        ? '<div class="small text-body-secondary mg-desc">' + escapeHtml(game.desc) + '</div>'
        : '';
      return '<div class="d-flex gap-2 p-2 border-bottom align-items-start">' +
        cover +
        '<div class="flex-grow-1 min-w-0">' +
          '<div class="fw-semibold text-truncate" title="' + escapeHtml(game.path) + '">' + escapeHtml(game.name) + miss + '</div>' +
          desc +
          '<div class="small text-body-tertiary text-truncate">' + escapeHtml(game.path) + dirs + '</div>' +
        '</div>' +
        '<button class="btn btn-sm btn-outline-danger mg-del flex-shrink-0" type="button" data-name="' + escapeHtml(game.name) + '" data-path="' + escapeHtml(game.path) + '">删除</button>' +
      '</div>';
    }).join('');
    list.querySelectorAll('.mg-del').forEach(btn => {
      btn.addEventListener('click', () => deleteGame(btn.dataset.name, btn.dataset.path));
    });
  }

  async function reload() {
    if (!source) {
      return;
    }
    const r = source.mode === 'offline'
      ? await postJson('/api/manage/local/list', { target: source.target })
      : await postJson('/api/manage/ssh/list', {
          host: source.host, port: source.port, username: source.username, password: source.password, roms: source.roms,
        });
    if (r.ok) {
      renderList(r.games);
    }
  }

  async function loadList() {
    if (mode === 'offline') {
      const target = $('mgTarget').value;
      if (!target) {
        log('err', '请选择 ports 目录');
        return;
      }
      source = { mode: 'offline', target };
      $('mgWhere').textContent = target;
      log('info', '读取 ' + target + ' …');
      const r = await postJson('/api/manage/local/list', { target });
      if (!r.ok) {
        log('err', '读取失败：' + r.error);
        return;
      }
      renderList(r.games);
      log('ok', '已安装 ' + r.games.length + ' 个游戏');
    } else {
      const c = creds();
      if (!c.host) {
        log('err', '请填写 IP 并测试连接');
        return;
      }
      const roms = $('mgRoms').value;
      if (!roms) {
        log('err', '请先测试连接并选择 ROMs 目录');
        return;
      }
      source = { mode: 'online', host: c.host, port: c.port, username: c.username, password: c.password, roms };
      $('mgWhere').textContent = c.host + ' → ' + roms + '/ports';
      log('info', '读取 ' + c.host + ' ' + roms + '/ports …');
      const r = await postJson('/api/manage/ssh/list', source);
      if (!r.ok) {
        log('err', '读取失败：' + r.error);
        return;
      }
      renderList(r.games);
      log('ok', '已安装 ' + r.games.length + ' 个游戏');
    }
  }

  async function deleteGame(name, gamePath) {
    if (!source) {
      log('err', '请先加载列表');
      return;
    }
    if (!window.confirm('确定删除「' + name + '」？将删除启动器和数据目录，并从 gamelist 移除。')) {
      return;
    }
    let r;
    if (source.mode === 'offline') {
      r = await postJson('/api/manage/local/delete', { target: source.target, name, path: gamePath });
    } else {
      r = await postJson('/api/manage/ssh/delete', {
        host: source.host, port: source.port, username: source.username, password: source.password, roms: source.roms, name, path: gamePath,
      });
    }
    if (r.ok) {
      log('ok', '已删除 ' + name + '：' + (r.removed || []).join(', ') + '（重启 EmulationStation 后从列表消失）');
      await reload();
    } else {
      log('err', '删除失败 ' + name + '：' + r.error);
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    loadCreds();
    loadDrives();
    setMode('offline');

    document.querySelectorAll('#mgModeTabs [data-mode]').forEach(btn => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });
    $('mgDrive').addEventListener('change', onDriveChange);
    $('mgRefreshDrives').addEventListener('click', loadDrives);
    $('mgTest').addEventListener('click', sshTest);
    $('mgLoad').addEventListener('click', loadList);
  });
})();
