/* footer.js — shared footer behaviour for the landing, privacy and info pages.
   Kept apart from landing.js so the light pages don't load the whole landing. */
/* ----------------------------------------------------------------------------
   Footer «info» picker: the button toggles data-open; outside click and Esc
   close it, like the download menu.
   ---------------------------------------------------------------------------- */
(function initFooterInfo() {
    function init() {
        const info = document.querySelector('[data-info]');
        if (!info) return;
        const toggle = info.querySelector('.info-toggle');
        const set = (open) => {
            info.dataset.open = String(open);
            toggle.setAttribute('aria-expanded', String(open));
        };
        toggle.addEventListener('click', () => set(info.dataset.open !== 'true'));
        document.addEventListener('click', (e) => {
            if (info.dataset.open === 'true' && !info.contains(e.target)) set(false);
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && info.dataset.open === 'true') {
                set(false);
                toggle.focus();
            }
        });
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
