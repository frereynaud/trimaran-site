'use strict';
const $ = (id) => document.getElementById(id);

// Envies proposées : [nom affiché, article, filtre OpenStreetMap, test sur les étiquettes]
const TYPES = {
  librairie: ['Librairie', 'une librairie', '["shop"="books"]', (t) => t.shop === 'books'],
  boulangerie: ['Boulangerie', 'une boulangerie', '["shop"="bakery"]', (t) => t.shop === 'bakery'],
  fleuriste: ['Fleuriste', 'un fleuriste', '["shop"="florist"]', (t) => t.shop === 'florist'],
  fromagerie: ['Fromagerie', 'une fromagerie', '["shop"="cheese"]', (t) => t.shop === 'cheese'],
  boucherie: ['Boucherie', 'une boucherie', '["shop"="butcher"]', (t) => t.shop === 'butcher'],
  caviste: ['Caviste', 'un caviste', '["shop"="wine"]', (t) => t.shop === 'wine'],
  bricolage: ['Bricolage', 'un magasin de bricolage', '["shop"~"^(doityourself|hardware)$"]', (t) => /^(doityourself|hardware)$/.test(t.shop)],
  brocante: ['Brocante', 'une brocante', '["shop"~"^(second_hand|antiques)$"]', (t) => /^(second_hand|antiques)$/.test(t.shop)],
  cafe: ['Café', 'un café', '["amenity"="cafe"]', (t) => t.amenity === 'cafe'],
  pharmacie: ['Pharmacie', 'une pharmacie', '["amenity"="pharmacy"]', (t) => t.amenity === 'pharmacy']
};
const DIST = [100, 200, 500, 1000, 2000, 5000];
// Serveur ouvert à tous les projets ; overpass-api.de, lui, exclut l'usage commercial.
const SERVEURS = ['https://overpass.private.coffee/api/interpreter'];
// Secours sans horaires : annuaire des entreprises de l'État. Codes NAF d'avant 2027, à revoir quand la nouvelle nomenclature s'appliquera.
const ANNUAIRE = 'https://recherche-entreprises.api.gouv.fr/near_point';
const NAF = {
  '47.61Z': ['librairie', { shop: 'books' }], '10.71C': ['boulangerie', { shop: 'bakery' }], '47.76Z': ['fleuriste', { shop: 'florist' }],
  '47.22Z': ['boucherie', { shop: 'butcher' }], '47.25Z': ['caviste', { shop: 'wine' }], '47.52A': ['bricolage', { shop: 'hardware' }],
  '47.52B': ['bricolage', { shop: 'hardware' }], '47.79Z': ['brocante', { shop: 'second_hand' }], '56.30Z': ['cafe', { amenity: 'cafe' }],
  '47.73Z': ['pharmacie', { amenity: 'pharmacy' }]
};
const PAUSE_ALERTE = 5 * 60e3; // une alerte toutes les 5 minutes au plus
const MARGE = 8000; // on charge large et on garde en mémoire : peu de demandes, et l'essai continue si le serveur tombe
const AGE_MAX = 7 * 24 * 3600e3;

const S = Object.assign({ envies: ['librairie', 'boulangerie'], mots: [], i: 2, inconnu: true, vus: {}, carnet: [] }, lire());
function lire() { try { return JSON.parse(localStorage.getItem('teve-essai')) || {}; } catch { return {}; } }
function garder() { try { localStorage.setItem('teve-essai', JSON.stringify(S)); } catch { /* mode privé */ } }

let pos = null, actif = false, suivi = null, veille = null, son = null;
let lieux = [], zone = null, charge = false, reessai = 0, erreur = '', derniere = 0, courant = null;

const metres = (a, b) => {
  const r = Math.PI / 180, x = Math.sin((b.lat - a.lat) * r / 2), y = Math.sin((b.lon - a.lon) * r / 2);
  return 12742000 * Math.asin(Math.sqrt(x * x + Math.cos(a.lat * r) * Math.cos(b.lat * r) * y * y));
};
const dTxt = (m) => m < 1000 ? Math.max(10, Math.round(m / 10) * 10) + ' m' : (m / 1000).toFixed(1).replace('.', ',').replace(',0', '') + ' km';
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const simple = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const heure = (d) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

// true = ouvert, false = fermé, null = inconnu
function horaires(l) {
  const brut = l.tags.opening_hours;
  if (!brut) return { ouvert: null, txt: 'horaires inconnus' };
  try {
    const oh = new opening_hours(brut, { lat: l.lat, lon: l.lon, address: { country_code: 'fr', state: "Provence-Alpes-Côte d'Azur" } }, { locale: 'fr' });
    const now = new Date();
    if (oh.getUnknown(now)) return { ouvert: null, txt: 'horaires à vérifier' };
    const o = oh.getState(now), n = oh.getNextChange(now);
    const proche = n && n - now < 24 * 3600e3;
    return { ouvert: o, txt: o ? (proche ? 'c\'est ouvert jusqu\'à ' + heure(n) : 'c\'est ouvert') : 'c\'est fermé' };
  } catch { return { ouvert: null, txt: 'horaires à vérifier' }; }
}

function envieDe(tags) {
  const k = S.envies.find((e) => TYPES[e] && TYPES[e][3](tags));
  if (k) return { cle: k, article: TYPES[k][1] };
  const m = S.mots.find((x) => simple(tags.name || '').includes(simple(x)));
  return m ? { cle: 'mot:' + m, article: '« ' + m + ' »' } : null;
}

function requete(c, rayon) {
  const a = `(around:${rayon},${c.lat},${c.lon})`;
  const f = S.envies.filter((e) => TYPES[e]).map((e) => `nwr${TYPES[e][2]}${a};`);
  // le mot libre ne garde que lettres, chiffres et espaces ; les lettres accentuables deviennent « . »
  for (const m of S.mots) {
    const r = simple(m).replace(/[^a-z0-9 ]/g, '.').replace(/[aceiou]/g, '.');
    f.push(`nwr["shop"]["name"~"${r}",i]${a};`);
  }
  return `[out:json][timeout:20];(${f.join('')});out center 3000;`;
}

async function secours(c, rayon) {
  const codes = Object.keys(NAF).filter((k) => S.envies.includes(NAF[k][0]));
  if (!codes.length) return null;
  const vus = new Map();
  for (let page = 1, pages = 1; page <= pages && page <= 20; page++) {
    const q = new URLSearchParams({ lat: c.lat, long: c.lon, radius: rayon / 1000, activite_principale: codes.join(','), page, per_page: 25, minimal: true, include: 'matching_etablissements' });
    const r = await fetch(ANNUAIRE + '?' + q);
    if (!r.ok) throw new Error(r.status);
    const j = await r.json();
    pages = j.total_pages;
    for (const e of j.results) for (const m of e.matching_etablissements || []) {
      const n = NAF[m.activite_principale];
      if (!n || m.etat_administratif !== 'A' || !m.latitude || !m.longitude) continue;
      const nom = m.liste_enseignes?.[0] || m.nom_commercial || e.nom_complet;
      vus.set(m.siret, { id: 'siret' + m.siret, lat: +m.latitude, lon: +m.longitude, tags: { ...n[1], name: nom } });
    }
    await new Promise((f) => setTimeout(f, 200)); // au plus 5 demandes par seconde
  }
  return [...vus.values()];
}

async function chercher() {
  if (charge || !pos || !(S.envies.length + S.mots.length) || Date.now() < reessai) return;
  const cle = JSON.stringify([S.envies, S.mots]), d = DIST[S.i];
  if (zone && zone.cle === cle && Date.now() - zone.t < (zone.secours ? 3600e3 : AGE_MAX) && metres(pos, zone) + d <= zone.rayon) return;
  charge = true; erreur = ''; dessiner();
  const c = { lat: +pos.lat.toFixed(2), lon: +pos.lon.toFixed(2) }, rayon = d + MARGE;
  let ok = false;
  for (const url of SERVEURS) {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 25000);
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: requete(c, rayon) }), signal: stop.signal });
      if (!r.ok) throw new Error(r.status);
      const j = await r.json();
      if (j.remark && !j.elements.length) throw new Error(j.remark);
      lieux = j.elements.map((e) => ({ id: e.type + e.id, lat: e.lat ?? e.center?.lat, lon: e.lon ?? e.center?.lon, tags: etiquettes(e.tags || {}) })).filter((l) => l.lat != null);
      zone = { ...c, rayon, cle, t: Date.now() }; ok = true;
      try { localStorage.setItem('teve-lieux', JSON.stringify({ zone, lieux })); } catch { /* trop gros : on garde en mémoire vive */ }
      break;
    } catch { /* serveur suivant */ } finally { clearTimeout(t); }
  }
  if (!ok) try {
    const large = d + 3000, trouves = await secours(c, large);
    if (trouves) {
      lieux = trouves; zone = { ...c, rayon: large, cle, t: Date.now(), secours: true }; ok = true;
      try { localStorage.setItem('teve-lieux', JSON.stringify({ zone, lieux })); } catch { /* mémoire vive */ }
    }
  } catch { /* annuaire indisponible aussi */ }
  if (!ok) { erreur = 'Le serveur des commerces ne répond pas. Nouvel essai dans une minute.' + (lieux.length ? ' En attendant, j\'utilise les commerces déjà chargés.' : ''); reessai = Date.now() + 60e3; }
  charge = false; tout();
}

const etiquettes = ({ name, shop, amenity, opening_hours: h }) => ({ name, shop, amenity, opening_hours: h });
try { const m = JSON.parse(localStorage.getItem('teve-lieux')); if (m) { zone = m.zone; lieux = m.lieux; } } catch { /* rien en mémoire */ }

const autour = () => !pos ? [] : lieux.map((l) => ({ ...l, envie: envieDe(l.tags), d: metres(pos, l) }))
  .filter((l) => l.envie).sort((a, b) => a.d - b.d);

const maps = (l) => `https://www.google.com/maps/dir/?api=1&destination=${l.lat},${l.lon}&travelmode=${l.d < 1500 ? 'walking' : 'driving'}`;
const nom = (l) => l.tags.name || 'Sans nom sur la carte';

function alerter() {
  if (!actif || courant || !pos || pos.acc > 200 || Date.now() - derniere < PAUSE_ALERTE) return;
  const jour = new Date().toLocaleDateString('fr-FR');
  for (const l of autour()) {
    if (l.d > DIST[S.i]) return;
    if (S.vus[l.id] === jour) continue;
    const h = horaires(l);
    if (h.ouvert === false || (h.ouvert === null && !S.inconnu)) continue;
    S.vus = Object.fromEntries(Object.entries(S.vus).filter(([, j]) => j === jour));
    S.vus[l.id] = jour; derniere = Date.now(); courant = l;
    S.carnet.unshift({ t: Date.now(), nom: nom(l), quoi: l.envie.article, d: Math.round(l.d), essai: !!$('faux').value, rep: '' });
    S.carnet.length = Math.min(S.carnet.length, 200);
    garder();
    $('aTitre').textContent = `Té vé, ${l.envie.article} à ${dTxt(l.d)} !`;
    $('aNom').textContent = nom(l);
    $('aInfo').textContent = cap(h.txt) + (l.d < 2000 ? `, environ ${Math.max(1, Math.round(l.d * 1.3 / 75))} min à pied` : '') + '.';
    $('aMaps').href = maps(l);
    $('alerte').hidden = false; $('aMaps').focus();
    navigator.vibrate?.([200, 100, 200]); sonner();
    return;
  }
}

function repondre(rep) {
  if (!courant) return;
  S.carnet[0].rep = rep;
  if (rep === 'Envie passée') {
    const c = courant.envie.cle;
    if (c.startsWith('mot:')) S.mots = S.mots.filter((m) => 'mot:' + m !== c); else S.envies = S.envies.filter((e) => e !== c);
  }
  courant = null; $('alerte').hidden = true; garder(); tout();
}

function sonner() {
  if (!son) return;
  [660, 880].forEach((f, i) => {
    const o = son.createOscillator(), g = son.createGain(), t = son.currentTime + i * 0.18;
    o.frequency.value = f; g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    o.connect(g).connect(son.destination); o.start(t); o.stop(t + 0.4);
  });
}

function el(tag, props, ...enfants) { const e = Object.assign(document.createElement(tag), props); e.append(...enfants); return e; }

function reglages() {
  const b = (txt, on, tap) => { const x = el('button', { type: 'button', textContent: txt, onclick: tap }); x.setAttribute('aria-pressed', on); return x; };
  $('envies').replaceChildren(
    ...Object.entries(TYPES).map(([k, t]) => b(t[0], S.envies.includes(k), () => {
      S.envies = S.envies.includes(k) ? S.envies.filter((e) => e !== k) : [...S.envies, k]; reessai = 0; garder(); tout();
    })),
    ...S.mots.map((m) => b(m + ' ✕', true, () => { S.mots = S.mots.filter((x) => x !== m); garder(); tout(); })));
  $('dist').value = S.i; $('distTxt').textContent = dTxt(DIST[S.i]); $('dist').setAttribute('aria-valuetext', dTxt(DIST[S.i]));
  $('inconnu').checked = S.inconnu;
}

function dessiner() {
  const vus = autour(), d = DIST[S.i], dedans = vus.filter((l) => l.d <= d);
  const pts = vus.filter((l) => l.d <= d * 1.45).slice(0, 60).map((l) => {
    const k = 110 / d, x = 170 + (l.lon - pos.lon) * 111320 * Math.cos(pos.lat * Math.PI / 180) * k, y = 170 - (l.lat - pos.lat) * 110574 * k;
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="9" fill="${l.d <= d ? '#ffc93c' : '#a9b8ff'}" stroke="#14163a" stroke-width="2"/>`;
  });
  $('radar').innerHTML = `<circle cx="170" cy="170" r="165" fill="#3b5bf5"/><circle cx="170" cy="170" r="110" fill="#5b78ff" stroke="#fff" stroke-width="3" stroke-dasharray="2 10" stroke-linecap="round"/>
    <text x="170" y="302" text-anchor="middle" fill="#fff" font-size="15" font-weight="700">${dTxt(d)}</text>${pts.join('')}
    <circle cx="170" cy="170" r="22" fill="#fff"/><text x="170" y="175" text-anchor="middle" font-size="14" font-weight="900" fill="#14163a">Moi</text>`;
  if (actif) {
    $('etat').textContent = erreur || (!pos ? 'Je cherche ta position…'
      : !(S.envies.length + S.mots.length) ? 'Choisis au moins une envie.'
      : charge ? 'Je cherche les commerces…'
      : (dedans.length ? dedans.length + (dedans.length > 1 ? ' commerces' : ' commerce') + ' à portée' : 'Rien à portée pour l\'instant')
        + (pos.acc ? ` (position à ${Math.round(pos.acc)} m près)` : ''));
  }
  $('liste').replaceChildren(...vus.slice(0, 12).map((l) => el('li', {},
    el('span', {}, el('b', { textContent: nom(l) }), `${cap(l.envie.article)} à ${dTxt(l.d)}, ${horaires(l).txt}`),
    el('a', { className: 'btn', href: maps(l), target: '_blank', rel: 'noopener', textContent: 'Y aller' }))));
  $('source').hidden = !(actif && zone?.secours);
  $('vide').hidden = vus.length > 0;
  $('vide').textContent = pos && !charge && zone ? 'Aucun commerce connu dans le coin pour ces envies.' : 'La liste apparaît une fois l\'essai démarré.';
}

function carnet() {
  const n = S.carnet.length, y = S.carnet.filter((c) => c.rep === 'J\'y vais').length;
  $('bilan').textContent = n ? `${n} ${n > 1 ? 'alertes' : 'alerte'}, dont ${y} suivie${y > 1 ? 's' : ''} d'un « J'y vais ».` : 'Chaque alerte sera notée ici avec ta réponse. C\'est ce qui dira si l\'idée est bonne.';
  $('carnet').replaceChildren(...S.carnet.slice(0, 20).map((c) => el('li', {}, el('span', {}, el('b', { textContent: c.nom }), ligne(c)))));
  $('copier').hidden = !n;
}
const ligne = (c) => `${new Date(c.t).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}, à ${dTxt(c.d)} : ${c.rep || 'sans réponse'}${c.essai ? ' (position simulée)' : ''}`;

function tout() { reglages(); dessiner(); carnet(); alerter(); if (actif) chercher(); }

async function ecranAllume() { try { veille = await navigator.wakeLock?.request('screen'); } catch { /* refusé ou absent */ } }

function suivre() {
  if (suivi != null) navigator.geolocation.clearWatch(suivi);
  suivi = null; pos = null;
  const f = $('faux').value;
  if (f) { const [lat, lon] = f.split(',').map(Number); pos = { lat, lon, acc: 0 }; tout(); return; }
  if (!navigator.geolocation) { arreter('Ce navigateur ne donne pas la position.'); return; }
  suivi = navigator.geolocation.watchPosition(
    (p) => { pos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy }; dessiner(); alerter(); chercher(); },
    (e) => { if (e.code === 1) arreter('Position refusée. Autorise la localisation pour ce site dans les réglages du navigateur, puis redémarre.'); else if (!pos) $('etat').textContent = 'Position introuvable pour l\'instant. Essaie dehors.'; },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
  tout();
}
function arreter(msg) {
  actif = false; if (suivi != null) navigator.geolocation.clearWatch(suivi); suivi = null;
  veille?.release?.(); veille = null;
  $('go').textContent = 'Démarrer l\'essai'; $('etat').textContent = msg || 'Essai arrêté.';
}

$('go').onclick = () => {
  if (actif) return arreter();
  actif = true; reessai = 0; erreur = '';
  $('go').textContent = 'Arrêter';
  try { son = son || new AudioContext(); son.resume(); } catch { son = null; }
  ecranAllume(); suivre();
};
$('faux').onchange = () => { derniere = 0; reessai = 0; if (actif) suivre(); };
$('dist').oninput = (e) => { S.i = +e.target.value; garder(); reglages(); dessiner(); };
$('dist').onchange = () => { reessai = 0; tout(); };
$('inconnu').onchange = (e) => { S.inconnu = e.target.checked; garder(); tout(); };
$('autre').onsubmit = (e) => {
  e.preventDefault();
  const m = $('mot').value.trim().replace(/\s+/g, ' ');
  if (m.length < 2) return;
  if (!S.mots.some((x) => simple(x) === simple(m))) S.mots.push(m);
  $('mot').value = ''; reessai = 0; garder(); tout();
};
$('aMaps').onclick = () => setTimeout(() => repondre('J\'y vais'), 0);
$('aPlusTard').onclick = () => repondre('Une autre fois');
$('aPasse').onclick = () => repondre('Envie passée');
$('copier').onclick = async () => {
  try { await navigator.clipboard.writeText(S.carnet.map((c) => c.nom + ', ' + ligne(c)).join('\n')); $('copier').textContent = 'Copié'; }
  catch { $('copier').textContent = 'Copie refusée'; }
  setTimeout(() => { $('copier').textContent = 'Copier le carnet'; }, 2000);
};
document.addEventListener('visibilitychange', () => { if (actif && document.visibilityState === 'visible') ecranAllume(); });
setInterval(() => { if (actif) { dessiner(); alerter(); chercher(); } }, 60e3);
tout();
