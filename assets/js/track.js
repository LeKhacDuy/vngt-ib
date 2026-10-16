/* =============================================
   VNGroup Tourist - measurement
   ---------------------------------------------
   Loaded on every page. Two jobs:

   1. Remember where a visitor came from (utm_* tags, ad click ids,
      the referring site and the first page they landed on), so a
      lead sent later records its source.
   2. Send events to Google Analytics 4: contact clicks (phone, email,
      WhatsApp, Messenger), any element with data-track="event_name",
      and the form submissions reported by inquiry.js.

   GA4 itself is only added by the build when GA_ID is set; without it
   every call here is a no-op apart from remembering the source.
   ============================================= */

window.VNGTTrack = (function () {
    const KEY = 'vngt_source';
    const PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid'];

    function read() {
        try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch (e) { return null; }
    }
    function write(v) {
        try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { /* private mode */ }
    }

    // A visit with campaign tags, or arriving from another site, replaces what was stored;
    // browsing inside the site keeps it.
    (function remember() {
        const q = new URLSearchParams(window.location.search);
        const tags = {};
        PARAMS.forEach(p => { if (q.get(p)) tags[p] = q.get(p).slice(0, 150); });
        let ref = '';
        try {
            if (document.referrer && new URL(document.referrer).host !== window.location.host) ref = document.referrer.slice(0, 300);
        } catch (e) { /* bad referrer */ }
        if (Object.keys(tags).length || ref || !read()) {
            write({ ...tags, referrer: ref, landing: window.location.pathname.slice(0, 300), at: new Date().toISOString() });
        }
    })();

    function source() {
        return read() || {};
    }

    function event(name, params) {
        if (typeof window.gtag === 'function') window.gtag('event', name, params || {});
    }

    // Contact links and data-track elements
    document.addEventListener('click', e => {
        const el = e.target.closest('a, button, [data-track]');
        if (!el) return;
        if (el.dataset.track) {
            const params = {};
            Object.keys(el.dataset).forEach(k => {
                if (k.startsWith('track') && k !== 'track') params[k.slice(5).toLowerCase()] = el.dataset[k];
            });
            event(el.dataset.track, params);
            return;
        }
        const href = el.getAttribute('href') || '';
        const method = href.startsWith('tel:') ? 'phone'
            : href.startsWith('mailto:') ? 'email'
            : /wa\.me|whatsapp\.com/.test(href) ? 'whatsapp'
            : /m\.me\//.test(href) ? 'messenger'
            : '';
        if (method) event('contact_click', { method, page: window.location.pathname });
    }, { capture: true });

    return { event, source };
})();
