'use strict';

(function () {
  const $ = id => document.getElementById(id);
  const state = {
    ports: [],
    selected: new Set(),
    drives: [],
    mode: 'offline',
  };

  function escapeHtml(value) {
    return String(value).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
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

  // ---- games list -------------------------------------------------------
  async function loadPorts() {
    try {
      const data = await getJson('/api/ports.json');
      const list = [];
      for (const [name, port] of Object.entries(data.ports || {})) {
        const title = (port.attr && port.attr.title) || name.replace(/\.zip$/i, '');
        list.push({ key: name, title, dir: name.replace(/\.zip$/i, '') });
      }
      list.sort((a, b) => a.title.localeCompare(b.title));
      state.ports = list;
      renderGames('');
    } catch (error) {
      $('gameHint').textContent = '加载游戏列表失败：' + error.message;
    }
  }

  function renderGames(query) {
    const q = String(query || '').trim().toLowerCase();
    const matches = q
      ? state.ports.filter(p => p.title.toLowerCase().includes(q) || p.key.toLowerCase().includes(q))
      : state.ports;
    const limit = 300;
    const shown = matches.slice(0, limit);

    $('gameList').innerHTML = shown.map(p => {
      const checked = state.selected.has(p.key) ? ' checked' : '';
      return '<label class="game-item d-flex align-items-center gap-2 p-1 rounded">' +
        '<input class="form-check-input m-0 game-cb" type="checkbox" value="' + escapeHtml(p.key) + '"' + checked + '>' +
        '<span class="flex-grow-1 text-truncate" title="' + escapeHtml(p.key) + '">' + escapeHtml(p.title) + '</span>' +
        '<span class="badge text-bg-secondary d-none d-md-inline">' + escapeHtml(p.dir) + '</span>' +
        '</label>';
    }).join('') || '<div class="text-body-secondary p-2">没有匹配的游戏</div>';

    $('gameHint').textContent = q
      ? ('匹配 ' + matches.length + ' 个' + (matches.length > limit ? '（显示前 ' + limit + '）' : ''))
      : ('共 ' + state.ports.length + ' 个' + (state.ports.length > limit ? '（显示前 ' + limit + '，输入搜索缩小范围）' : ''));

    $('gameList').querySelectorAll('.game-cb').forEach(cb => {
      cb.addEventListener('change', () => {
        if (cb.checked) {
          state.selected.add(cb.value);
        } else {
          state.selected.delete(cb.value);
        }
        updateSelected();
      });
    });
    updateSelected();
  }

  function loadInitialSelection() {
    try {
      const saved = JSON.parse(localStorage.getItem('pm_import_selection') || '[]');
      if (Array.isArray(saved)) {
        for (const name of saved) {
          state.selected.add(name);
        }
      }
    } catch (error) {
      // ignore corrupt/missing storage
    }
  }

  function updateSelected() {
    $('selectedCount').textContent = '已选 ' + state.selected.size;
    updateStart();
  }

  function updateStart() {
    const hasSelection = state.selected.size > 0;
    let ready = false;
    if (state.mode === 'offline') {
      ready = !!$('targetSelect').value;
    } else {
      ready = !!$('romsSelect').value;
    }
    $('startImport').disabled = !(hasSelection && ready);
  }

  // ---- offline mode -----------------------------------------------------
  async function loadDrives() {
    $('driveSelect').innerHTML = '<option value="">扫描中...</option>';
    $('targetSelect').innerHTML = '';
    try {
      const data = await getJson('/api/import/drives');
      state.drives = data.drives || [];
      const sel = $('driveSelect');
      sel.innerHTML = '';
      if (!state.drives.length) {
        sel.innerHTML = '<option value="">未发现可访问盘符</option>';
      }
      for (const drive of state.drives) {
        const opt = document.createElement('option');
        opt.value = drive.letter;
        opt.textContent = drive.letter + (drive.targets.length ? ' · ' + drive.targets.length + ' 个 ports' : ' · 无 ports');
        sel.appendChild(opt);
      }
      onDriveChange();
    } catch (error) {
      $('driveSelect').innerHTML = '<option value="">扫描失败</option>';
    }
  }

  function onDriveChange() {
    const drive = state.drives.find(d => d.letter === $('driveSelect').value);
    const sel = $('targetSelect');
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
    $('offlineHint').textContent = targets.length
      ? '将复制到所选 ports 目录，并更新其中的 gamelist.xml。'
      : '未找到 ports 目录。请确认 SD 卡已插入，或该卡根下有 roms/ports、romsN/ports。';
    updateStart();
  }

  // ---- online mode ------------------------------------------------------
  // Remember the device SSH target across visits.
  const CREDS_KEY = 'pm_ssh_creds';

  function loadCreds() {
    try {
      const saved = JSON.parse(localStorage.getItem(CREDS_KEY) || '{}');
      if (saved.host) { $('sshHost').value = saved.host; }
      if (saved.port) { $('sshPort').value = saved.port; }
      if (saved.username) { $('sshUser').value = saved.username; }
      if (typeof saved.password === 'string' && saved.password !== '') { $('sshPass').value = saved.password; }
    } catch (error) {
      // ignore
    }
  }

  function saveCreds() {
    try {
      localStorage.setItem(CREDS_KEY, JSON.stringify({
        host: $('sshHost').value.trim(),
        port: $('sshPort').value.trim(),
        username: $('sshUser').value.trim(),
        password: $('sshPass').value,
      }));
    } catch (error) {
      // ignore
    }
  }

  function creds() {
    return {
      host: $('sshHost').value.trim(),
      port: $('sshPort').value.trim(),
      username: $('sshUser').value.trim(),
      password: $('sshPass').value,
    };
  }

  async function sshTest() {
    saveCreds();
    const c = creds();
    if (!c.host) {
      $('sshStatus').textContent = '请填写 IP 地址';
      return;
    }
    $('sshStatus').textContent = '连接中...';
    $('romsSelect').innerHTML = '';
    const r = await postJson('/api/ssh/test', c);
    if (!r.ok) {
      $('sshStatus').textContent = '连接失败：' + r.error;
      updateStart();
      return;
    }
    $('sshStatus').textContent = '已连接：' + String(r.info || '').replace(/\s+/g, ' ');
    const rr = await postJson('/api/ssh/roms', c);
    const sel = $('romsSelect');
    sel.innerHTML = '';
    if (rr.ok && rr.roms && rr.roms.length) {
      for (const rom of rr.roms) {
        const opt = document.createElement('option');
        opt.value = rom.root;
        opt.textContent = rom.root + (rom.ports ? ' · ' + rom.ports : ' · 无 ports 目录');
        sel.appendChild(opt);
      }
    } else {
      const opt = document.createElement('option');
      opt.value = '/roms';
      opt.textContent = '/roms（默认）';
      sel.appendChild(opt);
    }
    updateStart();
  }

  // ---- import -----------------------------------------------------------
  function log(kind, message) {
    const line = document.createElement('div');
    line.className = 'log-' + kind;
    line.textContent = message;
    $('importLog').appendChild(line);
    $('importLog').scrollTop = $('importLog').scrollHeight;
  }

  function setProgress(pct) {
    const bar = $('progressBar');
    bar.style.width = pct + '%';
    bar.textContent = pct + '%';
  }

  async function startImport() {
    const keys = [...state.selected];
    if (!keys.length) {
      alert('请先选择游戏');
      return;
    }

    let label = '';
    const conf = {};
    if (state.mode === 'offline') {
      conf.target = $('targetSelect').value;
      if (!conf.target) {
        alert('请选择目标 ports 目录');
        return;
      }
      label = conf.target;
    } else {
      Object.assign(conf, creds());
      conf.roms = $('romsSelect').value;
      if (!conf.host) {
        alert('请填写 IP 地址');
        return;
      }
      if (!conf.roms) {
        alert('请先测试连接并选择 ROMs 目录');
        return;
      }
      label = conf.host + ' → ' + conf.roms + '/ports';
    }

    $('startImport').disabled = true;
    $('importLog').innerHTML = '';
    $('progressWrap').style.display = '';
    setProgress(0);
    log('info', '目标：' + label + '，共 ' + keys.length + ' 个游戏');

    let ok = 0;
    let fail = 0;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      let r;
      if (state.mode === 'offline') {
        r = await postJson('/api/import/local', { name: key, target: conf.target });
      } else {
        r = await postJson('/api/import/ssh', {
          name: key,
          host: conf.host,
          port: conf.port,
          username: conf.username,
          password: conf.password,
          roms: conf.roms,
        });
      }
      if (r.ok) {
        ok++;
        log('ok', '✓ ' + key + ' → ' + (r.remote || r.target));
      } else {
        fail++;
        log('err', '✗ ' + key + '：' + r.error);
      }
      setProgress(Math.round((i + 1) / keys.length * 100));
    }

    if (ok > 0) {
      if (state.mode === 'online') {
        log('info', '刷新 EmulationStation…');
        const rr = await postJson('/api/ssh/restart-es', {
          host: conf.host,
          port: conf.port,
          username: conf.username,
          password: conf.password,
        });
        log(rr.ok ? 'ok' : 'warn', rr.ok ? '已重启 EmulationStation，回主菜单查看。' : ('重启 ES 失败：' + rr.error));
      } else {
        log('info', '请把 SD 卡插回掌机开机查看。');
      }
    }
    log(fail ? 'warn' : 'ok', '完成：成功 ' + ok + '，失败 ' + fail);
    $('startImport').disabled = false;
    updateStart();
  }

  // ---- wiring -----------------------------------------------------------
  window.addEventListener('DOMContentLoaded', () => {
    loadInitialSelection();
    loadCreds();
    loadPorts();
    loadDrives();
    setMode('offline');

    document.querySelectorAll('#modeTabs .nav-link').forEach(btn => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });
    $('driveSelect').addEventListener('change', onDriveChange);
    $('refreshDrives').addEventListener('click', loadDrives);
    $('sshTest').addEventListener('click', sshTest);
    $('startImport').addEventListener('click', startImport);
    $('clearSel').addEventListener('click', () => {
      state.selected.clear();
      renderGames($('gameSearch').value);
    });

    let timer;
    $('gameSearch').addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => renderGames($('gameSearch').value), 150);
    });
  });

  function setMode(mode) {
    state.mode = mode;
    document.querySelectorAll('#modeTabs .nav-link').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    $('offlinePane').classList.toggle('d-none', mode !== 'offline');
    $('onlinePane').classList.toggle('d-none', mode !== 'online');
    updateStart();
  }
})();
