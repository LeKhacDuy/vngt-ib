/* =============================================
   VNGroup Tourist - contact, booking and trip-planning forms
   ---------------------------------------------
   Forms post to the site's enquiry service (server/leads.mjs), which
   stores the request and notifies the team; the visitor then lands
   on /thank-you/. If the service cannot be reached, the form falls
   back to the visitor's email app with the message written out, and
   shows it with a Copy button, so a request is never silently lost.

   Markup:
     <form data-inquiry="Subject line" data-inquiry-type="booking|custom|contact">
     fields with name="" and data-label="" (label used in the fallback email);
     checkbox groups share a name and are sent comma-separated;
     <input name="website"> hidden from people: a trap for bots;
     [data-inquiry-error]  where problems are shown;
     [data-inquiry-sent]   fallback box, holding a <textarea> and a [data-inquiry-copy] button.
   ============================================= */

(function () {
    const EMAIL = 'info@vngrouptourist.com';
    const ENDPOINT = '/api/inquiry';
    const track = (name, params) => window.VNGTTrack && window.VNGTTrack.event(name, params);

    // Field values, checkbox groups joined, in form order.
    function values(form) {
        const out = {};
        form.querySelectorAll('[name]').forEach(el => {
            if (el.name === 'website') return;
            if ((el.type === 'checkbox' || el.type === 'radio') && !el.checked) return;
            const v = (el.value || '').trim();
            if (!v) return;
            out[el.name] = out[el.name] && el.type === 'checkbox' ? out[el.name] + ', ' + v : v;
        });
        return out;
    }

    function emailBody(form) {
        const lines = [];
        const seen = new Set();
        form.querySelectorAll('[name]').forEach(el => {
            if (el.name === 'website' || seen.has(el.name)) return;
            seen.add(el.name);
            const v = values(form)[el.name];
            if (!v) return;
            const label = el.dataset.label || el.name;
            lines.push(el.tagName === 'TEXTAREA' ? `\n${label}:\n${v}` : `${label}: ${v}`);
        });
        return lines.join('\n');
    }

    function showError(form, text) {
        const box = form.querySelector('[data-inquiry-error]');
        if (!box) { alert(text); return; }
        box.textContent = text;
        box.classList.remove('hidden');
        box.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }

    function fallback(form, subject) {
        const text = emailBody(form);
        window.location.href = `mailto:${EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
        const sent = form.querySelector('[data-inquiry-sent]');
        if (!sent) return;
        sent.classList.remove('hidden');
        const box = sent.querySelector('textarea');
        if (box) box.value = `To: ${EMAIL}\nSubject: ${subject}\n\n${text}`;
    }

    document.querySelectorAll('form[data-inquiry]').forEach(form => {
        const started = Date.now();
        let startedTracked = false;
        form.addEventListener('input', () => {
            if (startedTracked) return;
            startedTracked = true;
            track('form_start', { form_type: form.dataset.inquiryType });
        });

        form.addEventListener('submit', async e => {
            e.preventDefault();
            if (!form.reportValidity()) return;

            const data = values(form);
            if (!data.email && !data.phone) {
                showError(form, 'Please give us an email address or a phone/WhatsApp number so we can reply.');
                return;
            }
            const errorBox = form.querySelector('[data-inquiry-error]');
            if (errorBox) errorBox.classList.add('hidden');

            const type = form.dataset.inquiryType || 'contact';
            const subject = form.dataset.inquiry + (data.name ? ' - ' + data.name : '');
            const button = form.querySelector('[type="submit"]');
            const label = button ? button.textContent : '';
            if (button) { button.disabled = true; button.textContent = 'Sending...'; }

            const source = window.VNGTTrack ? window.VNGTTrack.source() : {};
            const payload = {
                ...source,
                ...data,
                type,
                website: (form.querySelector('[name="website"]') || {}).value || '',
                elapsed: Date.now() - started,
                page: window.location.pathname + window.location.search,
            };
            delete payload.at;

            try {
                const res = await fetch(ENDPOINT, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                });
                const json = await res.json().catch(() => ({}));
                if (res.ok && json.ok) {
                    track('generate_lead', { form_type: type, tour: data.tour || '' });
                    window.location.href = `/thank-you/?type=${encodeURIComponent(type)}&ref=${encodeURIComponent(json.id || '')}`;
                    return;
                }
                if (res.status === 400 && json.error) {
                    showError(form, json.error);
                } else {
                    // Service down or rate-limited: do not lose the request.
                    track('form_fallback', { form_type: type, status: res.status });
                    fallback(form, subject);
                }
            } catch (err) {
                track('form_fallback', { form_type: type, status: 0 });
                fallback(form, subject);
            }
            if (button) { button.disabled = false; button.textContent = label; }
        });
    });

    document.querySelectorAll('[data-inquiry-copy]').forEach(btn => {
        btn.addEventListener('click', async () => {
            const box = btn.closest('[data-inquiry-sent]')?.querySelector('textarea');
            if (!box) return;
            try {
                await navigator.clipboard.writeText(box.value);
            } catch (e) {
                box.select();
                document.execCommand('copy');
            }
            btn.textContent = 'Copied';
            setTimeout(() => { btn.textContent = 'Copy message'; }, 2000);
        });
    });
})();
