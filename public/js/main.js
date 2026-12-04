/* Point d'entrée : session, coque de l'application et routeur par hash (#/parcelles/KIN-GOM-0000001). */
import { api, jeton } from './api.js';
import { etat, estAdmin } from './etat.js';
import { h, alerte, lien, ouvrirDialogue, LIBELLE_ROLE } from './ui.js';
import { pageConnexion, pageChangerMdp, formChangerMdp } from './vues/connexion.js';
import { vueTableau } from './vues/tableau.js';
import { vueListeParcelles, vueFiche, vueFormParcelle } from './vues/parcelles.js';
import { vueListePaiements, vueRecu } from './vues/paiements.js';
import { vueImpayes } from './vues/impayes.js';
import { vueAdmin } from './vues/admin.js';

const racine = document.getElementById('racine');

const ROUTES = [
  { re: /^\/$/, vue: vueTableau, titre: 'Tableau de bord', nav: '/' },
  { re: /^\/parcelles$/, vue: vueListeParcelles, titre: 'Parcelles', nav: '/parcelles' },
  { re: /^\/parcelles\/nouvelle$/, vue: vueFormParcelle, titre: 'Nouvelle parcelle', nav: '/parcelles' },
  { re: /^\/parcelles\/([^/]+)\/modifier$/, vue: vueFormParcelle, titre: 'Modifier une parcelle', nav: '/parcelles' },
  { re: /^\/parcelles\/([^/]+)$/, vue: vueFiche, titre: 'Fiche parcelle', nav: '/parcelles' },
  { re: /^\/paiements$/, vue: vueListePaiements, titre: 'Paiements', nav: '/paiements' },
  { re: /^\/recu\/([^/]+)$/, vue: vueRecu, titre: 'Reçu', nav: '/paiements' },
  { re: /^\/impayes$/, vue: vueImpayes, titre: 'Impayés', nav: '/impayes' },
  { re: /^\/admin$/, vue: vueAdmin, titre: 'Administration', nav: '/admin', admin: true },
];
const NAV = [['/', 'Tableau de bord'], ['/parcelles', 'Parcelles'], ['/paiements', 'Paiements'], ['/impayes', 'Impayés'], ['/admin', 'Administration']];

let numeroRendu = 0;
let nettoyages = [];
let ecouteurInstalle = false;
let cheminPrecedent = null;

function analyserHash() {
  const brut = location.hash.slice(1) || '/';
  const i = brut.indexOf('?');
  return { chemin: i < 0 ? brut : brut.slice(0, i), query: new URLSearchParams(i < 0 ? '' : brut.slice(i + 1)) };
}

async function rendre() {
  const mon = ++numeroRendu;
  nettoyages.forEach(f => f());
  nettoyages = [];
  const main = document.getElementById('contenu');
  if (!main) return;
  const { chemin, query } = analyserHash();
  const route = ROUTES.find(r => r.re.test(chemin));

  document.querySelectorAll('.nav a').forEach(a => { if (a.dataset.nav === (route && route.nav)) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  document.title = (route ? route.titre : 'Page introuvable') + ' — Taxes locatives';

  if (!route) { main.replaceChildren(h('div', { class: 'vide' }, 'Page introuvable. ', lien('#/', 'Retour au tableau de bord'))); return; }
  if (route.admin && !estAdmin()) { main.replaceChildren(alerte('erreur', 'Cette section est réservée aux administrateurs.')); return; }

  const ctx = { params: route.re.exec(chemin).slice(1).map(decodeURIComponent), query, actuel: () => mon === numeroRendu, recharger: () => rendre(), surNettoyage: f => nettoyages.push(f) };
  try {
    const noeud = await route.vue(ctx);
    if (mon !== numeroRendu) return;                       // l'utilisateur a navigué ailleurs pendant le chargement
    main.replaceChildren(noeud);
    if (chemin !== cheminPrecedent) { main.focus({ preventScroll: true }); window.scrollTo({ top: 0 }); }
    cheminPrecedent = chemin;
  } catch (e) {
    if (mon !== numeroRendu) return;
    main.replaceChildren(alerte('erreur', e.message || 'Erreur inattendue.'), h('p', lien('#/', 'Retour au tableau de bord')));
  }
}

function afficherCoque() {
  const liens = NAV.filter(([c]) => c !== '/admin' || estAdmin()).map(([c, t]) => h('a', { href: '#' + c, 'data-nav': c }, t));
  racine.replaceChildren(
    h('a', { href: '#contenu', class: 'sr-only', onclick: e => { e.preventDefault(); document.getElementById('contenu').focus(); } }, 'Aller au contenu'),
    etat.sante.simulation ? h('div', { class: 'bandeau-simulation' }, h('div', 'Environnement de simulation : données fictives, aucun paiement réel n\'est effectué.')) : null,
    h('header', { class: 'entete' }, h('div', { class: 'entete-contenu' },
      h('a', { class: 'marque', href: '#/' }, 'Taxes locatives', h('small', 'Ville de Kinshasa')),
      h('nav', { class: 'nav', 'aria-label': 'Navigation principale' }, liens),
      h('div', { class: 'compte' },
        h('span', etat.user.nom, LIBELLE_ROLE[etat.user.role] !== etat.user.nom ? [' ', h('span', { class: 'role' }, '(' + LIBELLE_ROLE[etat.user.role] + ')')] : null),
        h('button', { type: 'button', class: 'btn-entete', onclick: () => { const d = ouvrirDialogue({ titre: 'Changer mon mot de passe', corps: formChangerMdp({ surTermine: () => d.close() }) }); } }, 'Mot de passe'),
        h('button', { type: 'button', class: 'btn-entete', onclick: () => deconnecter() }, 'Déconnexion')))),
    h('main', { id: 'contenu', tabindex: '-1' }));
}

async function ouvrirSession() {
  const [ref, an] = await Promise.all([api('GET', '/api/referentiel'), api('GET', '/api/annees')]);
  etat.ref = ref;
  etat.annees = an.annees;
  afficherCoque();
  if (!ecouteurInstalle) { window.addEventListener('hashchange', rendre); ecouteurInstalle = true; }
  cheminPrecedent = null;
  await rendre();
}

function deconnecter(message = '') {
  jeton.ecrire('');
  etat.user = null; etat.ref = null;
  numeroRendu++;
  racine.replaceChildren(pageConnexion({ message, surConnecte: apresConnexion }));
  const champLogin = racine.querySelector('input[name=login]');
  if (champLogin) champLogin.focus();
}

async function apresConnexion(utilisateur) {
  etat.user = utilisateur;
  if (utilisateur.doitChanger) return afficherChangementObligatoire();
  if (!location.hash || location.hash === '#') location.hash = '#/';
  await ouvrirSession();
}

function afficherChangementObligatoire() {
  racine.replaceChildren(pageChangerMdp({ surTermine: async () => {
    try { etat.user = (await api('GET', '/api/auth/moi')).utilisateur; await ouvrirSession(); }
    catch { deconnecter(); }
  } }));
}

window.addEventListener('session-expiree', () => { if (etat.user) deconnecter('Votre session a expiré. Reconnectez-vous.'); });
window.addEventListener('mdp-a-changer', () => { if (etat.user) { etat.user.doitChanger = true; afficherChangementObligatoire(); } });

(async function demarrer() {
  try { etat.sante = await api('GET', '/api/sante'); }
  catch (e) { racine.replaceChildren(h('div', { class: 'connexion' }, alerte('erreur', e.message))); return; }
  if (jeton.lire()) {
    try { etat.user = (await api('GET', '/api/auth/moi')).utilisateur; }
    catch { jeton.ecrire(''); }
  }
  if (!etat.user) return deconnecter();
  if (etat.user.doitChanger) return afficherChangementObligatoire();
  try { await ouvrirSession(); } catch (e) { racine.replaceChildren(h('div', { class: 'connexion' }, alerte('erreur', e.message))); }
})();
