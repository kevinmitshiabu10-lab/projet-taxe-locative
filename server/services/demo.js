'use strict';
/* Données de DÉMONSTRATION fictives : parcelles dans les 24 communes, taxes, paiements espèces et mobiles.
   Générées avec un générateur pseudo-aléatoire à graine : mêmes données à chaque exécution, utile pour comparer et déboguer.
   Les noms et adresses sont inventés. Les coordonnées sont tirées autour du centre de Kinshasa, sans valeur cartographique. */
const { COMMUNES, MODES, anneeCourante, aujourdhui } = require('../lib/domaine');
const { cleRecherche, normaliser } = require('../lib/domaine');

function prng(graine) {
  let a = graine >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const PRENOMS = ['Jean', 'Marie', 'Patrick', 'Béatrice', 'Joseph', 'Chantal', 'Daniel', 'Hélène', 'Pascal', 'Nadine', 'Gabriel', 'Solange', 'Émile', 'Prisca', 'Christian', 'Rachel'];
const NOMS = ['Mbuyi', 'Kabongo', 'Tshala', 'Mwamba', 'Nzuzi', 'Lukusa', 'Kasongo', 'Ilunga', 'Bolingo', 'Mputu', 'Makiese', 'Nsimba', 'Kitenge', 'Mukendi', 'Banza', 'Kalala'];
const VOIES = ['avenue du Commerce', 'avenue de la Paix', 'rue des Écoles', 'avenue Libération', 'avenue du Marché', 'rue de l\'Église'];
const TAXES = [6000, 12000, 18000, 24000];     // centimes (60, 120, 180, 240 USD)

/* Crée `nb` parcelles. Renvoie { parcelles, paiements } créés. */
async function genererDemo(store, { nb = 300, annee = anneeCourante(), graine = 2026, agent = 'demo' } = {}) {
  const r = prng(graine);
  const choisir = l => l[Math.floor(r() * l.length)];
  let parcelles = 0, paiements = 0;
  /* Les paiements fictifs sont répartis entre le 1er janvier de l'exercice et aujourd'hui (ou le 31 décembre si l'exercice est passé). */
  const debut = Date.UTC(annee, 0, 1);
  const fin = Math.min(Date.parse(aujourdhui() + 'T00:00:00Z'), Date.UTC(annee, 11, 31));
  const jours = Math.max(0, Math.round((fin - debut) / 86400000));

  for (let i = 0; i < nb; i++) {
    const commune = COMMUNES[i % COMMUNES.length];
    const id = `KIN-${normaliser(commune).replace(/[^a-z]/g, '').slice(0, 3).toUpperCase()}-${String(await store.suivant('parcelle')).padStart(7, '0')}`;
    const du = choisir(TAXES);
    const doc = {
      _id: id, adresse: `${1 + Math.floor(r() * 120)} ${choisir(VOIES)}`, commune, quartier: `Quartier ${1 + Math.floor(r() * 6)}`,
      responsable: { nom: `${choisir(PRENOMS)} ${choisir(NOMS)}`, telephone: `+2438${[1, 2, 4, 5, 9][Math.floor(r() * 5)]}${String(Math.floor(r() * 1e7)).padStart(7, '0')}` },
      position: { type: 'Point', coordinates: [15.322 + (r() - 0.5) * 0.18, -4.325 + (r() - 0.5) * 0.14] },
      fiscal: [{ annee, du, paye: 0, reste: du }], creeLe: new Date().toISOString(), majLe: new Date().toISOString(),
    };
    doc.recherche = cleRecherche(doc);
    await store.parcelles.insert(doc); parcelles++;

    const tirage = r();                                // 55 % soldé, 20 % partiel, 25 % rien payé
    if (tirage < 0.75) {
      const montant = tirage < 0.55 ? du : du / 2;
      const mode = MODES[Math.floor(r() * MODES.length)];
      const date = new Date(debut + Math.floor(r() * (jours + 1)) * 86400000).toISOString().slice(0, 10);   // jamais après aujourd'hui
      await store.paiements.insert({
        _id: `PAY-DEMO-${String(await store.suivant('paiement-demo')).padStart(7, '0')}`, parcelleId: id, annee, montantCents: montant, date,
        mode, telephone: mode === 'especes' ? '' : doc.responsable.telephone, agent,
        creeLe: `${date}T09:00:00.000Z`,
      }, { confirmer: true });
      paiements++;
    }
  }
  return { parcelles, paiements };
}

module.exports = { genererDemo };
