/* Folder dropped on the window → one .zip named after the folder, the way
   Telegram does it. The folder itself is the archive's top entry, so
   unpacking gives the same folder back. No library: a plain zip writer
   (UTF-8 names, deflate via CompressionStream where the browser has it,
   stored otherwise). Sizes stay far below zip64: the chat caps a file at
   CHAT_MAX_FILE_MB, and the raw total is checked before anything is read. */
(() => {
    "use strict";

    const SKIP = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);
    /* already compressed: deflate only burns CPU on these */
    const PACKED = /\.(zip|7z|rar|gz|tgz|bz2|xz|zst|jpe?g|png|gif|webp|heic|avif|mp4|mov|mkv|webm|mp3|m4a|aac|ogg|opus|flac|pdf|docx|xlsx|pptx|apk|dmg)$/i;
    const MAX_ENTRIES = 65000;

    const CRC_TABLE = (() => {
        const t = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
            t[n] = c >>> 0;
        }
        return t;
    })();

    function crc32(bytes) {
        let c = 0xFFFFFFFF;
        for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
        return (c ^ 0xFFFFFFFF) >>> 0;
    }

    function fail(code) { const e = new Error(code); e.code = code; return e; }

    /* readEntries hands out batches (100 in Chrome) until an empty one */
    function readAll(dir) {
        const reader = dir.createReader();
        const out = [];
        return new Promise((resolve, reject) => {
            const next = () => reader.readEntries((batch) => {
                if (!batch.length) return resolve(out);
                out.push(...batch);
                next();
            }, reject);
            next();
        });
    }

    const fileOf = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));

    async function walk(dir, path, out, budget, signal) {
        if (signal?.aborted) throw fail("aborted");
        out.push({ path: path + "/", dir: true });
        const children = await readAll(dir);
        children.sort((a, b) => a.name.localeCompare(b.name));
        for (const ch of children) {
            if (SKIP.has(ch.name)) continue;
            if (out.length >= MAX_ENTRIES) throw fail("tooBig");
            if (ch.isDirectory) { await walk(ch, path + "/" + ch.name, out, budget, signal); continue; }
            if (!ch.isFile) continue;
            const file = await fileOf(ch);
            budget.left -= file.size;
            if (budget.left < 0) throw fail("tooBig");
            out.push({ path: path + "/" + ch.name, file });
        }
    }

    async function deflate(bytes) {
        if (typeof CompressionStream !== "function") return null;
        try {
            const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
            return new Uint8Array(await new Response(stream).arrayBuffer());
        } catch (_) { return null; }
    }

    function dosTime(ms) {
        const d = new Date(ms || Date.now());
        const y = Math.max(1980, d.getFullYear());
        return {
            time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
            date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
        };
    }

    /* onProgress(0..1) by bytes packed; signal (AbortSignal) is checked
       between files and rejects with code "aborted". */
    async function zipFolder(dirEntry, maxBytes, { onProgress, signal } = {}) {
        const items = [];
        const budget = { left: maxBytes };
        await walk(dirEntry, dirEntry.name, items, budget, signal);
        if (!items.some(it => !it.dir)) throw fail("empty");
        const total = maxBytes - budget.left;
        let done = 0;
        onProgress?.(0);

        const enc = new TextEncoder();
        const parts = [];
        const central = [];
        let offset = 0;

        for (const it of items) {
            if (signal?.aborted) throw fail("aborted");
            const name = enc.encode(it.path);
            const { time, date } = dosTime(it.file?.lastModified);
            let raw = new Uint8Array(0), data = raw, method = 0, crc = 0;
            if (!it.dir) {
                raw = new Uint8Array(await it.file.arrayBuffer());
                crc = crc32(raw);
                data = raw;
                if (raw.length > 64 && !PACKED.test(it.path)) {
                    const z = await deflate(raw);
                    if (z && z.length < raw.length) { data = z; method = 8; }
                }
            }

            const lh = new DataView(new ArrayBuffer(30));
            lh.setUint32(0, 0x04034b50, true);
            lh.setUint16(4, 20, true);
            lh.setUint16(6, 0x0800, true);          // names are UTF-8
            lh.setUint16(8, method, true);
            lh.setUint16(10, time, true);
            lh.setUint16(12, date, true);
            lh.setUint32(14, crc, true);
            lh.setUint32(18, data.length, true);
            lh.setUint32(22, raw.length, true);
            lh.setUint16(26, name.length, true);
            parts.push(lh, name, data);

            const ch = new DataView(new ArrayBuffer(46));
            ch.setUint32(0, 0x02014b50, true);
            ch.setUint16(4, 20, true);
            ch.setUint16(6, 20, true);
            ch.setUint16(8, 0x0800, true);
            ch.setUint16(10, method, true);
            ch.setUint16(12, time, true);
            ch.setUint16(14, date, true);
            ch.setUint32(16, crc, true);
            ch.setUint32(20, data.length, true);
            ch.setUint32(24, raw.length, true);
            ch.setUint16(28, name.length, true);
            ch.setUint32(38, it.dir ? 0x10 : 0, true); // MS-DOS directory bit
            ch.setUint32(42, offset, true);
            central.push(ch, name);

            offset += 30 + name.length + data.length;
            if (!it.dir) {
                done += raw.length;
                onProgress?.(total ? done / total : 1);
            }
        }

        const cdSize = central.reduce((n, p) => n + p.byteLength, 0);
        const end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, 0x06054b50, true);
        end.setUint16(8, items.length, true);
        end.setUint16(10, items.length, true);
        end.setUint32(12, cdSize, true);
        end.setUint32(16, offset, true);

        return new File([...parts, ...central, end], dirEntry.name + ".zip",
            { type: "application/zip", lastModified: Date.now() });
    }

    /* Must run inside the drop handler: the items die once it returns. */
    function entriesOf(dataTransfer) {
        return Array.from(dataTransfer?.items || [])
            .map(it => (it.kind === "file" && it.webkitGetAsEntry) ? it.webkitGetAsEntry() : null)
            .filter(Boolean);
    }

    window.VoidFolderZip = { entriesOf, zipFolder, fileOf };
})();
