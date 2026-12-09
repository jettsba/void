/* Lab: the developer's message (lab/announce.html). Drives the framed app's
   VoidAnnounce in dev mode: nothing is sent, nothing is marked as seen. */
(function () {
    "use strict";

    const $ = id => document.getElementById(id);
    const lab = document.querySelector(".lab");
    const frame = $("app");
    const win = () => frame.contentWindow;
    let kind = "short";
    let seq = 0;

    function syncCount() {
        const max = kind === "long" ? 4000 : 400;
        const n = $("text").value.length;
        $("count").textContent = `${n} / ${max}`;
        $("count").style.color = n > max ? "#e08a7a" : "";
    }

    $("kind").addEventListener("click", e => {
        const b = e.target.closest("[data-v]");
        if (!b) return;
        kind = b.dataset.v;
        lab.dataset.kind = kind;
        $("kind").querySelectorAll("button").forEach(x => x.classList.toggle("is-on", x === b));
        syncCount();
    });
    $("text").addEventListener("input", syncCount);

    /* the same limits the server applies (lib/announce.js) */
    function message() {
        const max = kind === "long" ? 4000 : 400;
        return {
            id: "lab-" + (++seq),
            kind,
            title: $("title").value.trim().slice(0, 80),
            modalTitle: kind === "long" ? $("modalTitle").value.trim().slice(0, 80) : "",
            text: $("text").value.trim().slice(0, max),
            repeat: Math.min(10, Math.max(1, Math.round(+$("repeat").value || 3))),
            exp: Date.now() + 2 * 3600 * 1000,
        };
    }

    $("show").addEventListener("click", () => {
        const A = win()?.VoidAnnounce;
        if (!A) return;
        if (!A.show(message(), { dev: true })) $("count").textContent = "нужны заголовок и текст";
    });
    $("hide").addEventListener("click", () => win()?.VoidAnnounce?.close());

    document.querySelectorAll("[data-theme]").forEach(b => b.addEventListener("click", () => {
        win()?.VoidSettings?.setTheme?.(b.dataset.theme === "ny" ? "nye" : "void");
    }));
    $("lang").addEventListener("click", () => {
        const S = win()?.VoidSettings;
        if (!S) return;
        const next = (S.getLang?.() || "ru").startsWith("ru") ? "en" : "ru";
        S.setLang(next);
        $("lang").textContent = next === "ru" ? "en" : "ru";
    });

    syncCount();
})();
