/* Outils d'interface. Tout le DOM est construit avec h() : les données ne passent JAMAIS par innerHTML, donc aucune injection de HTML possible. */

const estProps = p => p && typeof p === 'object' && !(p instanceof Node) && !Array.isArray(p);

function ajouter(parent, enfant) {
  if (enfant === null || enfant === undefined || enfant === false || enfant === true) return;
  if (Array.isArray(enfant)) { enfant.forEach(e => ajouter(parent, e)); return; }
  parent.append(enfant instanceof Node ? enfant : document.createTextNode(String(enfant)));
}

export function h(balise, props, ...enfants) {
  if (!estProps(props)) { if (props !== null && props !== undefined) enfants.unshift(props); props = {}; }
  const el = document.createElement(balise);
  let valeur;
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'value') valeur = v;                       // posée après les enfants (utile pour <select>)
    else if (k === 'for') el.htmlFor = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  ajouter(el, enfants);
  if (valeur !== undefined) el.value = valeur;
  return el;
}

/* --- Formats --- */
const fmtUsd = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD' });
export const usd = cents => fmtUsd.format((cents || 0) / 100);
export const pct = x => (x * 100).toFixed(1).replace('.', ',') + ' %';
export const nombre = n => new Intl.NumberFormat('fr-FR').format(n || 0);
export const dateFr = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
export const dateHeure = iso => iso ? new Date(iso).toLocaleString('fr-FR', { timeZone: 'Africa/Kinshasa', dateStyle: 'short', timeStyle: 'short' }) : '';
/* Montant saisi en dollars → centimes entiers. « 12,50 » et « 12.5 » sont acceptés ; tout le reste renvoie null. */
export function parseUsd(texte) {
  const t = String(texte ?? '').trim().replace(/\s/g, '');
  if (!/^\d+([.,]\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t.replace(',', '.')) * 100);
}
export const usdSaisie = cents => (cents / 100).toFixed(2).replace('.', ',');

export const LIBELLE_MODE = { especes: 'Espèces', orange: 'Orange Money', mpesa: 'M-Pesa', airtel: 'Airtel Money' };
export const LIBELLE_FILTRE = { tous: 'Tous les statuts', a_jour: 'À jour', partiel: 'Partiel', impaye: 'Impayé', en_retard: 'En retard (partiel ou impayé)', non_taxee: 'Non taxée' };
export const LIBELLE_ROLE = { admin: 'Administrateur', agent: 'Agent', lecteur: 'Lecteur' };

const CLASSE_STATUT = { 'À jour': 'ok', 'Confirmé': 'ok', 'Partiel': 'alerte', 'En attente': 'alerte', 'Impayé': 'danger', 'Échoué': 'danger', 'Non taxée': 'neutre', 'Annulé': 'neutre' };
export const pastille = statut => h('span', { class: 'pastille ' + (CLASSE_STATUT[statut] || 'neutre') }, statut);

/* --- Notifications --- */
export function notifier(message, type = 'info') {
  const zone = document.getElementById('toasts');
  const t = h('div', { class: 'toast ' + (type === 'erreur' ? 'erreur' : '') }, message);
  zone.append(t);
  setTimeout(() => t.remove(), type === 'erreur' ? 9000 : 4500);
}

export const alerte = (type, ...contenu) => h('div', { class: 'alerte ' + type, role: type === 'erreur' ? 'alert' : 'status' }, ...contenu);

/* --- Dialogues (élément <dialog> natif : focus piégé et Échap gérés par le navigateur) --- */
export function ouvrirDialogue({ titre, corps, pied, surFermeture }) {
  const d = h('dialog', { 'aria-labelledby': 'dlg-titre' },
    h('div', { class: 'dlg-tete' }, h('h2', { id: 'dlg-titre' }, titre), h('button', { type: 'button', class: 'dlg-fermer', 'aria-label': 'Fermer', onclick: () => d.close() }, '×')),
    h('div', { class: 'dlg-corps' }, corps),
    pied ? h('div', { class: 'dlg-pied' }, pied) : null);
  d.addEventListener('close', () => { d.remove(); if (surFermeture) surFermeture(); });
  document.body.append(d);
  d.showModal();
  return d;
}

/* Confirmation avant une action sensible. Avec `motif`, une raison écrite est exigée. Renvoie { ok, motif }. */
export function confirmer({ titre, message, libelle = 'Confirmer', danger = false, motif = false }) {
  return new Promise(resolve => {
    let resultat = { ok: false, motif: '' };
    const champMotif = motif ? h('input', { type: 'text', name: 'motif', minlength: 5, maxlength: 300, required: true, autocomplete: 'off' }) : null;
    const erreur = h('div', { class: 'erreur-champ', role: 'alert' });
    const formulaire = h('form', { novalidate: true, onsubmit: e => {
      e.preventDefault();
      if (champMotif && champMotif.value.trim().length < 5) { erreur.textContent = 'Indiquez un motif d\'au moins 5 caractères.'; champMotif.focus(); return; }
      resultat = { ok: true, motif: champMotif ? champMotif.value.trim() : '' };
      d.close();
    } },
      h('p', message),
      motif ? h('div', { class: 'champ' }, h('label', { for: 'motif-confirm' }, 'Motif (obligatoire)'), Object.assign(champMotif, { id: 'motif-confirm' }), erreur) : null,
      h('div', { class: 'actions fin' },
        h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Retour'),
        h('button', { type: 'submit', class: 'btn ' + (danger ? 'danger plein' : 'primaire') }, libelle)));
    const d = ouvrirDialogue({ titre, corps: formulaire, surFermeture: () => resolve(resultat) });
    (champMotif || d.querySelector('button[type=submit]')).focus();
  });
}

/* --- Formulaires --- */
export function champ({ label, nom, type = 'text', valeur = '', requis = false, aide = '', options = null, classe = '', ...autres }) {
  const id = 'f-' + nom.replace(/\W/g, '-');
  const attrs = { id, name: nom, required: requis, 'aria-describedby': aide ? id + '-aide' : null, ...autres };
  const saisie = options
    ? h('select', { ...attrs, value: valeur }, options.map(o => (typeof o === 'string' ? h('option', { value: o }, o) : h('option', { value: o.valeur }, o.libelle))))
    : h('input', { ...attrs, type, value: valeur });
  return h('div', { class: ('champ ' + classe).trim() }, h('label', { for: id }, label, requis ? ' *' : ''), saisie, aide ? h('span', { class: 'aide', id: id + '-aide' }, aide) : null, h('span', { class: 'erreur-champ', 'data-erreur-de': nom }));
}

export function effacerErreurs(form) {
  form.querySelectorAll('[data-erreur-de]').forEach(e => { e.textContent = ''; });
  form.querySelectorAll('[aria-invalid]').forEach(e => e.removeAttribute('aria-invalid'));
}

/* Affiche une erreur API sur le champ concerné (details.champ) ou, à défaut, dans la zone d'alerte du formulaire. Renvoie true si un champ a été trouvé. */
export function montrerErreur(form, err, zone) {
  effacerErreurs(form);
  const nom = err && err.details && err.details.champ;
  const cible = nom && form.querySelector(`[name="${CSS.escape(nom)}"]`);
  if (cible) {
    cible.setAttribute('aria-invalid', 'true');
    const msg = form.querySelector(`[data-erreur-de="${CSS.escape(nom)}"]`);
    if (msg) msg.textContent = err.message;
    cible.focus();
    if (zone) zone.replaceChildren();
    return true;
  }
  if (zone) zone.replaceChildren(alerte('erreur', err.message || 'Une erreur est survenue.'));
  return false;
}

/* Exécute `action` en désactivant le bouton pour empêcher les doubles envois. */
export async function occupe(bouton, action) {
  if (bouton.disabled) return;
  bouton.disabled = true;
  try { return await action(); } finally { bouton.disabled = false; }
}

/* --- Tableaux et pagination --- */
export function tableau({ colonnes, lignes, vide = 'Aucun résultat.', legende }) {
  if (!lignes.length) return h('div', { class: 'vide' }, vide);
  return h('div', { class: 'tableau-conteneur' }, h('table',
    legende ? h('caption', { class: 'sr-only' }, legende) : null,
    h('thead', h('tr', colonnes.map(c => h('th', { scope: 'col', class: c.classe || '' }, c.titre)))),
    h('tbody', lignes.map(l => h('tr', colonnes.map(c => h('td', { class: c.classe || '' }, c.rendu(l))))))));
}

export function pagination({ page, limit, total, surPage }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  const debut = total ? (page - 1) * limit + 1 : 0, fin = Math.min(page * limit, total);
  return h('nav', { class: 'pagination', 'aria-label': 'Pagination' },
    h('span', `${nombre(debut)}–${nombre(fin)} sur ${nombre(total)}`),
    h('span', { class: 'actions' },
      h('button', { type: 'button', class: 'btn petit', disabled: page <= 1, onclick: () => surPage(page - 1) }, '← Précédent'),
      h('span', `Page ${page} / ${pages}`),
      h('button', { type: 'button', class: 'btn petit', disabled: page >= pages, onclick: () => surPage(page + 1) }, 'Suivant →')));
}

export const lien = (href, ...contenu) => h('a', { href }, ...contenu);
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
