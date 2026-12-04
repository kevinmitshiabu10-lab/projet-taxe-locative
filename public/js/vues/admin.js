import { api, qs } from '../api.js';
import { etat } from '../etat.js';
import { h, nombre, dateHeure, tableau, pagination, champ, alerte, notifier, ouvrirDialogue, confirmer, montrerErreur, effacerErreurs, occupe, LIBELLE_ROLE } from '../ui.js';

const ONGLETS = [['utilisateurs', 'Utilisateurs'], ['exercice', 'Exercice fiscal'], ['journal', 'Journal d\'audit'], ['maintenance', 'Maintenance']];

export async function vueAdmin(ctx) {
  const onglet = ONGLETS.some(([k]) => k === ctx.query.get('onglet')) ? ctx.query.get('onglet') : 'utilisateurs';
  const contenu = await ({ utilisateurs, exercice, journal, maintenance }[onglet])(ctx);
  return h('div',
    h('div', { class: 'page-tete' }, h('div', h('h1', 'Administration'), h('p', { class: 'sous-titre' }, 'Réservé aux administrateurs. Toutes les actions sont journalisées.'))),
    h('nav', { class: 'onglets', 'aria-label': 'Sections d\'administration' }, ONGLETS.map(([k, t]) => h('a', { href: '#/admin' + qs({ onglet: k === 'utilisateurs' ? '' : k }), 'aria-current': k === onglet ? 'page' : null }, t))),
    contenu);
}

/* ------------------------------------------------------------------ Utilisateurs ------------------------------------------------------------------ */
async function utilisateurs(ctx) {
  const { items } = await api('GET', '/api/utilisateurs');

  const dialogueMdp = u => {
    const zone = h('div');
    const bouton = h('button', { type: 'submit', class: 'btn primaire' }, 'Réinitialiser');
    const form = h('form', { class: 'pile', novalidate: true, onsubmit: e => {
      e.preventDefault();
      occupe(bouton, async () => {
        try { await api('PUT', `/api/utilisateurs/${encodeURIComponent(u.id)}/mot-de-passe`, { corps: { mdp: form.elements.mdp.value } }); dlg.close(); notifier(`Mot de passe de ${u.login} réinitialisé : il devra le changer à sa prochaine connexion.`); }
        catch (err) { montrerErreur(form, err, zone); }
      });
    } },
      h('p', `Définissez un mot de passe provisoire pour ${u.nom}. Ses sessions ouvertes seront fermées.`),
      champ({ label: 'Mot de passe provisoire', nom: 'mdp', type: 'password', requis: true, autocomplete: 'new-password', minlength: 10, aide: 'Au moins 10 caractères.' }),
      zone, h('div', { class: 'actions fin' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Annuler'), bouton));
    const dlg = ouvrirDialogue({ titre: 'Réinitialiser le mot de passe', corps: form });
    form.elements.mdp.focus();
  };

  const supprimer = async u => {
    const c = await confirmer({ titre: 'Supprimer l\'utilisateur', message: `Le compte « ${u.login} » sera supprimé. Son historique dans le journal est conservé.`, libelle: 'Supprimer', danger: true });
    if (!c.ok) return;
    try { await api('DELETE', `/api/utilisateurs/${encodeURIComponent(u.id)}`); notifier('Utilisateur supprimé.'); ctx.recharger(); }
    catch (e) { notifier(e.message, 'erreur'); }
  };

  const changerRole = async (u, select) => {
    try { await api('PUT', `/api/utilisateurs/${encodeURIComponent(u.id)}/role`, { corps: { role: select.value } }); notifier(`Rôle de ${u.login} : ${LIBELLE_ROLE[select.value]}.`); ctx.recharger(); }
    catch (e) { select.value = u.role; notifier(e.message, 'erreur'); }
  };

  const zone = h('div');
  const bouton = h('button', { type: 'submit', class: 'btn primaire' }, 'Créer le compte');
  const form = h('form', { class: 'formulaire', novalidate: true, onsubmit: e => {
    e.preventDefault();
    occupe(bouton, async () => {
      effacerErreurs(form);
      try {
        const v = Object.fromEntries(new FormData(form));
        await api('POST', '/api/utilisateurs', { corps: { nom: v.nom, login: v.login, role: v.role, mdp: v.mdp } });
        notifier(`Compte ${v.login} créé. Il devra changer son mot de passe à la première connexion.`);
        ctx.recharger();
      } catch (err) { montrerErreur(form, err, zone); }
    });
  } },
    champ({ label: 'Nom complet', nom: 'nom', requis: true, maxlength: 100, autocomplete: 'off' }),
    champ({ label: 'Identifiant', nom: 'login', requis: true, minlength: 3, maxlength: 30, autocomplete: 'off', autocapitalize: 'none', aide: 'Lettres minuscules, chiffres, point, tiret.' }),
    champ({ label: 'Rôle', nom: 'role', options: etat.ref.roles.map(r => ({ valeur: r, libelle: LIBELLE_ROLE[r] })), valeur: 'agent' }),
    champ({ label: 'Mot de passe provisoire', nom: 'mdp', type: 'password', requis: true, autocomplete: 'new-password', minlength: 10, aide: 'Au moins 10 caractères.' }),
    h('div', { class: 'plein' }, zone), h('div', { class: 'actions fin plein' }, bouton));

  return h('div',
    h('section', { class: 'carte' }, h('div', { class: 'carte-tete' }, h('h2', 'Comptes')),
      tableau({
        legende: 'Comptes utilisateurs', vide: 'Aucun utilisateur.',
        colonnes: [
          { titre: 'Nom', rendu: u => u.nom }, { titre: 'Identifiant', rendu: u => h('span', { class: 'mono' }, u.login) },
          { titre: 'Rôle', rendu: u => { const s = h('select', { 'aria-label': `Rôle de ${u.login}`, value: u.role, disabled: u.id === etat.user.id, onchange: () => changerRole(u, s) }, etat.ref.roles.map(r => h('option', { value: r }, LIBELLE_ROLE[r]))); return s; } },
          { titre: 'Mot de passe', rendu: u => (u.doitChanger ? h('span', { class: 'pastille alerte' }, 'À changer') : h('span', { class: 'doux' }, 'Défini')) },
          { titre: '', classe: 'actions-cellule', rendu: u => h('span', { class: 'actions' },
            h('button', { type: 'button', class: 'btn petit', onclick: () => dialogueMdp(u) }, 'Réinitialiser le mot de passe'),
            h('button', { type: 'button', class: 'btn petit danger', disabled: u.id === etat.user.id, onclick: () => supprimer(u) }, 'Supprimer')) },
        ],
        lignes: items,
      })),
    h('section', { class: 'carte' }, h('div', { class: 'carte-tete' }, h('h2', 'Nouveau compte')), h('div', { class: 'carte-corps' }, form)));
}

/* ------------------------------------------------------------------ Exercice fiscal ------------------------------------------------------------------ */
async function exercice() {
  const resultat = h('div');
  const annee = champ({ label: 'Exercice à ouvrir', nom: 'annee', type: 'number', valeur: String(etat.anneeCourante), min: 2000, max: etat.anneeCourante + 1, requis: true });
  const bouton = h('button', { type: 'button', class: 'btn primaire' }, 'Ouvrir l\'exercice');
  bouton.addEventListener('click', async () => {
    const n = annee.querySelector('input').value;
    const c = await confirmer({ titre: `Ouvrir l'exercice ${n}`, message: `Chaque parcelle qui n'a pas encore de taxe pour ${n} recevra le montant de sa dernière taxe connue. Les parcelles déjà taxées ne sont pas modifiées.`, libelle: 'Ouvrir l\'exercice' });
    if (!c.ok) return;
    occupe(bouton, async () => {
      try {
        const r = await api('POST', `/api/exercices/${encodeURIComponent(n)}/ouvrir`, {});
        resultat.replaceChildren(alerte('succes', `Exercice ${r.annee} : ${nombre(r.parcellesTaxees)} parcelle(s) taxée(s).`));
        if (!etat.annees.includes(r.annee)) etat.annees = [r.annee, ...etat.annees].sort((a, b) => b - a);
      } catch (e) { resultat.replaceChildren(alerte('erreur', e.message)); }
    });
  });
  return h('section', { class: 'carte' }, h('div', { class: 'carte-tete' }, h('h2', 'Ouverture d\'un exercice')),
    h('div', { class: 'carte-corps pile' },
      h('p', { class: 'doux' }, 'Reprend automatiquement la dernière taxe de chaque parcelle pour le nouvel exercice. Opération rejouable sans risque : une parcelle déjà taxée n\'est jamais écrasée. Le barème exact (indexation, exonérations) reste à définir avec la Ville.'),
      annee, bouton, resultat));
}

/* ------------------------------------------------------------------ Journal ------------------------------------------------------------------ */
async function journal(ctx) {
  const page = Number(ctx.query.get('page')) || 1;
  const r = await api('GET', '/api/journal' + qs({ page, limit: 50 }));
  return h('section', { class: 'carte' }, h('div', { class: 'carte-tete' }, h('h2', 'Journal d\'audit'), h('span', { class: 'doux petit' }, 'Du plus récent au plus ancien')),
    tableau({
      legende: 'Journal d\'audit', vide: 'Journal vide.',
      colonnes: [{ titre: 'Date', rendu: e => dateHeure(e.t) }, { titre: 'Utilisateur', rendu: e => h('span', { class: 'mono' }, e.u) }, { titre: 'Action', rendu: e => e.a }],
      lignes: r.items,
    }),
    pagination({ page: r.page, limit: r.limit, total: r.total, surPage: n => { location.hash = '#/admin' + qs({ onglet: 'journal', page: n > 1 ? n : '' }); } }));
}

/* ------------------------------------------------------------------ Maintenance ------------------------------------------------------------------ */
async function maintenance() {
  const sortieRecon = h('div'), sortieDemo = h('div');
  const recon = h('button', { type: 'button', class: 'btn', onclick: () => occupe(recon, async () => {
    try { const r = await api('POST', '/api/maintenance/reconcilier', {}); sortieRecon.replaceChildren(alerte(r.parcellesCorrigees ? 'attention' : 'succes', r.parcellesCorrigees ? `${nombre(r.parcellesCorrigees)} parcelle(s) corrigée(s) : leur situation ne correspondait plus à leurs paiements confirmés.` : 'Aucun écart : la situation de toutes les parcelles correspond à leurs paiements confirmés.')); }
    catch (e) { sortieRecon.replaceChildren(alerte('erreur', e.message)); }
  }) }, 'Lancer la réconciliation');

  const blocs = [h('section', { class: 'carte' }, h('div', { class: 'carte-tete' }, h('h2', 'Réconciliation')),
    h('div', { class: 'carte-corps pile' }, h('p', { class: 'doux' }, 'Recalcule la situation fiscale de chaque parcelle à partir des seuls paiements confirmés et corrige les écarts. Utile après un incident ou une restauration. Sans effet sur des données saines.'), recon, sortieRecon))];

  if (etat.sante.simulation) {
    const nb = champ({ label: 'Nombre de parcelles', nom: 'nb', type: 'number', valeur: '300', min: 1, max: 5000 });
    const demo = h('button', { type: 'button', class: 'btn', onclick: () => occupe(demo, async () => {
      try { const r = await api('POST', '/api/simulation/donnees', { corps: { nb: Number(nb.querySelector('input').value) } }); sortieDemo.replaceChildren(alerte('succes', `${nombre(r.parcelles)} parcelles et ${nombre(r.paiements)} paiements fictifs ajoutés.`)); }
      catch (e) { sortieDemo.replaceChildren(alerte('erreur', e.message)); }
    }) }, 'Générer les données');
    blocs.push(h('section', { class: 'carte' }, h('div', { class: 'carte-tete' }, h('h2', 'Données de démonstration'), h('span', { class: 'pastille alerte' }, 'Simulation')),
      h('div', { class: 'carte-corps pile' }, h('p', { class: 'doux' }, 'Ajoute des parcelles et des paiements entièrement fictifs (noms et adresses inventés) répartis dans les 24 communes, pour tester les écrans et les performances. Indisponible hors simulation.'), nb, demo, sortieDemo)));
  }
  return h('div', blocs);
}
