/* ========= THEMES: seasonal themes and their calendar =========
   One place that says which holiday themes exist and when they are
   available. The base look «void» is always there and is not listed here.

   A theme is offered in settings → interface → theme only inside its window;
   outside it the theme is simply gone (the app looks plain void). When no
   seasonal theme is available the whole «theme» setting is hidden: there is
   nothing to choose.

   The user's choice is VoidSettings theme:
     ""      — by calendar: the available theme is on (the default)
     "void"  — always plain
     "<id>"  — that theme, whenever it is available (it stays chosen for
               next year; out of its window the app is plain)

   Adding a theme:
     1. an entry below: id, name, from/to ("MM-DD", inclusive, local time; a
        window may wrap the new year), optional phases (named sub-windows,
        e.g. hats only from dec 15), preview (svg for the settings card);
     2. its own js/css that starts only when `VoidThemes.isOn(id)` and
        re-checks on «void:theme-changed» (see js/season.js for the pattern).

   Dev: ?theme=<id> forces that theme available (?ny is kept for «nye»). */
(function () {
    "use strict";

    const THEMES = [
        {
            id: "nye",
            name: "ho-ho-ho!",
            from: "12-01",
            to: "01-15",
            phases: { hats: ["12-15", "01-15"] },
            /* same hat / garland / snow that js/season.js draws, in miniature */
            preview: `<svg viewBox="-32 0 204 58" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
                <g class="theme-prev-snow">
                    <circle cx="14" cy="20" r=".9"/><circle cx="31" cy="40" r=".7"/><circle cx="44" cy="24" r="1.2"/>
                    <circle cx="101" cy="18" r=".8"/><circle cx="118" cy="35" r="1.1"/><circle cx="127" cy="22" r=".7"/>
                    <circle cx="90" cy="44" r=".7"/><circle cx="22" cy="47" r="1"/><circle cx="57" cy="47" r=".6"/>
                    <circle cx="-22" cy="30" r=".8"/><circle cx="-6" cy="44" r="1.1"/><circle cx="148" cy="42" r=".9"/><circle cx="162" cy="26" r=".7"/>
                </g>
                <path class="theme-prev-wire" d="M-36 9 C-32 12 -28 12 -24 9 S-16 6 -12 9 S-4 12 0 9 S8 6 12 9 S20 12 24 9 S32 6 36 9 S44 12 48 9 S56 6 60 9 S68 12 72 9 S80 6 84 9 S92 12 96 9 S104 6 108 9 S116 12 120 9 S128 6 132 9 S140 12 144 9 S152 6 156 9 S164 12 168 9 S176 6 180 9"/>
                <g class="theme-prev-bulbs">
                    <ellipse cx="12" cy="13.6" rx="1.5" ry="2.3" style="fill:#dea860"/>
                    <ellipse cx="36" cy="4.4" rx="1.5" ry="2.3" style="fill:#c9574a"/>
                    <ellipse cx="60" cy="13.6" rx="1.5" ry="2.3" style="fill:#5faa7a"/>
                    <ellipse cx="84" cy="4.4" rx="1.5" ry="2.3" style="fill:#8cb2d4"/>
                    <ellipse cx="108" cy="13.6" rx="1.5" ry="2.3" style="fill:#efe3c8"/>
                    <ellipse cx="132" cy="4.4" rx="1.5" ry="2.3" style="fill:#dea860"/>
                    <ellipse cx="-12" cy="4.4" rx="1.5" ry="2.3" style="fill:#efe3c8"/>
                    <ellipse cx="156" cy="13.6" rx="1.5" ry="2.3" style="fill:#c9574a"/>
                </g>
                <circle class="theme-prev-ring" cx="70" cy="34" r="13"/>
                <circle class="theme-prev-dot" cx="70" cy="34" r="2"/>
                <g transform="rotate(-9 70 34) translate(57 21) scale(.26)">
                    <path class="ny-hat-body" d="M9.9 13.9 C9 -16 24 -42 50 -48 C72 -53 92 -43 99.5 -19 C92 -28 81 -31 73 -24 C79 -10 86 1 90.1 13.9 A54 54 0 0 0 9.9 13.9Z"/>
                    <path class="ny-hat-fur" d="M1.7 16.2 A59 59 0 0 1 98.3 16.2 A7.5 7.5 0 0 1 86 25 A44 44 0 0 0 14 25 A7.5 7.5 0 0 1 1.7 16.2Z"/>
                    <circle class="ny-hat-pom" cx="99" cy="-16" r="9.5"/>
                </g>
                <path class="theme-prev-drift" d="M-32 58 V55 C-18 53.5 -6 54.6 8 54 S26 54.5 40 54 S66 52.5 82 54 S112 55 124 53.5 S150 54.2 172 54.5 V58Z"/>
            </svg>`,
        },
    ];

    const byId = new Map(THEMES.map(t => [t.id, t]));
    const params = new URLSearchParams(location.search);
    const forced = new Set([params.get("theme"), params.has("ny") ? "nye" : null].filter(id => byId.has(id)));

    /* "MM-DD" → MMDD; a window wraps the new year when from > to */
    const md = s => { const [m, d] = s.split("-").map(Number); return m * 100 + d; };
    const today = d => (d.getMonth() + 1) * 100 + d.getDate();
    function inWindow(from, to, d) {
        const x = today(d), a = md(from), b = md(to);
        return a <= b ? x >= a && x <= b : x >= a || x <= b;
    }

    const get = id => byId.get(id) || null;
    function isAvailable(id, d = new Date()) {
        const t = byId.get(id);
        return !!t && (forced.has(id) || inWindow(t.from, t.to, d));
    }
    const available = (d = new Date()) => THEMES.filter(t => isAvailable(t.id, d));

    /* the theme that is on right now, or null for plain void */
    function current(d = new Date()) {
        const pick = window.VoidSettings?.getTheme?.() || "";
        if (pick === "void") return null;
        if (pick && isAvailable(pick, d)) return pick;
        if (pick) return null;                      // chosen theme is out of season
        return available(d)[0]?.id || null;         // by calendar
    }
    const isOn = (id, d = new Date()) => current(d) === id;

    /* a named sub-window of a theme (e.g. nye hats); forced themes get all phases */
    function inPhase(id, phase, d = new Date()) {
        const w = byId.get(id)?.phases?.[phase];
        return !!w && (forced.has(id) || inWindow(w[0], w[1], d));
    }

    window.VoidThemes = { list: THEMES, get, isAvailable, available, current, isOn, inPhase, inWindow };
})();
