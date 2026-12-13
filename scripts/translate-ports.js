#!/usr/bin/env node
'use strict';

// Batch translator for the local PortMaster ports checkout.
//
// It translates attr.title / attr.desc in ports/<name>/port.json and the
// matching <name> / <desc> in ports/<name>/gameinfo.xml (what handheld
// launchers display). Originals are saved in i18n-state.json so the change
// can be reviewed or rolled back.
//
// Commands:
//   status              Show translated / pending counts.
//   export [size] [out] Write the next batch to translate (default 50).
//   apply <file>        Apply a translation JSON: { key: { title, desc } }.
//   verify              Check that translated entries contain Chinese text.
//   rollback            Restore all original titles/descriptions.
//   auto                Optional: translate everything through an
//                       OpenAI-compatible chat completions API. Needs
//                       TRANSLATE_API_URL and TRANSLATE_API_KEY.
//
// Extra gameinfo.xml blocks (ports defining several games) get keys like
// "darkplaces#2" so every displayed name/description can be translated.

const fs = require('fs');
const path = require('path');

const SCRIPT_DIR = __dirname;
const PORTS_ROOT = path.resolve(SCRIPT_DIR, '..', '..', 'PortMaster-New', 'ports');
const STATE_FILE = path.join(SCRIPT_DIR, 'i18n-state.json');
const DEFAULT_BATCH = path.join(SCRIPT_DIR, 'i18n-batch.json');
const CJK = /[\u3400-\u9fff]/;

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        return null;
    }
}

function indentOf(text) {
    const match = /\{[\r\n]+([ \t]+)/.exec(text);
    return match ? match[1] : '    ';
}

function writeJson(file, value, indent, trailingNewline = true) {
    const text = `${JSON.stringify(value, null, indent || '    ')}${trailingNewline ? '\n' : ''}`;
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
}

function xmlUnescape(value) {
    return value
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .replaceAll('&apos;', "'")
        .replaceAll('&amp;', '&');
}

function xmlEscape(value) {
    return String(value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&apos;');
}

function tag(block, name) {
    const match = new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`, 'i').exec(block);
    return match ? xmlUnescape(match[1].trim()) : '';
}

function setTag(block, name, value) {
    const pattern = new RegExp(`(<${name}>)[\\s\\S]*?(<\\/${name}>)`, 'i');
    if (!pattern.test(block)) {
        return block;
    }
    return block.replace(pattern, `$1${xmlEscape(value)}$2`);
}

function parseGameInfo(text) {
    const blocks = [];
    const re = /<game\b[^>]*>([\s\S]*?)<\/game>/gi;
    let match;
    while ((match = re.exec(text)) !== null) {
        blocks.push({
            start: match.index,
            end: match.index + match[0].length,
            raw: match[0],
            name: tag(match[0], 'name'),
            desc: tag(match[0], 'desc'),
            path: tag(match[0], 'path'),
        });
    }
    return blocks;
}

function state() {
    const existing = readJson(STATE_FILE);
    if (existing && existing.entries) {
        return existing;
    }
    return { version: 1, entries: {} };
}

function saveState(value) {
    writeJson(STATE_FILE, value, '    ');
}

function entry(key, data) {
    return {
        source: data.source,
        dir: data.dir,
        index: data.index ?? null,
        originalTitle: data.title,
        originalDesc: data.desc,
        originalDescMd: data.descMd ?? null,
        gameinfoIndex: data.gameinfoIndex ?? null,
        title: data.title,
        desc: data.desc,
        translated: false,
        reserved: false,
    };
}

function buildState() {
    const result = state();
    const entries = result.entries;

    for (const dir of fs.readdirSync(PORTS_ROOT).sort()) {
        const portFile = path.join(PORTS_ROOT, dir, 'port.json');
        if (!fs.existsSync(portFile)) {
            continue;
        }
        const infoFile = path.join(PORTS_ROOT, dir, 'gameinfo.xml');
        const portJson = readJson(portFile);
        const infoText = fs.existsSync(infoFile) ? fs.readFileSync(infoFile, 'utf8') : '';
        const blocks = infoText ? parseGameInfo(infoText) : [];

        if (!portJson || !portJson.attr) {
            continue;
        }

        const title = portJson.attr.title || dir;
        const desc = portJson.attr.desc || '';
        const descMd = portJson.attr.desc_md || null;

        // Find the gameinfo block that represents the port.json entry.
        const itemPaths = (portJson.items || []).map(item => String(item).replace(/^\.\//, '').replace(/\/$/, '').toLowerCase());
        let primary = blocks.findIndex(block =>
            block.name.toLowerCase() === title.toLowerCase() ||
            (block.path && itemPaths.includes(block.path.replace(/^\.\//, '').replace(/\/$/, '').toLowerCase()))
        );
        if (primary < 0 && blocks.length === 1) {
            primary = 0;
        }

        if (!entries[dir]) {
            entries[dir] = entry(dir, { source: 'port', dir, title, desc, descMd, gameinfoIndex: primary });
        }
        if (descMd && entries[dir].originalDescMd === null) {
            // Late-added markdown description: keep it for reference.
            entries[dir].originalDescMd = descMd;
        }

        for (let i = 0; i < blocks.length; i++) {
            if (i === primary) {
                continue;
            }
            const key = `${dir}#${i}`;
            if (!entries[key]) {
                entries[key] = entry(key, { source: 'gameinfo', dir, index: i, title: blocks[i].name, desc: blocks[i].desc });
            }
        }
    }

    saveState(result);
    return result;
}

function pendingEntries(current) {
    return Object.entries(current.entries).filter(([, value]) => !value.translated && !value.reserved);
}

function cmdStatus() {
    const current = state();
    const all = Object.values(current.entries);
    const done = all.filter(value => value.translated).length;
    const reserved = all.filter(value => !value.translated && value.reserved).length;
    console.log(`total=${all.length} translated=${done} reserved=${reserved} pending=${all.length - done - reserved}`);
    console.log(`state: ${STATE_FILE}`);
}

function cmdExport(sizeArg, outArg) {
    const size = Number(sizeArg) || 50;
    const out = path.resolve(process.cwd(), outArg || DEFAULT_BATCH);
    const current = buildState();
    const batch = Object.fromEntries(pendingEntries(current).slice(0, size).map(([key, value]) => [key, {
        title: value.title,
        desc: value.desc,
    }]));

    if (Object.keys(batch).length === 0) {
        console.log('Nothing pending. Everything is translated.');
        return;
    }

    for (const key of Object.keys(batch)) {
        current.entries[key].reserved = true;
    }
    saveState(current);
    writeJson(out, batch, '    ');
    console.log(`Wrote ${Object.keys(batch).length} entries to ${out}`);
}

function applyToPort(dir, value) {
    const file = path.join(PORTS_ROOT, dir, 'port.json');
    const text = fs.readFileSync(file, 'utf8');
    const json = JSON.parse(text);
    const current = state().entries[dir];

    json.attr.title = value.title;
    json.attr.desc = value.desc;
    if (current?.originalDescMd) {
        json.attr.desc_md = value.desc;
    }
    writeJson(file, json, indentOf(text), text.endsWith('\n'));
}

function applyToGameInfo(current, value) {
    const dir = current.dir;
    const file = path.join(PORTS_ROOT, dir, 'gameinfo.xml');
    if (!fs.existsSync(file)) {
        return;
    }

    const text = fs.readFileSync(file, 'utf8');
    const blocks = parseGameInfo(text);
    const infoIndex = current.source === 'port' ? current.gameinfoIndex : current.index;
    const block = infoIndex === null || infoIndex === undefined || infoIndex < 0 ? null : blocks[infoIndex];

    if (!block) {
        console.warn(`  warning: no gameinfo block for ${dir}#${current.index}`);
        return;
    }

    // Single-game files get their name/desc updated together with port.json;
    // extra blocks have their own translation key.
    const raw = block.raw;
    let updated = raw;
    if (current.source === 'port' || current.index !== null) {
        updated = setTag(updated, 'name', value.title);
    }
    if (value.desc !== undefined && (current.source === 'port' || current.index !== null)) {
        updated = setTag(updated, 'desc', value.desc);
    }

    if (updated === raw) {
        return;
    }

    fs.writeFileSync(file, text.slice(0, block.start) + updated + text.slice(block.end));
}

function cmdApply(fileArg) {
    if (!fileArg) {
        throw new Error('Usage: translate-ports.js apply <translations.json>');
    }
    const file = path.resolve(process.cwd(), fileArg);
    const batch = readJson(file);
    if (!batch || typeof batch !== 'object') {
        throw new Error(`Cannot read translations: ${file}`);
    }

    const current = state();
    let applied = 0;

    for (const [key, value] of Object.entries(batch)) {
        const record = current.entries[key];
        if (!record) {
            console.warn(`  warning: unknown key ${key}`);
            continue;
        }
        if (typeof value?.title !== 'string' || (value.desc !== undefined && typeof value.desc !== 'string')) {
            console.warn(`  warning: invalid translation for ${key}`);
            continue;
        }
        if (!CJK.test(value.title) && key.indexOf('#') === -1) {
            console.warn(`  warning: title for ${key} has no Chinese characters`);
        }

        const translated = { title: value.title, desc: value.desc ?? record.desc };

        if (record.source === 'port') {
            applyToPort(record.dir, translated);
        }
        applyToGameInfo(record, translated);

        record.title = translated.title;
        record.desc = translated.desc;
        record.translated = true;
        record.reserved = false;
        applied++;
    }

    saveState(current);
    console.log(`Applied ${applied} translations.`);
    cmdStatus();
}

function cmdVerify() {
    const current = state();
    const missing = Object.entries(current.entries)
        .filter(([, value]) => value.translated && (!CJK.test(value.title) || (value.desc && !CJK.test(value.desc))))
        .map(([key]) => key);
    const pending = pendingEntries(current).length;
    console.log(`pending=${pending} translatedWithoutChinese=${missing.length}`);
    if (missing.length) {
        console.log(missing.slice(0, 30).join(', '));
    }
}

function cmdRollback() {
    const current = state();
    let restored = 0;

    for (const [key, record] of Object.entries(current.entries)) {
        if (!record.translated) {
            continue;
        }
        const value = { title: record.originalTitle, desc: record.originalDesc };
        if (record.source === 'port') {
            applyToPort(record.dir, value);
        }
        applyToGameInfo(record, value);
        record.title = value.title;
        record.desc = value.desc;
        record.translated = false;
        record.reserved = false;
        restored++;
    }

    saveState(current);
    console.log(`Restored ${restored} entries.`);
}

function buildPrompt(batch) {
    return [
        'Translate the game names and descriptions in this JSON object into natural Simplified Chinese.',
        'Keep the same keys. Return JSON only, with exactly { "title": string, "desc": string } for every key.',
        'Keep well-known proper nouns and game titles recognizable; do not add explanations.',
        JSON.stringify(batch, null, 2),
    ].join('\n');
}

async function cmdAuto() {
    const apiUrl = process.env.TRANSLATE_API_URL;
    const apiKey = process.env.TRANSLATE_API_KEY;
    const model = process.env.TRANSLATE_MODEL || 'gpt-4o-mini';
    const size = Number(process.env.TRANSLATE_BATCH_SIZE) || 50;

    if (!apiUrl || !apiKey) {
        throw new Error('Set TRANSLATE_API_URL and TRANSLATE_API_KEY to use auto mode.');
    }

    for (let round = 1; ; round++) {
        const current = buildState();
        const items = pendingEntries(current).slice(0, size);
        if (items.length === 0) {
            console.log('All entries translated.');
            break;
        }

        const batch = Object.fromEntries(items.map(([key, value]) => [key, { title: value.title, desc: value.desc }]));
        console.log(`Round ${round}: ${items.length} entries`);

        const response = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({
                model,
                temperature: 0.2,
                messages: [{ role: 'user', content: buildPrompt(batch) }],
            }),
        });
        if (!response.ok) {
            throw new Error(`Translation API returned ${response.status}: ${await response.text()}`);
        }

        const payload = await response.json();
        const content = payload.choices?.[0]?.message?.content || '';
        const jsonText = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
        const translated = JSON.parse(jsonText);

        const out = path.join(SCRIPT_DIR, 'i18n-batch-auto.json');
        writeJson(out, translated, '    ');
        cmdApply(out);
    }
}

async function main() {
    const [command, ...args] = process.argv.slice(2);
    switch (command) {
        case 'status': return cmdStatus();
        case 'export': return cmdExport(args[0], args[1]);
        case 'apply': return cmdApply(args[0]);
        case 'verify': return cmdVerify();
        case 'rollback': return cmdRollback();
        case 'auto': return cmdAuto();
        default:
            throw new Error('Usage: translate-ports.js status|export|apply|verify|rollback|auto');
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
