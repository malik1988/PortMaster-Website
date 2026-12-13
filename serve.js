#!/usr/bin/env node
'use strict';

// Local preview server for the PortMaster website.
//
// Serves the built site from ./docs and replaces the remote GitHub data the
// front-end normally fetches with the local PortMaster-New checkout:
//   /api/ports.json        - generated from ../PortMaster-New/ports/*/port.json
//   /api/port_stats.json   - empty download stats
//   /api/porters.json      - generated from the local port metadata
//   /api/device_info.json  - generated from ./devices.json
//   /api/ports/<name>/*    - per-port files (README.md, screenshot, ...)
//
// Usage: node serve.js [port]

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const SITE = path.join(ROOT, 'docs');
const PORTS_ROOT = path.resolve(ROOT, '..', 'PortMaster-New', 'ports');
const PORT = Number(process.env.PORT || process.argv[2] || 8080);

// Local port.json files use inconsistent genre casing ("action" / "Action").
// Normalise to one canonical label so filters do not show duplicate entries.
const GENRE_LABELS = {
    action: 'Action',
    adventure: 'Adventure',
    arcade: 'Arcade',
    'casino/card': 'Casino/Card',
    fps: 'FPS',
    other: 'Other',
    platformer: 'Platformer',
    puzzle: 'Puzzle',
    racing: 'Racing',
    rhythm: 'Rhythm',
    rpg: 'RPG',
    shump: 'Shmup',
    simulation: 'Simulation',
    sports: 'Sports',
    strategy: 'Strategy',
    'visual novel': 'Visual Novel',
};

function normalizeGenres(list) {
    const seen = new Set();
    const result = [];

    for (const value of list || []) {
        const key = String(value).trim().toLowerCase();
        if (!key || seen.has(key)) {
            continue;
        }
        seen.add(key);
        result.push(GENRE_LABELS[key] ?? key.replace(/\b\w/g, character => character.toUpperCase()));
    }

    return result;
}

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.mp4': 'video/mp4',
};

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        return null;
    }
}

function formatDate(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}

function pickImage(files, declared) {
    const has = name => files.includes(name);
    const pick = re => files.find(file => re.test(file)) || null;

    let screenshot = typeof declared?.screenshot === 'string' && has(declared.screenshot) ? declared.screenshot : null;
    screenshot ??= pick(/^screenshot\.[a-z0-9]+$/i);

    let cover = typeof declared?.cover === 'string' && has(declared.cover) ? declared.cover : null;
    cover ??= pick(/^cover\.[a-z0-9]+$/i);

    return { screenshot, cover };
}

function buildDeviceInfo() {
    const list = readJson(path.join(ROOT, 'devices.json'));
    const info = {};

    if (!Array.isArray(list)) {
        return info;
    }

    for (const device of list) {
        const firmwares = String(device.firmware || '')
            .split(',')
            .map(name => name.trim())
            .filter(Boolean);
        const entry = {};

        for (const firmware of firmwares) {
            entry[firmware.toLowerCase()] = {
                name: firmware,
                device: device.device,
                manufacturer: device.manufacturer || 'Unknown',
            };
        }

        if (Object.keys(entry).length !== 0) {
            info[device.device] = entry;
        }
    }

    return info;
}

function buildState() {
    const known = readJson(path.join(ROOT, 'ports.json'))?.ports ?? {};
    const dirs = fs.readdirSync(PORTS_ROOT, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name);

    const ports = {};
    const dirByName = new Map();
    const porters = {};
    let skipped = 0;

    for (const dir of dirs) {
        const dirPath = path.join(PORTS_ROOT, dir);
        const portJson = readJson(path.join(dirPath, 'port.json'));

        if (!portJson || !portJson.attr) {
            skipped++;
            continue;
        }

        let files;
        try {
            files = fs.readdirSync(dirPath);
        } catch (error) {
            skipped++;
            continue;
        }

        const image = pickImage(files, portJson.attr.image);
        const name = portJson.name || `${dir}.zip`;
        const meta = known[name] || {};
        const modified = formatDate(fs.statSync(dirPath).mtimeMs);
        const plainName = name.replace(/\.zip$/, '');

        const attr = { ...portJson.attr };
        attr.genres = normalizeGenres(portJson.attr.genres);
        attr.image = { screenshot: image.screenshot, cover: image.cover, thumbnail: null, video: null };
        // No device support matrix in the local checkout; empty means "all".
        attr.avail = [];
        attr.desc_md ??= null;
        attr.inst_md ??= null;
        attr.exp ??= false;
        attr.rtr ??= false;

        ports[name] = {
            version: portJson.version ?? 2,
            name,
            items: portJson.items ?? [],
            items_opt: portJson.items_opt ?? null,
            attr,
            source: {
                repo: 'main',
                date_added: meta.source?.date_added || modified,
                date_updated: meta.source?.date_updated || modified,
                md5: meta.source?.md5 || null,
                size: meta.source?.size || 0,
                url: meta.source?.url || 'https://github.com/PortsMaster/PortMaster-Releases/releases',
            },
        };

        dirByName.set(plainName, dir);
        dirByName.set(dir, dir);

        for (const porter of attr.porter || []) {
            porters[porter] ??= {
                name: porter,
                bio: '',
                social: '',
                webpage: '',
                support: '',
                image: null,
                port_count: 0,
            };
            porters[porter].port_count++;
        }
    }

    return {
        ports,
        dirByName,
        porters,
        deviceInfo: buildDeviceInfo(),
        skipped,
        portCount: Object.keys(ports).length,
    };
}

let state = null;
let statePortsMtime = 0;

function portsSignature() {
    let latest = fs.statSync(PORTS_ROOT).mtimeMs;
    for (const dir of fs.readdirSync(PORTS_ROOT)) {
        try {
            const mtime = fs.statSync(path.join(PORTS_ROOT, dir, 'port.json')).mtimeMs;
            if (mtime > latest) {
                latest = mtime;
            }
        } catch (error) {
            // Directories without port.json are skipped by buildState too.
        }
    }
    return latest;
}

function staticState() {
    const data = readJson(path.join(ROOT, 'ports.json')) || {};
    const ports = data.ports || {};
    const dirByName = new Map();
    const porters = {};
    for (const [name, port] of Object.entries(ports)) {
        const dir = name.replace(/\.zip$/i, '');
        dirByName.set(name, dir);
        dirByName.set(dir, dir);
        for (const porter of (port.attr && port.attr.porter) || []) {
            porters[porter] = porters[porter] || { name: porter, bio: '', social: '', webpage: '', support: '', image: null, port_count: 0 };
            porters[porter].port_count++;
        }
    }
    return { ports, dirByName, porters, deviceInfo: buildDeviceInfo(), skipped: 0, portCount: Object.keys(ports).length };
}

function getState(force) {
    if (!state || force) {
        rebuildState();
    }
    return state;
}

function rebuildState() {
    const started = Date.now();
    if (!fs.existsSync(PORTS_ROOT)) {
        state = staticState();
        statePortsMtime = 0;
        console.log(`[data] ${state.portCount} ports (static index; game source not mounted at ${PORTS_ROOT})`);
    } else {
        state = buildState();
        statePortsMtime = portsSignature();
        console.log(`[data] ${state.portCount} ports, ${state.skipped} skipped (${Date.now() - started} ms)`);
    }
    portsBody = null;
}

// --- Cache invalidation -----------------------------------------------------
// Rebuilds are triggered by fs.watch on the ports tree (change listening) with
// a periodic signature scan as a fallback, so /api/ports.json requests never
// rescan 1500+ directories themselves.
let portsBody = null;
let portsETag = '';
let rebuildTimer = null;
let watching = false;

function invalidateState(reason) {
    if (reason) {
        console.log(`[data] change detected (${reason})`);
    }
    if (rebuildTimer) {
        return;
    }
    rebuildTimer = setTimeout(() => {
        rebuildTimer = null;
        try {
            rebuildState();
        } catch (error) {
            console.log(`[data] rebuild failed: ${error.message}`);
        }
    }, 800);
    rebuildTimer.unref();
}

function startChangeWatching() {
    // Recursive fs.watch storms on Linux mounts (inotify setup over gRPC-FUSE
    // with 1500+ dirs blocks the event loop), so only Windows gets recursive.
    const recursive = process.platform === 'win32';
    try {
        const watcher = fs.watch(PORTS_ROOT, { recursive }, (event, filename) => {
            const name = String(filename || '');
            // Only metadata changes affect the generated indexes.
            if (name && !/(port\.json|gameinfo\.xml|port\.md|cover|screenshot)$/i.test(name)) {
                return;
            }
            invalidateState(name);
        });
        watcher.on('error', () => {
            watching = false;
            console.log('[data] fs.watch error; falling back to periodic name scan');
        });
        watching = true;
        console.log(`[data] watching for changes (${recursive ? 'recursive' : 'root only'}): ${PORTS_ROOT}`);
    } catch (error) {
        console.log(`[data] fs.watch unavailable (${error.message}); falling back to periodic name scan`);
    }
    // Fallback: compare directory names every 60s. Deliberately cheap (single
    // readdir) so it stays fast even on slow network mounts where a full
    // mtime scan of 1500+ ports would block the event loop.
    let knownNames = null;
    setInterval(() => {
        if (watching || !fs.existsSync(PORTS_ROOT)) {
            return;
        }
        try {
            const names = fs.readdirSync(PORTS_ROOT).sort().join('\n');
            if (knownNames === null) {
                knownNames = names;
            } else if (names !== knownNames) {
                knownNames = names;
                invalidateState('directory names changed');
            }
        } catch (error) {
            // ignore transient fs errors
        }
    }, 60000).unref();
}

const json = (res, value) => {
    const body = Buffer.from(JSON.stringify(value));
    res.writeHead(200, { 'Content-Type': MIME['.json'], 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
};

function servePortsBody(req, res) {
    if (!portsBody) {
        const current = getState(false);
        portsBody = Buffer.from(JSON.stringify({ ports: current.ports, ratings: { max_range: 5 } }));
        portsETag = '"' + crypto.createHash('sha1').update(portsBody).digest('hex') + '"';
    }
    if (req.headers['if-none-match'] === portsETag) {
        res.writeHead(304, { ETag: portsETag });
        res.end();
        return;
    }
    res.writeHead(200, {
        'Content-Type': MIME['.json'],
        'Content-Length': portsBody.length,
        'Cache-Control': 'public, max-age=0, must-revalidate',
        ETag: portsETag,
    });
    res.end(portsBody);
}

function serveFile(res, file) {
    let stat;
    try {
        stat = fs.statSync(file);
    } catch (error) {
        return false;
    }
    if (!stat.isFile()) {
        return false;
    }

    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    // HTML must revalidate (nav/state changes fast); static assets are cacheable.
    const cacheable = /\.(css|js|png|jpe?g|gif|svg|woff2?|ico)$/i.test(file);
    res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': stat.size,
        'Cache-Control': cacheable ? 'public, max-age=86400' : 'no-store',
    });
    fs.createReadStream(file).pipe(res);
    return true;
}

function isInside(base, target) {
    const relative = path.relative(base, target);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function serveSite(res, pathname) {
    let rel = decodeURIComponent(pathname);

    if (rel === '/' || rel === '') {
        rel = '/index.html';
    }

    const attempts = [path.join(SITE, rel)];
    // GitHub Pages serves extensionless URLs (e.g. /rate-port) as .html.
    if (!path.extname(rel)) {
        attempts.push(path.join(SITE, `${rel}.html`));
    }

    for (const candidate of attempts) {
        if (isInside(SITE, candidate) && serveFile(res, candidate)) {
            return;
        }
    }

    // Site images such as no.image.png and default.jpg live in the repo root.
    const rootCandidate = path.join(ROOT, rel.replace(/^[/\\]+/, ''));
    if (path.dirname(rootCandidate) === ROOT && isInside(ROOT, rootCandidate) && serveFile(res, rootCandidate)) {
        return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
}

function servePortFile(res, encodedName, encodedFile) {
    const name = decodeURIComponent(encodedName);
    const file = decodeURIComponent(encodedFile);
    const current = getState(false);
    const dir = current.dirByName.get(name);

    if (!dir) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Unknown port');
        return;
    }

    const portDir = path.join(PORTS_ROOT, dir);
    const target = path.resolve(portDir, file);

    if (!isInside(portDir, target) || !serveFile(res, target)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
    }
}

// ============================================================================
// Port import: list drives, copy to an SD card or an SSH device, update gamelist
// ============================================================================

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > 8 * 1024 * 1024) {
                reject(new Error('request body too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try {
                resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
            } catch (error) {
                reject(new Error('invalid JSON body'));
            }
        });
        req.on('error', reject);
    });
}

function dirForPort(name) {
    const current = getState(false);
    const clean = String(name || '').replace(/\.zip$/i, '');
    return current.dirByName.get(name) || current.dirByName.get(clean) || null;
}

function firstLauncher(dirAbs) {
    try {
        const sh = fs.readdirSync(dirAbs).filter(f => f.toLowerCase().endsWith('.sh')).sort();
        return sh[0] || null;
    } catch (error) {
        return null;
    }
}

function readGameinfoFields(dirAbs) {
    const file = path.join(dirAbs, 'gameinfo.xml');
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        return {};
    }
    const pick = tag => {
        const m = new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>').exec(text);
        return m ? m[1].trim() : '';
    };
    return {
        path: pick('path'),
        name: pick('name'),
        desc: pick('desc'),
        image: pick('image'),
        releasedate: pick('releasedate'),
        developer: pick('developer'),
        publisher: pick('publisher'),
        genre: pick('genre'),
        players: pick('players'),
    };
}

function xmlEscape(value) {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function launcherFor(dirAbs, dirName, fields) {
    if (fields && fields.path) {
        return fields.path.replace(/^\.\//, '');
    }
    return firstLauncher(dirAbs) || (dirName + '.sh');
}

function imageMimeFromExt(file) {
    const ext = path.extname(file).toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg') {
        return 'image/jpeg';
    }
    if (ext === '.png') {
        return 'image/png';
    }
    if (ext === '.webp') {
        return 'image/webp';
    }
    if (ext === '.gif') {
        return 'image/gif';
    }
    return 'application/octet-stream';
}

function localImageUri(baseDir, imgRel) {
    if (!imgRel) {
        return '';
    }
    const rel = imgRel.replace(/^\.\//, '');
    const abs = path.join(baseDir, rel);
    try {
        const buf = fs.readFileSync(abs);
        return 'data:' + imageMimeFromExt(abs) + ';base64,' + buf.toString('base64');
    } catch (error) {
        return '';
    }
}

function findPortImage(dirAbs) {
    for (const name of ['cover.png', 'cover.jpg', 'cover.jpeg', 'screenshot.png', 'screenshot.jpg', 'screenshot.jpeg']) {
        const candidate = path.join(dirAbs, name);
        try {
            if (fs.statSync(candidate).isFile()) {
                return candidate;
            }
        } catch (error) {
            // not present
        }
    }
    return null;
}

function coverStem(srcDir, dirName) {
    const launcher = firstLauncher(srcDir) || (dirName + '.sh');
    return launcher.replace(/\.sh$/i, '');
}

function copyCoverLocal(srcDir, targetDir, dirName) {
    const image = findPortImage(srcDir);
    if (!image) {
        return '';
    }
    const stem = coverStem(srcDir, dirName);
    const ext = path.extname(image).toLowerCase();
    const imgDir = path.join(targetDir, 'images');
    try {
        fs.mkdirSync(imgDir, { recursive: true });
        fs.copyFileSync(image, path.join(imgDir, stem + ext));
    } catch (error) {
        return '';
    }
    return './images/' + stem + ext;
}

async function uploadCoverSsh(sftp, srcDir, remotePorts, dirName) {
    const image = findPortImage(srcDir);
    if (!image) {
        return '';
    }
    const stem = coverStem(srcDir, dirName);
    const ext = path.extname(image).toLowerCase();
    await sftpMkdirp(sftp, remotePorts + '/images');
    await sftpUploadFile(sftp, image, remotePorts + '/images/' + stem + ext);
    return './images/' + stem + ext;
}

function buildGameEntry(dirAbs, dirName, imageRel) {
    const fields = readGameinfoFields(dirAbs);
    const launcher = launcherFor(dirAbs, dirName, fields);
    const out = ['\t<game>', '\t\t<path>./' + xmlEscape(launcher) + '</path>'];
    if (fields.name) {
        out.push('\t\t<name>' + xmlEscape(fields.name) + '</name>');
    }
    if (fields.desc) {
        out.push('\t\t<desc>' + xmlEscape(fields.desc) + '</desc>');
    }
    out.push('\t\t<image>' + xmlEscape(imageRel || fields.image || ('./images/' + dirName + '.png')) + '</image>');
    for (const tag of ['releasedate', 'developer', 'publisher', 'genre', 'players']) {
        if (fields[tag]) {
            out.push('\t\t<' + tag + '>' + xmlEscape(fields[tag]) + '</' + tag + '>');
        }
    }
    out.push('\t</game>');
    return { launcher, fields, xml: out.join('\n') };
}

// Insert or replace the <game> block (matched by its <path>) in a gamelist.
function mergeGamelist(existing, entryXml, launcher) {
    let text = existing && existing.trim()
        ? existing
        : '<?xml version="1.0" encoding="utf-8"?>\n<gameList>\n</gameList>\n';
    const pathLit = xmlEscape('./' + launcher);
    const block = new RegExp('<game>\\s*<path>' + pathLit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s\\S]*?</game>');
    if (block.test(text)) {
        text = text.replace(block, entryXml.replace(/^\t/gm, ''));
    } else if (text.includes('</gameList>')) {
        text = text.replace('</gameList>', entryXml + '\n</gameList>');
    } else {
        text = text.trimEnd() + '\n' + entryXml + '\n';
    }
    return text;
}

function listPortsTargets(letter) {
    const base = letter.replace(/:$/, '') + ':\\';
    const targets = [];
    const push = dir => {
        try {
            if (fs.statSync(dir).isDirectory()) {
                targets.push(dir);
            }
        } catch (error) {
            // not a ports directory
        }
    };
    push(path.join(base, 'ports'));
    push(path.join(base, 'roms', 'ports'));
    try {
        for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
            if (entry.isDirectory() && /^roms\d*$/i.test(entry.name)) {
                push(path.join(base, entry.name, 'ports'));
            }
        }
    } catch (error) {
        // drive not ready
    }
    return [...new Set(targets)];
}

function listDrives() {
    const drives = [];
    for (let code = 65; code <= 90; code++) {
        const letter = String.fromCharCode(code);
        try {
            if (!fs.existsSync(letter + ':\\')) {
                continue;
            }
            drives.push({ letter: letter + ':', root: letter + ':\\', targets: listPortsTargets(letter) });
        } catch (error) {
            // inaccessible drive
        }
    }
    return drives;
}

function sshConnect(options) {
    const { Client } = require('ssh2');
    return new Promise((resolve, reject) => {
        const conn = new Client();
        conn.on('ready', () => resolve(conn));
        conn.on('error', reject);
        try {
            conn.connect({
                host: options.host,
                port: Number(options.port) || 22,
                username: options.username || 'ark',
                password: options.password || 'ark',
                readyTimeout: 12000,
                keepaliveInterval: 5000,
            });
        } catch (error) {
            reject(error);
        }
    });
}

function sshExec(conn, command) {
    return new Promise((resolve, reject) => {
        conn.exec(command, (error, stream) => {
            if (error) {
                return reject(error);
            }
            let stdout = '';
            let stderr = '';
            stream.on('data', d => { stdout += d; });
            stream.stderr.on('data', d => { stderr += d; });
            stream.on('close', code => resolve({ code, stdout, stderr }));
        });
    });
}

function sftpOpen(conn) {
    return new Promise((resolve, reject) => conn.sftp((error, sftp) => (error ? reject(error) : resolve(sftp))));
}

function sftpMkdirp(sftp, dir) {
    return new Promise(resolve => {
        sftp.mkdir(dir, error => {
            if (!error || error.code === 4) {
                return resolve();
            }
            sftp.stat(dir, statError => resolve(statError || null));
        });
    });
}

function sftpUploadFile(sftp, local, remote) {
    return new Promise((resolve, reject) => {
        sftp.fastPut(local, remote, { mode: 0o755 }, error => (error ? reject(error) : resolve()));
    });
}

async function sftpUploadDir(sftp, localDir, remoteDir) {
    await sftpMkdirp(sftp, remoteDir);
    for (const entry of fs.readdirSync(localDir, { withFileTypes: true })) {
        const local = path.join(localDir, entry.name);
        const remote = remoteDir + '/' + entry.name;
        if (entry.isDirectory()) {
            await sftpUploadDir(sftp, local, remote);
        } else if (entry.isFile()) {
            if (entry.name.toLowerCase().endsWith('.sh')) {
                let text = fs.readFileSync(local, 'utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
                if (!text.startsWith('#!')) {
                    text = '#!/bin/bash\n' + text;
                }
                await sftpWriteFile(sftp, remote, text);
            } else {
                await sftpUploadFile(sftp, local, remote);
            }
        }
    }
}

function sftpReadFile(sftp, remote) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        const stream = sftp.createReadStream(remote);
        stream.on('data', d => chunks.push(d));
        stream.on('error', reject);
        stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
}

function sftpWriteFile(sftp, remote, content) {
    return new Promise((resolve, reject) => {
        const stream = sftp.createWriteStream(remote);
        stream.on('error', reject);
        stream.on('close', () => resolve());
        stream.end(Buffer.from(content, 'utf8'));
    });
}

function sftpReadBuffer(sftp, remote) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        const stream = sftp.createReadStream(remote);
        stream.on('data', d => chunks.push(d));
        stream.on('error', reject);
        stream.on('end', () => resolve(Buffer.concat(chunks)));
    });
}

async function sshListRoms(conn) {
    const { stdout } = await sshExec(conn,
        'for d in /roms /roms[0-9]*; do if [ -d "$d" ]; then p="$d/ports"; [ -d "$p" ] && echo "$d|$p" || echo "$d|"; fi; done');
    const roms = [];
    for (const line of stdout.split('\n')) {
        const [root, ports] = line.trim().split('|');
        if (root) {
            roms.push({ root, ports: ports || null });
        }
    }
    if (!roms.some(r => r.root === '/roms')) {
        roms.unshift({ root: '/roms', ports: '/roms/ports' });
    }
    return roms;
}

// PortMaster installs the items listed in port.json into the ports root: the
// launcher .sh goes directly in ports/, the game data directory beside it.
function portItems(dirAbs) {
    const portJson = path.join(dirAbs, 'port.json');
    let items = [];
    try {
        const data = JSON.parse(fs.readFileSync(portJson, 'utf8'));
        if (Array.isArray(data.items)) {
            items = data.items.filter(item => typeof item === 'string' && item.trim());
        }
    } catch (error) {
        items = [];
    }
    if (!items.length) {
        try {
            for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
                if (entry.isDirectory()) {
                    items.push(entry.name + '/');
                } else if (entry.name.toLowerCase().endsWith('.sh')) {
                    items.push(entry.name);
                }
            }
        } catch (error) {
            items = [];
        }
    }
    return items;
}

function copyPortItems(srcDir, targetDir) {
    const copied = [];
    for (const item of portItems(srcDir)) {
        const rel = item.replace(/\/+$/, '');
        if (!rel) {
            continue;
        }
        const src = path.join(srcDir, rel);
        const dst = path.join(targetDir, rel);
        try {
            if (!fs.existsSync(src)) {
                continue;
            }
            if (fs.statSync(src).isFile() && rel.toLowerCase().endsWith('.sh')) {
                // PortMaster checkouts on Windows are CRLF; the handheld's bash
                // refuses "\r", so write launchers back with LF endings.
                let text = fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
                if (!text.startsWith('#!')) {
                    text = '#!/bin/bash\n' + text;
                }
                fs.rmSync(dst, { force: true });
                fs.writeFileSync(dst, text, 'utf8');
            } else {
                fs.rmSync(dst, { recursive: true, force: true });
                fs.cpSync(src, dst, { recursive: true });
            }
            copied.push(rel);
        } catch (error) {
            // skip unreadable item
        }
    }
    return copied;
}

async function handleImportLocal(req, res) {
    try {
        if (!fs.existsSync(PORTS_ROOT)) {
            return json(res, { ok: false, error: '游戏源未挂载（容器内 ' + PORTS_ROOT + ' 不存在），无法导入' });
        }
        const body = await readBody(req);
        const dir = dirForPort(body.name);
        if (!dir) {
            return json(res, { ok: false, error: 'unknown port: ' + body.name });
        }
        const target = String(body.target || '');
        if (!target || !fs.existsSync(target)) {
            return json(res, { ok: false, error: 'target ports directory not found: ' + target });
        }
        const srcDir = path.join(PORTS_ROOT, dir);
        const copied = copyPortItems(srcDir, target);
        const imageRel = copyCoverLocal(srcDir, target, dir);
        const entry = buildGameEntry(srcDir, dir, imageRel);
        const glPath = path.join(target, 'gamelist.xml');
        let existing = '';
        try {
            existing = fs.readFileSync(glPath, 'utf8');
        } catch (error) {
            existing = '';
        }
        fs.writeFileSync(glPath, mergeGamelist(existing, entry.xml, entry.launcher), 'utf8');
        return json(res, { ok: true, port: dir, target, gamelist: glPath, copied });
    } catch (error) {
        return json(res, { ok: false, error: error.message });
    }
}

async function handleSshTest(req, res) {
    let conn;
    try {
        const body = await readBody(req);
        conn = await sshConnect(body);
        const { stdout } = await sshExec(conn, 'cat /proc/device-tree/model 2>/dev/null | tr -d "\\000"; echo; uname -m');
        return json(res, { ok: true, info: stdout.replace(/\u0000/g, '').trim() });
    } catch (error) {
        return json(res, { ok: false, error: error.message });
    } finally {
        if (conn) {
            conn.end();
        }
    }
}

async function handleSshRoms(req, res) {
    let conn;
    try {
        const body = await readBody(req);
        conn = await sshConnect(body);
        return json(res, { ok: true, roms: await sshListRoms(conn) });
    } catch (error) {
        return json(res, { ok: false, error: error.message });
    } finally {
        if (conn) {
            conn.end();
        }
    }
}

async function handleImportSsh(req, res) {
    let conn;
    try {
        if (!fs.existsSync(PORTS_ROOT)) {
            return json(res, { ok: false, error: '游戏源未挂载（容器内 ' + PORTS_ROOT + ' 不存在），无法导入' });
        }
        const body = await readBody(req);
        const dir = dirForPort(body.name);
        if (!dir) {
            return json(res, { ok: false, error: 'unknown port: ' + body.name });
        }
        const romsRoot = String(body.roms || '/roms').replace(/\/+$/, '');
        const remotePorts = romsRoot + '/ports';
        const srcDir = path.join(PORTS_ROOT, dir);
        conn = await sshConnect(body);
        const sftp = await sftpOpen(conn);
        await sftpMkdirp(sftp, remotePorts);
        for (const item of portItems(srcDir)) {
            const rel = item.replace(/\/+$/, '');
            if (!rel) {
                continue;
            }
            const src = path.join(srcDir, rel);
            if (!fs.existsSync(src)) {
                continue;
            }
            const remote = remotePorts + '/' + rel;
            if (fs.statSync(src).isDirectory()) {
                await sftpUploadDir(sftp, src, remote);
            } else {
                await sftpUploadFile(sftp, src, remote);
            }
        }
        const imageRel = await uploadCoverSsh(sftp, srcDir, remotePorts, dir);
        await sshExec(conn, 'find ' + shQuote(remotePorts) + ' -maxdepth 1 -name "*.sh" -exec chmod +x {} + 2>/dev/null || true');
        const entry = buildGameEntry(srcDir, dir, imageRel);
        const remoteGl = remotePorts + '/gamelist.xml';
        let existing = '';
        try {
            existing = await sftpReadFile(sftp, remoteGl);
        } catch (error) {
            existing = '';
        }
        await sftpWriteFile(sftp, remoteGl, mergeGamelist(existing, entry.xml, entry.launcher));
        return json(res, { ok: true, port: dir, remote: remotePorts, gamelist: remoteGl });
    } catch (error) {
        return json(res, { ok: false, error: error.message });
    } finally {
        if (conn) {
            conn.end();
        }
    }
}

async function handleSshRestartEs(req, res) {
    let conn;
    try {
        const body = await readBody(req);
        conn = await sshConnect(body);
        const { stdout, stderr } = await sshExec(conn,
            'sudo -n systemctl restart emulationstation 2>&1 || (pkill -f emulationstation && sleep 1); echo RESTARTED');
        return json(res, { ok: true, out: (stdout + stderr).trim().slice(-400) });
    } catch (error) {
        return json(res, { ok: false, error: error.message });
    } finally {
        if (conn) {
            conn.end();
        }
    }
}

// ===== Installed games management (list / delete, local or SSH) =====
function readGamelistGamesFromText(text) {
    const games = [];
    const re = /<game>([\s\S]*?)<\/game>/g;
    let m;
    while ((m = re.exec(text))) {
        const block = m[1];
        const pathM = /<path>([\s\S]*?)<\/path>/.exec(block);
        if (!pathM) {
            continue;
        }
        const nameM = /<name>([\s\S]*?)<\/name>/.exec(block);
        const descM = /<desc>([\s\S]*?)<\/desc>/.exec(block);
        const imgM = /<image>([\s\S]*?)<\/image>/.exec(block);
        games.push({
            name: nameM ? nameM[1].trim() : pathM[1].trim(),
            path: pathM[1].trim(),
            desc: descM ? descM[1].trim() : '',
            image: imgM ? imgM[1].trim() : '',
        });
    }
    return games;
}

function readGamelistGames(file) {
    try {
        return readGamelistGamesFromText(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        return [];
    }
}

// Pull the game data directory out of a launcher, e.g. GAMEDIR="/$directory/ports/gtavc".
function parseDataDirs(text) {
    const dirs = [];
    const push = dir => {
        if (dir && dir !== '.' && dir !== '..' && !dirs.includes(dir)) {
            dirs.push(dir);
        }
    };
    let m;
    const re1 = /GAMEDIR\s*=\s*"?[^"\n]*?\/ports\/([^"\s\/]+)\/?/g;
    while ((m = re1.exec(text))) {
        push(m[1]);
    }
    const re2 = /GAMEDIR\s*=\s*"?(?:\$\{?SCRIPT_DIR\}?|\.)\/([^"\s\/]+)\/?/g;
    while ((m = re2.exec(text))) {
        push(m[1]);
    }
    return dirs;
}

function shQuote(value) {
    return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function removeGameFromText(text, gamePath) {
    const lit = gamePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('<game>\\s*<path>' + lit + '[\\s\\S]*?</game>[ \\t]*\\r?\\n?', 'g');
    return text.replace(re, '');
}

async function handleManageLocalList(req, res) {
    try {
        const body = await readBody(req);
        const target = String(body.target || '');
        if (!target || !fs.existsSync(target)) {
            return json(res, { ok: false, error: '目标 ports 目录不存在' });
        }
        const games = readGamelistGames(path.join(target, 'gamelist.xml')).map(game => {
            const rel = game.path.replace(/^\.\//, '');
            const shAbs = path.join(target, rel);
            const exists = fs.existsSync(shAbs);
            let dirs = [];
            if (exists) {
                try {
                    dirs = parseDataDirs(fs.readFileSync(shAbs, 'utf8'));
                } catch (error) {
                    dirs = [];
                }
                if (!dirs.length) {
                    dirs = [path.basename(rel).replace(/\.sh$/i, '')];
                }
                dirs = dirs.filter(d => fs.existsSync(path.join(target, d)));
            }
            return { name: game.name, path: game.path, shExists: exists, dirs, desc: game.desc, image: localImageUri(target, game.image) };
        });
        return json(res, { ok: true, games });
    } catch (error) {
        return json(res, { ok: false, error: error.message });
    }
}

async function handleManageLocalDelete(req, res) {
    try {
        const body = await readBody(req);
        const target = String(body.target || '');
        const name = String(body.name || '');
        const gl = path.join(target, 'gamelist.xml');
        let text = '';
        try {
            text = fs.readFileSync(gl, 'utf8');
        } catch (error) {
            text = '';
        }
        const gamePath = String(body.path || '');
        const all = readGamelistGamesFromText(text);
        const game = gamePath ? all.find(g => g.path === gamePath) : all.find(g => g.name === name);
        if (!game) {
            return json(res, { ok: false, error: 'gamelist 中没有该游戏' });
        }
        const rel = game.path.replace(/^\.\//, '');
        const shAbs = path.join(target, rel);
        let dirs = [];
        if (fs.existsSync(shAbs)) {
            try {
                dirs = parseDataDirs(fs.readFileSync(shAbs, 'utf8'));
            } catch (error) {
                dirs = [];
            }
            if (!dirs.length) {
                dirs = [path.basename(rel).replace(/\.sh$/i, '')];
            }
        }
        const removed = [];
        if (fs.existsSync(shAbs)) {
            fs.rmSync(shAbs, { force: true });
            removed.push(rel);
        }
        for (const dir of dirs) {
            const abs = path.join(target, dir);
            if (fs.existsSync(abs)) {
                fs.rmSync(abs, { recursive: true, force: true });
                removed.push(dir);
            }
        }
        fs.writeFileSync(gl, removeGameFromText(text, game.path), 'utf8');
        return json(res, { ok: true, removed });
    } catch (error) {
        return json(res, { ok: false, error: error.message });
    }
}

async function handleManageSshList(req, res) {
    let conn;
    try {
        const body = await readBody(req);
        const portsDir = String(body.roms || '/roms').replace(/\/+$/, '') + '/ports';
        conn = await sshConnect(body);
        const sftp = await sftpOpen(conn);
        let text = '';
        try {
            text = await sftpReadFile(sftp, portsDir + '/gamelist.xml');
        } catch (error) {
            text = '';
        }
        const parsed = readGamelistGamesFromText(text);
        const games = await Promise.all(parsed.map(async game => {
            let image = '';
            if (game.image) {
                const rel = game.image.replace(/^\.\//, '');
                try {
                    const buf = await sftpReadBuffer(sftp, portsDir + '/' + rel);
                    image = 'data:' + imageMimeFromExt(rel) + ';base64,' + buf.toString('base64');
                } catch (error) {
                    image = '';
                }
            }
            return { name: game.name, path: game.path, desc: game.desc, image };
        }));
        return json(res, { ok: true, games });
    } catch (error) {
        return json(res, { ok: false, error: error.message });
    } finally {
        if (conn) {
            conn.end();
        }
    }
}

async function handleManageSshDelete(req, res) {
    let conn;
    try {
        const body = await readBody(req);
        const name = String(body.name || '');
        const portsDir = String(body.roms || '/roms').replace(/\/+$/, '') + '/ports';
        conn = await sshConnect(body);
        const sftp = await sftpOpen(conn);
        let text = '';
        try {
            text = await sftpReadFile(sftp, portsDir + '/gamelist.xml');
        } catch (error) {
            text = '';
        }
        const gamePath = String(body.path || '');
        const all = readGamelistGamesFromText(text);
        const game = gamePath ? all.find(g => g.path === gamePath) : all.find(g => g.name === name);
        if (!game) {
            return json(res, { ok: false, error: 'gamelist 中没有该游戏' });
        }
        const rel = game.path.replace(/^\.\//, '');
        const shRemote = portsDir + '/' + rel;
        let dirs = [];
        try {
            dirs = parseDataDirs(await sftpReadFile(sftp, shRemote));
        } catch (error) {
            dirs = [];
        }
        if (!dirs.length) {
            dirs = [path.basename(rel).replace(/\.sh$/i, '')];
        }
        const targets = [shRemote].concat(dirs.map(d => portsDir + '/' + d));
        const { code, stderr } = await sshExec(conn, 'rm -rf ' + targets.map(shQuote).join(' '));
        if (code !== 0 && stderr) {
            return json(res, { ok: false, error: stderr.trim() });
        }
        await sftpWriteFile(sftp, portsDir + '/gamelist.xml', removeGameFromText(text, game.path));
        return json(res, { ok: true, removed: [rel].concat(dirs) });
    } catch (error) {
        return json(res, { ok: false, error: error.message });
    } finally {
        if (conn) {
            conn.end();
        }
    }
}

const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    const importPost = req.method === 'POST' && (
        pathname === '/api/import/local' || pathname === '/api/import/ssh' ||
        pathname === '/api/ssh/test' || pathname === '/api/ssh/roms' ||
        pathname === '/api/ssh/restart-es' ||
        pathname === '/api/manage/local/list' || pathname === '/api/manage/local/delete' ||
        pathname === '/api/manage/ssh/list' || pathname === '/api/manage/ssh/delete');

    if (req.method !== 'GET' && req.method !== 'HEAD' && !importPost) {
        res.writeHead(405);
        res.end();
        return;
    }

    if (pathname === '/api/import/drives') {
        return json(res, { drives: listDrives() });
    }
    if (importPost) {
        if (pathname === '/api/import/local') return handleImportLocal(req, res);
        if (pathname === '/api/import/ssh') return handleImportSsh(req, res);
        if (pathname === '/api/ssh/test') return handleSshTest(req, res);
        if (pathname === '/api/ssh/roms') return handleSshRoms(req, res);
        if (pathname === '/api/ssh/restart-es') return handleSshRestartEs(req, res);
        if (pathname === '/api/manage/local/list') return handleManageLocalList(req, res);
        if (pathname === '/api/manage/local/delete') return handleManageLocalDelete(req, res);
        if (pathname === '/api/manage/ssh/list') return handleManageSshList(req, res);
        if (pathname === '/api/manage/ssh/delete') return handleManageSshDelete(req, res);
    }

    if (pathname === '/api/health') {
        const current = getState(false);
        return json(res, { ok: true, ports: current.portCount, skipped: current.skipped, portsRoot: PORTS_ROOT });
    }

    if (pathname === '/api/ports.json') {
        if (url.searchParams.get('refresh') === '1') {
            rebuildState();
        }
        return servePortsBody(req, res);
    }

    if (pathname === '/api/port_stats.json') {
        return json(res, { ports: {} });
    }

    if (pathname === '/api/porters.json') {
        return json(res, getState(false).porters);
    }

    if (pathname === '/api/device_info.json') {
        return json(res, getState(false).deviceInfo);
    }

    const portFile = /^\/api\/ports\/([^/]+)\/(.+)$/.exec(pathname);
    if (portFile) {
        return servePortFile(res, portFile[1], portFile[2]);
    }

    return serveSite(res, pathname);
});

server.listen(PORT, () => {
    const current = getState(true);
    startChangeWatching();
    console.log(`PortMaster website: http://localhost:${PORT}/`);
    console.log(`  site:  ${SITE}`);
    console.log(`  ports: ${PORTS_ROOT}`);
    console.log(`  data:  http://localhost:${PORT}/api/ports.json (${current.portCount} ports)`);
});
