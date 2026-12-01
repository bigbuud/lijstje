'use strict';

const app = document.getElementById('app');
const state = { me: null };

// ---------- Helpers ----------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

async function api(method, url, body) {
  const headers = { 'X-Lijstje': '1' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(url, {
    method, headers, credentials: 'same-origin',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) {
    state.me = null;
    renderLogin();
    const e = new Error('Niet ingelogd');
    e.silent = true;
    throw e;
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Er ging iets mis');
  return data;
}

// Voert een actie uit en toont fouten als melding
async function run(fn) {
  try { return await fn(); }
  catch (e) { if (!e.silent) toast(e.message); }
}

async function copyText(text, input) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Op http (zonder HTTPS) is het klembord vaak geblokkeerd: val terug op selecteren + kopiëren
    const el = input || h('input', { value: text });
    if (!input) document.body.append(el);
    el.select();
    try { document.execCommand('copy'); } catch {}
    if (!input) el.remove();
  }
  toast('Link gekopieerd');
}

const route = () => (location.hash.replace(/^#\/?/, '') || 'mine').split('/');

// ---------- Schermen ----------
function renderLogin() {
  app.replaceChildren(
    h('div', { class: 'login' },
      h('img', { src: '/icon.svg', alt: '' }),
      h('h1', null, 'Lijstje'),
      h('p', { class: 'muted' },
        'Open je persoonlijke link om in te loggen. Heb je er nog geen? Vraag er een aan de beheerder.')
    )
  );
}

function shell(active, content) {
  const tabs = [['mine', 'Mijn lijstje'], ['people', 'Anderen']];
  if (state.me.is_admin) tabs.push(['admin', 'Beheer']);
  app.replaceChildren(
    h('div', { class: 'wrap' },
      h('header', { class: 'top' },
        h('div', { class: 'brand' }, h('img', { src: '/icon.svg', alt: '' }), 'Lijstje'),
        h('div', { class: 'who' }, state.me.name,
          h('button', { class: 'link', onclick: logout }, 'Uitloggen'))
      ),
      h('nav', { class: 'tabs' },
        tabs.map(([key, label]) =>
          h('a', { href: `#/${key}`, class: key === active ? 'active' : '' }, label))
      ),
      content
    )
  );
}

async function logout() {
  await run(() => api('POST', '/api/logout'));
  state.me = null;
  renderLogin();
}

// Toont bij meerdere links de winkelnaam (bv. bol.com) in plaats van overal "Bekijk link"
function hostName(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'link'; }
}

function itemCard(item, own, reload) {
  const card = h('div', { class: 'card' });
  const view = () => {
    const thumb = item.image
      ? h('a', { class: 'item-thumb', href: item.urls[0] || null, target: '_blank', rel: 'noopener noreferrer' },
        h('img', { src: item.image, alt: '', loading: 'lazy', onerror: (e) => e.target.parentNode.remove() }))
      : null;
    card.replaceChildren(
      h('div', { class: 'item-row' },
        thumb,
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title' }, item.title),
          (item.price || item.urls.length > 0) && h('div', { class: 'item-meta' },
            item.price && h('span', null, item.price),
            item.urls.map((u) => h('a', { href: u, target: '_blank', rel: 'noopener noreferrer' },
              (item.urls.length > 1 ? hostName(u) : 'Bekijk link') + ' ↗'))
          ),
          item.note && h('p', { class: 'item-note' }, item.note))),
      own && h('div', { class: 'actions' },
        h('button', { onclick: edit }, 'Bewerken'),
        h('button', {
          class: 'danger',
          onclick: () => {
            if (!confirm(`“${item.title}” verwijderen?`)) return;
            run(async () => { await api('DELETE', `/api/items/${item.id}`); reload(); });
          },
        }, 'Verwijderen'))
    );
  };
  const edit = () => {
    const f = itemForm(item, async (data) => {
      await api('PUT', `/api/items/${item.id}`, data);
      reload();
    }, view);
    card.replaceChildren(f);
  };
  view();
  return card;
}

// Verkleint een gekozen afbeelding in de browser tot max. 400 px (JPEG) zodat uploaden klein blijft.
async function imageToDataUrl(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * scale));
  c.height = Math.max(1, Math.round(bmp.height * scale));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}

function itemForm(item, onSave, onCancel) {
  const title = h('input', { type: 'text', value: item?.title || '', maxlength: 200, required: true, placeholder: 'Bijv. Wandelschoenen maat 43' });
  // Eén of meer links: elke link een eigen regel, met "+ Nog een link"
  const urlRows = [];
  const urlLabel = h('label', null, 'Links (optioneel)');
  const addUrl = h('button', { type: 'button', onclick: () => addUrlRow('', true) }, '+ Nog een link');
  const addUrlRow = (value, focus) => {
    const input = h('input', { type: 'text', value, maxlength: 500, placeholder: 'https://…', inputmode: 'url' });
    const row = h('div', { class: 'linkbox' }, input,
      h('button', {
        type: 'button', 'aria-label': 'Link verwijderen', title: 'Link verwijderen',
        onclick: () => {
          if (urlRows.length === 1) { input.value = ''; return; }
          urlRows.splice(urlRows.indexOf(input), 1);
          row.remove();
        },
      }, '✕'));
    urlRows.push(input);
    urlLabel.insertBefore(row, addUrl);
    if (focus) input.focus();
  };
  urlLabel.append(addUrl);
  const startUrls = item?.urls?.length ? item.urls : [''];
  startUrls.forEach((u) => addUrlRow(u, false));
  const price = h('input', { type: 'text', value: item?.price || '', maxlength: 40, placeholder: 'Bijv. ± €50' });
  const note = h('textarea', { maxlength: 1000, placeholder: 'Kleur, maat, winkel, …' });
  note.value = item?.note || '';
  let imageData = null;
  let removeImage = false;
  const fileInput = h('input', { type: 'file', accept: 'image/*' });
  const preview = h('div', { class: 'img-preview' });
  const refreshPreview = () => {
    const src = imageData || (!removeImage && item?.image) || null;
    preview.replaceChildren(...(src ? [
      h('img', { src, alt: '' }),
      h('button', {
        type: 'button',
        onclick: () => { imageData = null; removeImage = !!item?.image; fileInput.value = ''; refreshPreview(); },
      }, 'Afbeelding verwijderen'),
    ] : []));
  };
  const useFile = async (file) => {
    try { imageData = await imageToDataUrl(file); removeImage = false; refreshPreview(); }
    catch { toast('Dit bestand is geen bruikbare afbeelding'); }
  };
  fileInput.addEventListener('change', () => { if (fileInput.files[0]) useFile(fileInput.files[0]); });
  refreshPreview();
  const save = h('button', { class: 'primary', type: 'submit' }, item ? 'Opslaan' : 'Toevoegen');
  const form = h('form', { class: 'stack' },
    h('label', null, 'Wat wil je?', title),
    urlLabel,
    h('label', null, 'Prijs (optioneel)', price),
    h('details', { class: 'more', open: !!item?.image },
      h('summary', null, 'Zelf een afbeelding kiezen (meestal niet nodig)'),
      h('div', { class: 'stack' },
        h('div', { class: 'small muted' }, 'Lijstje haalt de afbeelding automatisch van de link. Lukt dat niet, kies dan een foto of plak een gekopieerde afbeelding (Ctrl+V).'),
        fileInput,
        preview)),
    h('label', null, 'Opmerking (optioneel)', note),
    h('div', { class: 'actions' },
      save,
      onCancel && h('button', { type: 'button', onclick: onCancel }, 'Annuleren'))
  );
  form.addEventListener('paste', (e) => {
    const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
    if (file) { e.preventDefault(); useFile(file); }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    save.disabled = true;
    run(async () => {
      await onSave({
        title: title.value, urls: urlRows.map((i) => i.value), price: price.value, note: note.value,
        image_data: imageData, remove_image: removeImage,
      });
      if (!item) {
        form.reset(); imageData = null; removeImage = false; refreshPreview();
        // Extra linkregels weghalen: alleen de eerste blijft
        while (urlRows.length > 1) urlRows.pop().parentNode.remove();
      }
    }).finally(() => { save.disabled = false; });
  });
  return form;
}

async function viewMine() {
  const box = h('div');
  shell('mine', box);
  const list = h('div');
  // De server haalt thumbnails op de achtergrond op: blijf elke 3 s verversen zolang er een onderweg is
  // (max. ±60 s), maar nooit terwijl je iets aan het bewerken bent.
  let polls = 0, timer;
  const refreshLater = () => { polls = 0; };
  const poll = () => {
    clearTimeout(timer);
    if (polls++ >= 20) return;
    timer = setTimeout(() => {
      if (!list.isConnected) return;
      if (list.querySelector('form')) return poll();
      load();
    }, 3000);
  };
  const load = () => run(async () => {
    const data = await api('GET', `/api/lists/${state.me.id}`);
    list.replaceChildren(
      ...(data.items.length
        ? data.items.map((it) => itemCard(it, true, () => { load(); refreshLater(); }))
        : [h('div', { class: 'empty' }, 'Je lijstje is nog leeg. Voeg hierboven je eerste idee toe.')])
    );
    if (data.items.some((it) => it.pending)) poll();
  });
  box.append(
    h('h1', null, 'Mijn lijstje'),
    h('div', { class: 'card' }, itemForm(null, async (data) => {
      const saved = await api('POST', '/api/items', data);
      load();
      if (saved.urls.length && !saved.image) refreshLater();
    })),
    h('h2', null, 'Mijn ideeën'),
    list
  );
  load();
}

async function viewPeople() {
  const box = h('div');
  shell('people', box);
  box.append(h('h1', null, 'Anderen'));
  await run(async () => {
    const people = await api('GET', '/api/people');
    if (!people.length) {
      box.append(h('div', { class: 'empty' }, 'Je ziet nog geen andere lijstjes. Vraag de beheerder om je aan een groep toe te voegen.'));
      return;
    }
    for (const p of people) {
      box.append(h('a', { class: 'card person', href: `#/people/${p.id}` },
        h('div', null,
          h('div', { class: 'name' }, p.name),
          p.groups.length > 0 && h('div', { class: 'chips' }, p.groups.map((g) => h('span', { class: 'chip' }, g)))),
        h('div', { class: 'count' }, `${p.item_count} ${p.item_count === 1 ? 'idee' : 'ideeën'} ›`)));
    }
  });
}

async function viewPerson(id) {
  const box = h('div');
  shell('people', box);
  await run(async () => {
    const data = await api('GET', `/api/lists/${Number(id)}`);
    box.append(
      h('p', null, h('a', { href: '#/people' }, '‹ Terug')),
      h('h1', null, `Lijstje van ${data.user.name}`),
      ...(data.items.length
        ? data.items.map((it) => itemCard(it, false, () => {}))
        : [h('div', { class: 'empty' }, `${data.user.name} heeft nog niets op het lijstje gezet.`)])
    );
  }).then(() => {
    if (!box.childNodes.length) box.append(h('p', null, h('a', { href: '#/people' }, '‹ Terug')));
  });
}

async function viewAdmin() {
  const box = h('div');
  shell('admin', box);
  await run(async () => {
    const [users, groups] = await Promise.all([api('GET', '/api/admin/users'), api('GET', '/api/admin/groups')]);
    const reload = () => viewAdmin();

    // --- Gebruikers ---
    const nameInput = h('input', { type: 'text', maxlength: 60, placeholder: 'Naam nieuwe gebruiker', required: true });
    const addUser = h('form', { class: 'inline-add' }, nameInput, h('button', { class: 'primary', type: 'submit' }, 'Toevoegen'));
    addUser.addEventListener('submit', (e) => {
      e.preventDefault();
      run(async () => {
        await api('POST', '/api/admin/users', { name: nameInput.value });
        toast('Gebruiker toegevoegd — kopieer de link hieronder');
        reload();
      });
    });

    const userCards = users.map((u) => {
      const link = location.origin + u.path;
      const input = h('input', { type: 'text', value: link, readonly: true });
      input.addEventListener('focus', () => input.select());
      return h('details', { class: 'card' },
        h('summary', null, h('span', null, u.name, u.is_admin && h('span', { class: 'chip' }, 'beheerder'))),
        h('div', { class: 'body' },
          h('div', { class: 'small muted' }, 'Persoonlijke link (geef deze alleen aan ' + u.name + '):'),
          h('div', { class: 'linkbox' }, input, h('button', { onclick: () => copyText(link, input) }, 'Kopieer')),
          h('div', { class: 'actions' },
            h('button', {
              onclick: () => {
                const name = prompt('Nieuwe naam', u.name);
                if (name && name.trim()) run(async () => { await api('PUT', `/api/admin/users/${u.id}`, { name }); reload(); });
              },
            }, 'Hernoemen'),
            h('button', {
              onclick: () => {
                if (!confirm(`Nieuwe link voor ${u.name}? De oude link werkt dan niet meer.`)) return;
                run(async () => { await api('POST', `/api/admin/users/${u.id}/token`); reload(); });
              },
            }, 'Nieuwe link'),
            u.id !== state.me.id && h('button', {
              class: 'danger',
              onclick: () => {
                if (!confirm(`${u.name} en het hele lijstje verwijderen? Dit kan niet ongedaan worden gemaakt.`)) return;
                run(async () => { await api('DELETE', `/api/admin/users/${u.id}`); reload(); });
              },
            }, 'Verwijderen')))
      );
    });

    // --- Groepen ---
    const groupInput = h('input', { type: 'text', maxlength: 60, placeholder: 'Nieuwe groep (bijv. Familie)', required: true });
    const addGroup = h('form', { class: 'inline-add' }, groupInput, h('button', { class: 'primary', type: 'submit' }, 'Maken'));
    addGroup.addEventListener('submit', (e) => {
      e.preventDefault();
      run(async () => { await api('POST', '/api/admin/groups', { name: groupInput.value }); reload(); });
    });

    const groupCards = groups.map((g) => {
      const boxes = users.map((u) => {
        const cb = h('input', { type: 'checkbox', checked: g.members.includes(u.id), 'data-id': u.id });
        return h('label', null, cb, u.name);
      });
      return h('details', { class: 'card' },
        h('summary', null, h('span', null, g.name, ' ', h('span', { class: 'muted small' }, `(${g.members.length})`))),
        h('div', { class: 'body' },
          h('div', { class: 'checks' }, boxes),
          h('div', { class: 'actions' },
            h('button', {
              class: 'primary',
              onclick: () => {
                const members = boxes.map((l) => l.firstChild).filter((c) => c.checked).map((c) => Number(c.dataset.id));
                run(async () => { await api('PUT', `/api/admin/groups/${g.id}`, { members }); toast('Opgeslagen'); reload(); });
              },
            }, 'Leden opslaan'),
            h('button', {
              onclick: () => {
                const name = prompt('Nieuwe naam voor de groep', g.name);
                if (name && name.trim()) run(async () => { await api('PUT', `/api/admin/groups/${g.id}`, { name }); reload(); });
              },
            }, 'Hernoemen'),
            h('button', {
              class: 'danger',
              onclick: () => {
                if (!confirm(`Groep “${g.name}” verwijderen? De gebruikers blijven bestaan.`)) return;
                run(async () => { await api('DELETE', `/api/admin/groups/${g.id}`); reload(); });
              },
            }, 'Verwijderen')))
      );
    });

    box.append(
      h('h1', null, 'Beheer'),
      h('h2', null, 'Gebruikers'),
      h('div', { class: 'card' }, addUser),
      ...userCards,
      h('h2', null, 'Groepen'),
      h('p', { class: 'muted small' },
        'Mensen zien elkaars lijstje als ze samen in minstens één groep zitten. Als beheerder zie jij iedereen.'),
      h('div', { class: 'card' }, addGroup),
      ...(groups.length ? groupCards : [h('div', { class: 'empty' }, 'Nog geen groepen.')])
    );
  });
}

// ---------- Router ----------
function render() {
  if (!state.me) return renderLogin();
  const [view, arg] = route();
  if (view === 'people' && arg) return viewPerson(arg);
  if (view === 'people') return viewPeople();
  if (view === 'admin' && state.me.is_admin) return viewAdmin();
  return viewMine();
}

window.addEventListener('hashchange', render);

(async function boot() {
  try { state.me = await api('GET', '/api/me'); render(); }
  catch (e) { if (!e.silent) renderLogin(); }
})();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
