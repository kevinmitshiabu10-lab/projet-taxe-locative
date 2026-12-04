import { api, qs, cleIdempotence } from '../api.js';
import { etat, estAdmin, peutEcrire } from '../etat.js';
import { h, usd, usdSaisie, parseUsd, dateFr, dateHeure, nombre, tableau, pagination, pastille, lien, champ, alerte, notifier, ouvrirDialogue, confirmer, montrerErreur, effacerErreurs, occupe, LIBELLE_MODE } from '../ui.js';

/* Boutons d'action d'une ligne de paiement : reçu, vérification auprès de l'opérateur, annulation (administrateur). */
export function actionsPaiement(p, surChange) {
  const boutons = [];
  if (p.statut === 'Confirmé') boutons.push(h('a', { class: 'btn petit', href: '#/recu/' + encodeURIComponent(p.id) }, 'Reçu'));
  if (p.statut === 'En attente' && p.mode !== 'especes' && peutEcrire()) {
    const b = h('button', { type: 'button', class: 'btn petit', onclick: () => occupe(b, async () => {
      try { const r = await api('POST', `/api/paiements/${encodeURIComponent(p.id)}/verifier`, {}); notifier(`Paiement ${r.statut.toLowerCase()}.`); surChange(); }
      catch (e) { notifier(e.message, 'erreur'); }
    }) }, 'Vérifier');
    boutons.push(b);
  }
  if (estAdmin() && (p.statut === 'Confirmé' || p.statut === 'En attente')) {
    boutons.push(h('button', { type: 'button', class: 'btn petit danger', onclick: async () => {
      const c = await confirmer({ titre: 'Annuler ce paiement', message: `Le paiement de ${usd(p.montantCents)} (${LIBELLE_MODE[p.mode]}) sera annulé et le montant retiré de la situation fiscale. Cette action est tracée et irréversible.`, libelle: 'Annuler le paiement', danger: true, motif: true });
      if (!c.ok) return;
      try { await api('POST', `/api/paiements/${encodeURIComponent(p.id)}/annuler`, { corps: { motif: c.motif } }); notifier('Paiement annulé.'); surChange(); }
      catch (e) { notifier(e.message, 'erreur'); }
    } }, 'Annuler'));
  }
  return h('span', { class: 'actions' }, boutons);
}

/* ------------------------------------------------------------------ Liste ------------------------------------------------------------------ */
export async function vueListePaiements(ctx) {
  const f = { statut: ctx.query.get('statut') || '', mode: ctx.query.get('mode') || '', annee: ctx.query.get('annee') || '', page: Number(ctx.query.get('page')) || 1 };
  const zone = h('div', { 'aria-live': 'polite' });
  let seq = 0;

  async function charger() {
    const mon = ++seq;
    history.replaceState(null, '', '#/paiements' + qs({ ...f, page: f.page > 1 ? f.page : '' }));
    try {
      const r = await api('GET', '/api/paiements' + qs({ ...f, limit: 25 }));
      if (mon !== seq || !ctx.actuel()) return;
      zone.replaceChildren(
        tableau({
          legende: 'Liste des paiements', vide: 'Aucun paiement ne correspond à ces critères.',
          colonnes: [
            { titre: 'Date', rendu: p => dateFr(p.date) },
            { titre: 'N° de reçu', rendu: p => (p.numeroRecu ? h('span', { class: 'mono' }, p.numeroRecu) : h('span', { class: 'doux' }, '—')) },
            { titre: 'Parcelle', rendu: p => lien('#/parcelles/' + encodeURIComponent(p.parcelleId), h('span', { class: 'mono' }, p.parcelleId)) },
            { titre: 'Année', rendu: p => String(p.annee) },
            { titre: 'Mode', rendu: p => LIBELLE_MODE[p.mode] || p.mode },
            { titre: 'Montant', classe: 'num', rendu: p => usd(p.montantCents) },
            { titre: 'Statut', rendu: p => pastille(p.statut) },
            { titre: 'Agent', rendu: p => p.agent },
            { titre: '', classe: 'actions-cellule', rendu: p => actionsPaiement(p, charger) },
          ],
          lignes: r.items,
        }),
        pagination({ page: r.page, limit: r.limit, total: r.total, surPage: n => { f.page = n; charger(); } }));
    } catch (e) { if (mon === seq) zone.replaceChildren(alerte('erreur', e.message)); }
  }

  const sel = (label, nom, options, valeur, maj) => {
    const c = champ({ label, nom, options, valeur });
    c.querySelector('select').addEventListener('change', e => { maj(e.target.value); f.page = 1; charger(); });
    return c;
  };
  const filtres = h('div', { class: 'filtres' },
    sel('Statut', 'statut', [{ valeur: '', libelle: 'Tous' }, ...etat.ref.statutsPaiement.map(s => ({ valeur: s, libelle: s }))], f.statut, v => { f.statut = v; }),
    sel('Mode', 'mode', [{ valeur: '', libelle: 'Tous' }, ...etat.ref.modes.map(m => ({ valeur: m, libelle: LIBELLE_MODE[m] }))], f.mode, v => { f.mode = v; }),
    sel('Année', 'annee', [{ valeur: '', libelle: 'Toutes' }, ...etat.annees.map(a => ({ valeur: String(a), libelle: String(a) }))], f.annee, v => { f.annee = v; }));

  charger();
  return h('div', h('div', { class: 'page-tete' }, h('div', h('h1', 'Paiements'), h('p', { class: 'sous-titre' }, 'Historique complet : un paiement n\'est jamais supprimé, seulement annulé avec un motif.'))),
    h('section', { class: 'carte' }, filtres, zone));
}

/* ------------------------------------------------------------------ Encaissement ------------------------------------------------------------------ */
const NUMEROS_TEST = [['…00', 'Refus immédiat (solde insuffisant)'], ['…01', 'Le client ne répond pas : reste « En attente »'], ['…02', 'Le client refuse la demande'], ['…03', 'Confirmation envoyée deux fois (comptée une seule fois)'], ['…04', 'Panne de l\'opérateur'], ['autre', 'Confirmation après quelques secondes']];

/* parcelle : réponse de GET /api/parcelles/:id (avec `fiscal`). */
export function dialogueEncaissement({ parcelle, annee, surTermine }) {
  const dues = parcelle.fiscal.filter(x => x.resteCents > 0);
  if (!dues.length) { notifier('Rien à encaisser : toutes les taxes de cette parcelle sont soldées.'); return; }

  let cle = cleIdempotence();
  let minuteur = null;
  let paiementCree = false;
  const corps = h('div');
  const arreterSuivi = () => { if (minuteur) { clearInterval(minuteur); minuteur = null; } };
  const dlg = ouvrirDialogue({ titre: 'Encaisser une taxe', corps, surFermeture: () => { arreterSuivi(); if (paiementCree && surTermine) surTermine(); } });

  const resume = h('dl', { class: 'fiche' }, h('dt', 'Parcelle'), h('dd', h('span', { class: 'mono' }, parcelle.id), ' — ', parcelle.adresse), h('dt', 'Responsable'), h('dd', parcelle.responsable.nom));

  function afficherFormulaire(erreurInitiale) {
    arreterSuivi();
    const zone = h('div');
    if (erreurInitiale) zone.append(alerte('erreur', erreurInitiale));
    const resteDe = a => (dues.find(x => x.annee === Number(a)) || dues[0]).resteCents;
    const choixAnnee = champ({ label: 'Exercice', nom: 'annee', options: dues.map(x => ({ valeur: String(x.annee), libelle: `${x.annee} — reste ${usd(x.resteCents)}` })), valeur: String(annee && dues.some(x => x.annee === annee) ? annee : dues[0].annee) });
    const montant = champ({ label: 'Montant (USD)', nom: 'montant', valeur: usdSaisie(resteDe(choixAnnee.querySelector('select').value)), requis: true, inputmode: 'decimal', autocomplete: 'off', aide: 'Au maximum le reste à payer ; paiement partiel possible.' });
    const tel = champ({ label: 'Téléphone du client', nom: 'telephone', type: 'tel', autocomplete: 'off', inputmode: 'tel', aide: 'Numéro Mobile Money, ex. 0840000012. Le client valide sur son téléphone.', classe: 'cache' });
    const mode = h('fieldset', h('legend', 'Mode de paiement'), h('div', { class: 'choix' },
      etat.ref.modes.map((m, i) => h('label', h('input', { type: 'radio', name: 'mode', value: m, checked: i === 0 }), LIBELLE_MODE[m]))));
    const aideTest = etat.sante.simulateurPaiement ? h('details', { class: 'aide-test cache' }, h('summary', 'Numéros de test du simulateur (les deux derniers chiffres)'),
      h('table', h('tbody', NUMEROS_TEST.map(([n, d]) => h('tr', h('td', { class: 'mono' }, n), h('td', d)))))) : null;

    const bouton = h('button', { type: 'submit', class: 'btn primaire' }, 'Encaisser');
    const form = h('form', { class: 'pile', novalidate: true, onsubmit: e => {
      e.preventDefault();
      occupe(bouton, async () => {
        effacerErreurs(form);
        const v = Object.fromEntries(new FormData(form));
        const cents = parseUsd(v.montant);
        if (!cents) return montrerErreur(form, { details: { champ: 'montant' }, message: 'Montant invalide (exemple : 25 ou 25,50).' });
        if (cents > resteDe(v.annee)) return montrerErreur(form, { details: { champ: 'montant' }, message: `Le montant dépasse le reste à payer (${usd(resteDe(v.annee))}).` });
        const mobile = v.mode !== 'especes';
        try {
          const r = await api('POST', '/api/paiements', { corps: { parcelleId: parcelle.id, annee: Number(v.annee), montantCents: cents, mode: v.mode, ...(mobile ? { telephone: v.telephone } : {}) }, entetes: { 'Idempotency-Key': cle } });
          paiementCree = true;
          afficherSuivi(r.paiement, r.message);
        } catch (err) {
          if (err.details && err.details.champ === 'montantCents') err.details.champ = 'montant';
          montrerErreur(form, err, zone);
        }
      });
    } },
      resume, choixAnnee, montant, mode, tel, aideTest, zone, h('div', { class: 'actions fin' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Fermer'), bouton));

    form.elements.annee.addEventListener('change', e => { form.elements.montant.value = usdSaisie(resteDe(e.target.value)); });
    form.addEventListener('change', e => {
      if (e.target.name !== 'mode') return;
      const mobile = e.target.value !== 'especes';
      tel.classList.toggle('cache', !mobile);
      tel.querySelector('input').required = mobile;
      if (aideTest) aideTest.classList.toggle('cache', !mobile);
    });
    corps.replaceChildren(form);
    form.elements.montant.focus();
    form.elements.montant.select();
  }

  /* Résultat de l'encaissement. « En attente » : on interroge le serveur toutes les 2 s (le webhook de l'opérateur met à jour le statut). */
  function afficherSuivi(p, message) {
    arreterSuivi();
    if (p.statut === 'Confirmé') {
      corps.replaceChildren(resume, alerte('succes', h('strong', 'Paiement confirmé. '), `${usd(p.montantCents)} encaissés — reçu n° `, h('span', { class: 'mono' }, p.numeroRecu || '—'), '.'),
        h('div', { class: 'actions fin' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Fermer'),
          h('a', { class: 'btn primaire', href: '#/recu/' + encodeURIComponent(p.id), onclick: () => dlg.close() }, 'Voir le reçu')));
      return;
    }
    if (p.statut === 'Échoué' || p.statut === 'Annulé') {
      corps.replaceChildren(resume, alerte('erreur', h('strong', `Paiement ${p.statut.toLowerCase()}. `), p.note || message || 'Aucune somme n\'a été encaissée.'),
        h('div', { class: 'actions fin' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Fermer'),
          h('button', { type: 'button', class: 'btn primaire', onclick: () => { cle = cleIdempotence(); afficherFormulaire(); } }, 'Réessayer')));
      return;
    }
    // En attente
    const debut = Date.now();
    const etatEl = h('span', 'En attente de la validation du client sur son téléphone…');
    const verifier = h('button', { type: 'button', class: 'btn', onclick: () => occupe(verifier, async () => {
      try { const r = await api('POST', `/api/paiements/${encodeURIComponent(p.id)}/verifier`, {}); if (r.statut !== 'En attente') afficherSuivi(r); else notifier('Toujours en attente chez l\'opérateur.'); }
      catch (e) { notifier(e.message, 'erreur'); }
    }) }, 'Vérifier auprès de l\'opérateur');
    corps.replaceChildren(resume,
      alerte('info', h('div', { class: 'etat-attente' }, h('span', { class: 'roue', 'aria-hidden': 'true' }), etatEl),
        h('div', { class: 'petit doux' }, `Demande de ${usd(p.montantCents)} envoyée au ${p.telephone} (${LIBELLE_MODE[p.mode]}). Référence : `, h('span', { class: 'mono' }, p.id))),
      h('p', { class: 'petit doux' }, 'Vous pouvez fermer cette fenêtre : le paiement sera pris en compte dès que l\'opérateur le confirme.'),
      h('div', { class: 'actions fin' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Fermer'), verifier));
    minuteur = setInterval(async () => {
      try {
        const r = await api('GET', `/api/paiements/${encodeURIComponent(p.id)}`);
        if (r.statut !== 'En attente') return afficherSuivi(r);
        if (Date.now() - debut > 120000) { arreterSuivi(); etatEl.textContent = 'Toujours en attente. Utilisez « Vérifier » ou fermez : la confirmation sera appliquée automatiquement.'; }
      } catch { /* erreur réseau passagère : on réessaie au prochain tour */ }
    }, 2000);
  }

  afficherFormulaire();
}

/* ------------------------------------------------------------------ Reçu ------------------------------------------------------------------ */
export async function vueRecu(ctx) {
  const r = await api('GET', `/api/paiements/${encodeURIComponent(ctx.params[0])}/recu`);
  const p = r.paiement, pa = r.parcelle;
  const ligne = (t, v) => (v ? [h('dt', t), h('dd', v)] : []);
  return h('div',
    h('div', { class: 'page-tete pas-impression' }, h('div', h('div', { class: 'fil' }, lien(pa ? '#/parcelles/' + encodeURIComponent(pa.id) : '#/paiements', '← Retour')), h('h1', 'Reçu de paiement')),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn primaire', onclick: () => window.print() }, 'Imprimer'))),
    h('article', { class: 'recu' },
      h('header', h('div', { class: 'petit-titre' }, 'Ville de Kinshasa — Taxes locatives'), h('h1', 'Reçu de paiement'), h('div', { class: 'numero' }, 'N° ' + p.numeroRecu)),
      h('dl',
        ...ligne('Date', dateFr(p.date)),
        ...ligne('Parcelle', pa ? pa.id : p.parcelleId),
        ...ligne('Adresse', pa ? `${pa.adresse}, ${pa.quartier}, ${pa.commune}` : ''),
        ...ligne('Responsable fiscal', pa ? pa.responsable : ''),
        ...ligne('Exercice', String(p.annee)),
        ...ligne('Mode de paiement', LIBELLE_MODE[p.mode] || p.mode),
        ...ligne('Téléphone', p.mode !== 'especes' ? p.telephone : ''),
        ...ligne('Transaction opérateur', p.transactionId),
        ...ligne('Encaissé par', p.agent)),
      h('div', { class: 'total' }, h('span', 'Montant payé'), h('span', usd(p.montantCents))),
      h('footer', `Document émis le ${dateHeure(r.emisLe)}. Ce reçu est généré par le système ; son authenticité se vérifie par le numéro ci-dessus.`)));
}
