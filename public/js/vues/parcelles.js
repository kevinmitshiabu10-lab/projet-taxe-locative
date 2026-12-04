import { api, qs } from '../api.js';
import { etat, estAdmin, peutEcrire } from '../etat.js';
import { h, usd, usdSaisie, parseUsd, dateFr, dateHeure, nombre, tableau, pagination, pastille, lien, champ, alerte, notifier, ouvrirDialogue, confirmer, montrerErreur, effacerErreurs, occupe, debounce, LIBELLE_FILTRE, LIBELLE_MODE } from '../ui.js';
import { actionsPaiement, dialogueEncaissement } from './paiements.js';

/* ------------------------------------------------------------------ Liste ------------------------------------------------------------------ */
export async function vueListeParcelles(ctx) {
  const f = {
    q: ctx.query.get('q') || '', commune: ctx.query.get('commune') || '', statut: ctx.query.get('statut') || 'tous',
    annee: ctx.query.get('annee') || String(etat.anneeCourante), page: Number(ctx.query.get('page')) || 1,
  };
  const zone = h('div', { 'aria-live': 'polite' });
  let seq = 0;

  async function charger() {
    const mon = ++seq;
    const pour = { q: f.q, commune: f.commune, statut: f.statut === 'tous' ? '' : f.statut, annee: Number(f.annee) === etat.anneeCourante ? '' : f.annee };
    history.replaceState(null, '', '#/parcelles' + qs({ ...pour, page: f.page > 1 ? f.page : '' }));   // l'adresse reste partageable sans recharger la vue
    try {
      const r = await api('GET', '/api/parcelles' + qs({ ...pour, annee: f.annee, page: f.page, limit: 25 }));
      if (mon !== seq || !ctx.actuel()) return;
      zone.replaceChildren(
        tableau({
          legende: `Parcelles, exercice ${f.annee}`, vide: 'Aucune parcelle ne correspond à ces critères.',
          colonnes: [
            { titre: 'N° parcelle', rendu: p => lien('#/parcelles/' + encodeURIComponent(p.id), h('span', { class: 'mono' }, p.id)) },
            { titre: 'Adresse', rendu: p => [p.adresse, h('div', { class: 'petit doux' }, p.quartier)] },
            { titre: 'Commune', rendu: p => p.commune },
            { titre: 'Responsable', rendu: p => [p.responsable.nom, p.responsable.telephone ? h('div', { class: 'petit doux' }, p.responsable.telephone) : null] },
            { titre: 'Taxe', classe: 'num', rendu: p => (p.situation.statut === 'Non taxée' ? '—' : usd(p.situation.duCents)) },
            { titre: 'Payé', classe: 'num', rendu: p => (p.situation.statut === 'Non taxée' ? '—' : usd(p.situation.payeCents)) },
            { titre: 'Reste', classe: 'num', rendu: p => (p.situation.statut === 'Non taxée' ? '—' : usd(Math.max(p.situation.resteCents, 0))) },
            { titre: 'Statut', rendu: p => pastille(p.situation.statut) },
          ],
          lignes: r.items,
        }),
        pagination({ page: r.page, limit: r.limit, total: r.total, surPage: n => { f.page = n; charger(); window.scrollTo({ top: 0 }); } }));
    } catch (e) { if (mon === seq) zone.replaceChildren(alerte('erreur', e.message)); }
  }

  const recherche = champ({ label: 'Recherche', nom: 'q', type: 'search', valeur: f.q, placeholder: 'N°, adresse, quartier, responsable…', autocomplete: 'off', classe: 'grand' });
  recherche.querySelector('input').addEventListener('input', debounce(e => { f.q = e.target.value.trim(); f.page = 1; charger(); }, 300));
  const sel = (label, nom, options, valeur, maj) => {
    const c = champ({ label, nom, options, valeur });
    c.querySelector('select').addEventListener('change', e => { maj(e.target.value); f.page = 1; charger(); });
    return c;
  };
  const filtres = h('div', { class: 'filtres' }, recherche,
    sel('Commune', 'commune', [{ valeur: '', libelle: 'Toutes' }, ...etat.ref.communes.map(c => ({ valeur: c, libelle: c }))], f.commune, v => { f.commune = v; }),
    sel('Statut', 'statut', etat.ref.filtresStatut.map(s => ({ valeur: s, libelle: LIBELLE_FILTRE[s] || s })), f.statut, v => { f.statut = v; }),
    sel('Exercice', 'annee', etat.annees.map(a => ({ valeur: String(a), libelle: String(a) })), f.annee, v => { f.annee = v; }));

  charger();
  return h('div',
    h('div', { class: 'page-tete' }, h('div', h('h1', 'Parcelles'), h('p', { class: 'sous-titre' }, 'Registre des parcelles et situation fiscale de l\'exercice sélectionné.')),
      peutEcrire() ? h('a', { class: 'btn primaire', href: '#/parcelles/nouvelle' }, 'Nouvelle parcelle') : null),
    h('section', { class: 'carte' }, filtres, zone));
}

/* ------------------------------------------------------------------ Fiche ------------------------------------------------------------------ */
function dialogueTaxe({ parcelle, surTermine }) {
  const annee = champ({ label: 'Exercice', nom: 'annee', type: 'number', valeur: String(etat.anneeCourante), requis: true, min: 2000, max: etat.anneeCourante + 1 });
  const montant = champ({ label: 'Taxe due (USD)', nom: 'montant', requis: true, inputmode: 'decimal', autocomplete: 'off', aide: 'Remplace la taxe existante pour cet exercice. Les paiements déjà reçus sont conservés.' });
  const zone = h('div');
  const bouton = h('button', { type: 'submit', class: 'btn primaire' }, 'Enregistrer');
  const form = h('form', { class: 'pile', novalidate: true, onsubmit: e => {
    e.preventDefault();
    occupe(bouton, async () => {
      effacerErreurs(form);
      const v = Object.fromEntries(new FormData(form));
      const cents = parseUsd(v.montant);
      if (cents === null) return montrerErreur(form, { details: { champ: 'montant' }, message: 'Montant invalide (exemple : 120 ou 120,50).' });
      try { await api('PUT', `/api/parcelles/${encodeURIComponent(parcelle.id)}/taxations/${encodeURIComponent(v.annee)}`, { corps: { montantCents: cents } }); dlg.close(); notifier('Taxe enregistrée.'); surTermine(); }
      catch (err) { if (err.details && err.details.champ === 'montantCents') err.details.champ = 'montant'; montrerErreur(form, err, zone); }
    });
  } }, annee, montant, zone, h('div', { class: 'actions fin' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Annuler'), bouton));
  const dlg = ouvrirDialogue({ titre: 'Définir la taxe d\'un exercice', corps: form });
  form.elements.montant.focus();
}

export async function vueFiche(ctx) {
  const id = ctx.params[0];
  const p = await api('GET', `/api/parcelles/${encodeURIComponent(id)}`);
  const cour = p.fiscal.find(x => x.annee === etat.anneeCourante);
  const resteTotal = p.fiscal.reduce((s, x) => s + Math.max(x.resteCents, 0), 0);
  const positionnee = p.latitude !== null && p.longitude !== null;

  const supprimer = async () => {
    const c = await confirmer({ titre: 'Supprimer la parcelle', message: `La parcelle ${p.id} sera supprimée définitivement. Impossible si des paiements y sont rattachés.`, libelle: 'Supprimer', danger: true });
    if (!c.ok) return;
    try { await api('DELETE', `/api/parcelles/${encodeURIComponent(p.id)}`); notifier('Parcelle supprimée.'); location.hash = '#/parcelles'; }
    catch (e) { notifier(e.message, 'erreur'); }
  };

  return h('div',
    h('div', { class: 'page-tete' },
      h('div', h('div', { class: 'fil' }, lien('#/parcelles', '← Parcelles')),
        h('h1', h('span', { class: 'mono' }, p.id)), h('p', { class: 'sous-titre' }, p.adresse, ', ', p.commune)),
      h('div', { class: 'actions' },
        peutEcrire() && resteTotal > 0 ? h('button', { type: 'button', class: 'btn primaire', onclick: () => dialogueEncaissement({ parcelle: p, surTermine: ctx.recharger }) }, 'Encaisser') : null,
        peutEcrire() ? h('a', { class: 'btn', href: `#/parcelles/${encodeURIComponent(p.id)}/modifier` }, 'Modifier') : null,
        estAdmin() ? h('button', { type: 'button', class: 'btn danger', onclick: supprimer }, 'Supprimer') : null)),

    h('div', { class: 'grille g-fiche' },
      h('section', { class: 'carte' }, h('div', { class: 'carte-tete' }, h('h2', 'Identification')),
        h('div', { class: 'carte-corps' }, h('dl', { class: 'fiche' },
          h('dt', 'Adresse'), h('dd', p.adresse),
          h('dt', 'Quartier'), h('dd', p.quartier),
          h('dt', 'Commune'), h('dd', p.commune),
          h('dt', 'Responsable'), h('dd', p.responsable.nom),
          h('dt', 'Téléphone'), h('dd', p.responsable.telephone || '—'),
          h('dt', 'Position'), h('dd', positionnee
            ? [h('span', { class: 'mono' }, `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}`), ' ', h('a', { href: `https://www.openstreetmap.org/?mlat=${p.latitude}&mlon=${p.longitude}#map=18/${p.latitude}/${p.longitude}`, target: '_blank', rel: 'noopener noreferrer' }, 'carte')]
            : 'Non renseignée'),
          h('dt', 'Créée le'), h('dd', dateHeure(p.creeLe))))),

      h('section', { class: 'carte' },
        h('div', { class: 'carte-tete' }, h('h2', 'Situation fiscale par exercice'), estAdmin() ? h('button', { type: 'button', class: 'btn petit', onclick: () => dialogueTaxe({ parcelle: p, surTermine: ctx.recharger }) }, 'Définir une taxe') : null),
        tableau({
          legende: 'Situation fiscale par exercice', vide: 'Aucune taxe enregistrée pour cette parcelle.',
          colonnes: [
            { titre: 'Exercice', rendu: x => String(x.annee) },
            { titre: 'Taxe', classe: 'num', rendu: x => usd(x.duCents) },
            { titre: 'Payé', classe: 'num', rendu: x => usd(x.payeCents) },
            { titre: 'Reste', classe: 'num', rendu: x => usd(Math.max(x.resteCents, 0)) },
            { titre: 'Statut', rendu: x => pastille(x.statut) },
            { titre: '', classe: 'actions-cellule', rendu: x => (peutEcrire() && x.resteCents > 0 ? h('button', { type: 'button', class: 'btn petit', onclick: () => dialogueEncaissement({ parcelle: p, annee: x.annee, surTermine: ctx.recharger }) }, 'Encaisser') : null) },
          ],
          lignes: p.fiscal,
        }))),

    h('section', { class: 'carte' },
      h('div', { class: 'carte-tete' }, h('h2', 'Paiements'), h('span', { class: 'doux petit' }, `${nombre(p.paiements.length)} enregistré(s)`)),
      tableau({
        legende: 'Paiements de la parcelle', vide: 'Aucun paiement enregistré.',
        colonnes: [
          { titre: 'Date', rendu: x => dateFr(x.date) },
          { titre: 'N° de reçu', rendu: x => (x.numeroRecu ? h('span', { class: 'mono' }, x.numeroRecu) : h('span', { class: 'doux' }, '—')) },
          { titre: 'Exercice', rendu: x => String(x.annee) },
          { titre: 'Mode', rendu: x => LIBELLE_MODE[x.mode] || x.mode },
          { titre: 'Montant', classe: 'num', rendu: x => usd(x.montantCents) },
          { titre: 'Statut', rendu: x => [pastille(x.statut), x.motifAnnulation ? h('div', { class: 'petit doux' }, 'Motif : ' + x.motifAnnulation) : null] },
          { titre: 'Agent', rendu: x => x.agent },
          { titre: '', classe: 'actions-cellule', rendu: x => actionsPaiement(x, ctx.recharger) },
        ],
        lignes: p.paiements,
      })));
}

/* ------------------------------------------------------------------ Création / modification ------------------------------------------------------------------ */
export async function vueFormParcelle(ctx) {
  if (!peutEcrire()) return alerte('erreur', 'Vous n\'avez pas les droits pour modifier le registre.');
  const id = ctx.params[0];
  const p = id ? await api('GET', `/api/parcelles/${encodeURIComponent(id)}`) : null;
  const zone = h('div');
  const bouton = h('button', { type: 'submit', class: 'btn primaire' }, p ? 'Enregistrer les modifications' : 'Créer la parcelle');

  const form = h('form', { class: 'formulaire', novalidate: true, onsubmit: e => {
    e.preventDefault();
    occupe(bouton, async () => {
      effacerErreurs(form);
      const v = Object.fromEntries(new FormData(form));
      const corps = { adresse: v.adresse, quartier: v.quartier, commune: v.commune, responsable: { nom: v['responsable.nom'], telephone: v['responsable.telephone'] }, latitude: v.latitude, longitude: v.longitude };
      if (!p) {
        const cents = parseUsd(v['taxation.montantCents']);
        if (cents === null) return montrerErreur(form, { details: { champ: 'taxation.montantCents' }, message: 'Montant invalide (exemple : 120 ou 120,50).' });
        corps.taxation = { annee: Number(v['taxation.annee']), montantCents: cents };
      }
      try {
        const r = await api(p ? 'PUT' : 'POST', p ? `/api/parcelles/${encodeURIComponent(p.id)}` : '/api/parcelles', { corps });
        notifier(p ? 'Parcelle modifiée.' : `Parcelle ${r.id} créée.`);
        location.hash = '#/parcelles/' + encodeURIComponent(r.id);
      } catch (err) { montrerErreur(form, err, zone); }
    });
  } },
    champ({ label: 'Adresse', nom: 'adresse', valeur: p ? p.adresse : '', requis: true, maxlength: 200, classe: 'plein', autocomplete: 'off' }),
    champ({ label: 'Commune', nom: 'commune', options: etat.ref.communes, valeur: p ? p.commune : 'Gombe', requis: true }),
    champ({ label: 'Quartier', nom: 'quartier', valeur: p ? p.quartier : '', requis: true, maxlength: 100, autocomplete: 'off' }),
    champ({ label: 'Responsable fiscal (nom)', nom: 'responsable.nom', valeur: p ? p.responsable.nom : '', requis: true, maxlength: 120, autocomplete: 'off' }),
    champ({ label: 'Téléphone du responsable', nom: 'responsable.telephone', type: 'tel', valeur: p ? p.responsable.telephone : '', autocomplete: 'off', aide: 'Facultatif. Ex. 0840000011' }),
    champ({ label: 'Latitude', nom: 'latitude', valeur: p && p.latitude !== null ? String(p.latitude) : '', inputmode: 'decimal', autocomplete: 'off', aide: 'Facultatif. Ex. -4.3250' }),
    champ({ label: 'Longitude', nom: 'longitude', valeur: p && p.longitude !== null ? String(p.longitude) : '', inputmode: 'decimal', autocomplete: 'off', aide: 'Facultatif. Ex. 15.3220' }),
    p ? null : h('fieldset', { class: 'plein' }, h('legend', 'Taxe initiale'), h('div', { class: 'formulaire' },
      champ({ label: 'Exercice', nom: 'taxation.annee', type: 'number', valeur: String(etat.anneeCourante), requis: true, min: 2000, max: 2100 }),
      champ({ label: 'Montant (USD)', nom: 'taxation.montantCents', requis: true, inputmode: 'decimal', autocomplete: 'off' }))),
    h('div', { class: 'plein' }, zone),
    h('div', { class: 'actions fin plein' }, h('a', { class: 'btn', href: p ? '#/parcelles/' + encodeURIComponent(p.id) : '#/parcelles' }, 'Annuler'), bouton));

  return h('div',
    h('div', { class: 'page-tete' }, h('div', h('div', { class: 'fil' }, lien('#/parcelles', '← Parcelles')), h('h1', p ? `Modifier ${p.id}` : 'Nouvelle parcelle'))),
    h('section', { class: 'carte' }, h('div', { class: 'carte-corps' }, form)));
}
