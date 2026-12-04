import { api, qs } from '../api.js';
import { etat } from '../etat.js';
import { h, usd, pct, nombre, tableau, lien, champ, LIBELLE_MODE } from '../ui.js';

const indicateur = (etiquette, valeur, detail) =>
  h('div', { class: 'carte indicateur' }, h('div', { class: 'etiquette' }, etiquette), h('div', { class: 'valeur' }, valeur), detail ? h('div', { class: 'detail' }, detail) : null);

export async function vueTableau(ctx) {
  const annee = Number(ctx.query.get('annee')) || etat.anneeCourante;
  const s = await api('GET', '/api/stats' + qs({ annee }));

  const selection = champ({ label: 'Exercice', nom: 'annee', options: etat.annees.map(a => ({ valeur: String(a), libelle: String(a) })), valeur: String(annee) });
  selection.querySelector('select').addEventListener('change', e => { location.hash = '#/' + qs({ annee: e.target.value === String(etat.anneeCourante) ? '' : e.target.value }); });

  return h('div',
    h('div', { class: 'page-tete' },
      h('div', h('h1', 'Tableau de bord'), h('p', { class: 'sous-titre' }, `Exercice ${s.annee} — montants en dollars US`)),
      selection),

    s.paiementsEnAttente ? h('div', { class: 'alerte attention' }, `${nombre(s.paiementsEnAttente)} paiement(s) mobile en attente de confirmation. `, lien('#/paiements?statut=' + encodeURIComponent('En attente'), 'Voir')) : null,

    h('div', { class: 'grille g4' },
      indicateur('Parcelles enregistrées', nombre(s.parcellesTotal), `${nombre(s.taxees)} taxées en ${s.annee}`),
      indicateur('Taxe due', usd(s.dueCents)),
      indicateur('Encaissé', usd(s.encaisseCents), `Taux de recouvrement : ${pct(s.tauxRecouvrement)}`),
      indicateur('Reste à recouvrer', usd(s.resteCents))),

    h('div', { class: 'grille g2' },
      h('section', { class: 'carte' },
        h('div', { class: 'carte-tete' }, h('h2', 'Situation des parcelles taxées')),
        tableau({
          legende: 'Répartition des parcelles taxées par statut',
          colonnes: [{ titre: 'Statut', rendu: l => l.libelle }, { titre: 'Parcelles', classe: 'num', rendu: l => nombre(l.n) }, { titre: 'Part', classe: 'num', rendu: l => (s.taxees ? pct(l.n / s.taxees) : '—') }, { titre: '', rendu: l => lien('#/parcelles' + qs({ statut: l.filtre, annee: annee === etat.anneeCourante ? '' : annee }), 'Voir') }],
          lignes: [{ libelle: 'À jour', n: s.aJour, filtre: 'a_jour' }, { libelle: 'Paiement partiel', n: s.partiel, filtre: 'partiel' }, { libelle: 'Impayé', n: s.impaye, filtre: 'impaye' }],
        })),
      h('section', { class: 'carte' },
        h('div', { class: 'carte-tete' }, h('h2', 'Encaissements par mode de paiement')),
        tableau({
          legende: 'Encaissements confirmés par mode de paiement',
          vide: 'Aucun paiement confirmé pour cet exercice.',
          colonnes: [{ titre: 'Mode', rendu: l => LIBELLE_MODE[l.mode] || l.mode }, { titre: 'Paiements', classe: 'num', rendu: l => nombre(l.nombre) }, { titre: 'Montant', classe: 'num', rendu: l => usd(l.totalCents) }],
          lignes: s.parMode,
        }))),

    h('section', { class: 'carte' },
      h('div', { class: 'carte-tete' }, h('h2', 'Recouvrement par commune'), h('span', { class: 'doux petit' }, 'Classées par taxe due')),
      tableau({
        legende: 'Recouvrement par commune',
        vide: 'Aucune parcelle taxée pour cet exercice.',
        colonnes: [
          { titre: 'Commune', rendu: l => lien('#/parcelles' + qs({ commune: l.commune, annee: annee === etat.anneeCourante ? '' : annee }), l.commune) },
          { titre: 'Parcelles', classe: 'num', rendu: l => nombre(l.taxees) },
          { titre: 'Taxe due', classe: 'num', rendu: l => usd(l.dueCents) },
          { titre: 'Encaissé', classe: 'num', rendu: l => usd(l.encaisseCents) },
          { titre: 'Reste', classe: 'num', rendu: l => usd(l.resteCents) },
          { titre: 'Recouvrement', rendu: l => h('div', { class: 'etat-attente' }, h('progress', { max: 1, value: l.tauxRecouvrement, 'aria-label': `Recouvrement ${l.commune}` }), h('span', { class: 'num petit' }, pct(l.tauxRecouvrement))) },
        ],
        lignes: s.communes,
      })));
}
