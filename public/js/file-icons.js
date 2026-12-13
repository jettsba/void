/* File-type icons for chat attachments (pending chips and file cards).
   Documents: a sheet with a folded corner and a glyph inside; media get a
   frame (image, video) or stand alone (audio note, archive box with a lid
   — what SF Symbols / Adwaita draw at this size, a zipper turns to mush —
   and the app cube).
   Monoline per rules/VOID_STYLE_GUIDE.md §6: stroke 1.4, round caps and
   joins, currentColor; size comes from CSS. */
(() => {
    "use strict";

    /* sheet: x 5.6–19, y 3–21; glyphs inside it center on x 12.3 (the
       sheet's own middle, not the viewBox's) and y 14.5, under the fold */
    const SHEET = '<path d="M7 3h7l5 5v11.6a1.4 1.4 0 0 1-1.4 1.4H7a1.4 1.4 0 0 1-1.4-1.4V4.4A1.4 1.4 0 0 1 7 3z"/><path d="M14 3v3.6A1.4 1.4 0 0 0 15.4 8H19"/>';
    const FRAME = '<rect x="4" y="4" width="16" height="16" rx="2.2"/>';

    /* [own outline?, glyph] — media and apps read better without the sheet */
    const ICON = {
        file: [SHEET, ""],
        text: [SHEET, '<path d="M8.8 12h6.4M8.8 14.8h6.4M8.8 17.6h3.6"/>'],
        table: [SHEET, '<rect x="8.6" y="11" width="7.4" height="7" rx=".8"/><path d="M8.6 14.5h7.4M12.3 11v7"/>'],
        code: [SHEET, '<path d="M10.4 12.8l-1.7 1.7 1.7 1.7M14.2 12.8l1.7 1.7-1.7 1.7"/>'],
        archive: ["", '<rect x="4" y="4.6" width="16" height="4" rx="1.2"/><path d="M5.4 8.6v9a1.4 1.4 0 0 0 1.4 1.4h10.4a1.4 1.4 0 0 0 1.4-1.4v-9M10.2 12.2h3.6"/>'],
        image: [FRAME, '<circle cx="15.2" cy="8.8" r="1.5"/><path d="M4.4 17l4.8-4.8 3.6 3.6 2.4-2.4 4.4 4.4"/>'],
        video: [FRAME, '<path d="M9.7 8.6v6.8l5.6-3.4z"/>'],
        audio: ["", '<circle cx="8" cy="17" r="2"/><circle cx="16.5" cy="15.5" r="2"/><path d="M10 17V7.2l8.5-2v10.3"/>'],
        app: ["", '<path d="M12 3.6l7.4 4.2v8.4L12 20.4l-7.4-4.2V7.8z"/><path d="M4.8 7.9L12 12l7.2-4.1M12 12v8.2"/>'],
    };

    const BY_EXT = {};
    const add = (type, exts) => exts.split(" ").forEach(e => { BY_EXT[e] = type; });
    add("image", "jpg jpeg png gif webp heic heif avif bmp tif tiff svg ico raw cr2 nef dng psd");
    add("video", "mp4 mov mkv webm avi m4v wmv flv 3gp mpg mpeg");
    add("audio", "mp3 wav m4a aac flac ogg oga opus wma aiff aif mid midi");
    add("archive", "zip rar 7z tar gz tgz bz2 xz zst lz iso cab");
    add("text", "txt md rtf doc docx odt pages pdf epub log tex");
    add("table", "xls xlsx csv tsv ods numbers");
    add("code", "js mjs cjs ts tsx jsx json html htm css scss py rb php java kt swift go rs c h cpp hpp cs sh bash zsh ps1 sql xml yml yaml toml ini lua dart vue");
    add("app", "exe msi dmg pkg app apk ipa deb rpm appimage bat cmd com scr jar msix");

    function typeOf(name, mime) {
        const m = /\.([a-z0-9]+)$/i.exec(name || "");
        const byExt = m && BY_EXT[m[1].toLowerCase()];
        if (byExt) return byExt;
        const mt = String(mime || "");
        if (mt.startsWith("image/")) return "image";
        if (mt.startsWith("video/")) return "video";
        if (mt.startsWith("audio/")) return "audio";
        if (mt.startsWith("text/")) return "text";
        return "file";
    }

    function svg(name, mime) {
        const [outline, glyph] = ICON[typeOf(name, mime)];
        return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${outline}${glyph}</svg>`;
    }

    window.VoidFileIcons = { typeOf, svg };
})();
