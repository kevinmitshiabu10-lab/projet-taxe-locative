'use strict';
/* Tests de CONTRAT du moteur de données : les mêmes vérifications s'appliquent au moteur de simulation (toujours exécuté)
   et au moteur MongoDB (exécuté seulement si TEST_MONGODB_URI est défini, sur une base temporaire supprimée à la fin).
   C'est ce qui garantit que la simulation se comporte comme la vraie base.

   Pour lancer aussi sur MongoDB (jeu de réplicas recommandé, voir docker-compose.yml) :
     TEST_MONGODB_URI="mongodb://127.0.0.1:27017/?directConnection=true" npm test
   (directConnection : le nœud du compose s'annonce sous le nom « mongo », introuvable depuis votre poste.) */
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { cleRecherche } = require('../server/lib/domaine');
const { creerStoreMemoire } = require('../server/store/memory');

const ANNEE = 2026;
const iso = new Date().toISOString();
const parcelle = (id, o = {}) => {
  const d = { _id: id, adresse: '1 avenue de la Paix', commune: 'Gombe', quartier: 'Quartier 1', responsable: { nom: 'Jean Mbuyi', telephone: '+243840000001' },
    fiscal: [{ annee: ANNEE, du: 10000, paye: 0, reste: 10000 }], creeLe: iso, majLe: iso, ...o };
  d.recherche = cleRecherche(d);
  return d;
};
const paiement = (id, o = {}) => ({ _id: id, parcelleId: 'P1', annee: ANNEE, montantCents: 4000, date: '2026-03-01', mode: 'especes', telephone: '', agent: 'test', ...o });
const code = c => e => e.code === c;

function suite(nom, fabrique, { skip } = {}) {
  describe(`Contrat du moteur de données — ${nom}`, { skip }, () => {
    let store;
    beforeEach(async () => { store = await fabrique(); });
    afterEach(async () => { if (store.nettoyer) await store.nettoyer(); await store.fermer(); });

    it('parcelles : insertion, lecture, doublon refusé', async () => {
      await store.parcelles.insert(parcelle('P1'));
      const p = await store.parcelles.get('P1');
      assert.equal(p.adresse, '1 avenue de la Paix');
      assert.equal(await store.parcelles.get('INCONNUE'), null);
      await assert.rejects(() => store.parcelles.insert(parcelle('P1')), code('DOUBLON'));
    });

    it('parcelles : recherche sans accents, filtre commune, pagination et total', async () => {
      for (let i = 1; i <= 12; i++) await store.parcelles.insert(parcelle(`P${String(i).padStart(2, '0')}`, { commune: i <= 7 ? 'Gombe' : 'Limete', responsable: { nom: i === 3 ? 'Hélène Kabongo' : 'Jean Mbuyi', telephone: '' } }));
      const f = { annee: ANNEE, statut: 'tous', commune: '', q: '' };
      assert.equal((await store.parcelles.list(f, 1, 5)).total, 12);
      const p2 = await store.parcelles.list(f, 2, 5);
      assert.deepEqual(p2.items.map(x => x._id), ['P06', 'P07', 'P08', 'P09', 'P10']);
      assert.equal((await store.parcelles.list({ ...f, commune: 'Limete' }, 1, 50)).total, 5);
      assert.deepEqual((await store.parcelles.list({ ...f, q: 'helene' }, 1, 50)).items.map(x => x._id), ['P03']);
      assert.equal((await store.parcelles.list({ ...f, q: 'KABONGO limete' }, 1, 50)).total, 0);
    });

    it('parcelles : modification, champ retiré avec null', async () => {
      await store.parcelles.insert(parcelle('P1', { position: { type: 'Point', coordinates: [15.3, -4.3] } }));
      const m = await store.parcelles.updateInfo('P1', { adresse: 'Nouvelle', position: null });
      assert.equal(m.adresse, 'Nouvelle');
      assert.equal(m.position, undefined);
      assert.equal(await store.parcelles.updateInfo('INCONNUE', { adresse: 'x' }), null);
    });

    it('taxation : ajout d\'une année, mise à jour qui conserve le payé', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.paiements.insert(paiement('X1', { montantCents: 3000 }), { confirmer: true });
      let p = await store.parcelles.setTaxation('P1', ANNEE, 12000);
      assert.deepEqual(p.fiscal[0], { annee: ANNEE, du: 12000, paye: 3000, reste: 9000 });
      p = await store.parcelles.setTaxation('P1', ANNEE - 1, 8000);
      assert.deepEqual(p.fiscal.map(f => f.annee), [ANNEE - 1, ANNEE]);       // trié par année
      assert.equal(await store.parcelles.setTaxation('INCONNUE', ANNEE, 1), null);
    });

    it('paiement espèces confirmé à l\'insertion : situation mise à jour, reçu numéroté', async () => {
      await store.parcelles.insert(parcelle('P1'));
      const x = await store.paiements.insert(paiement('X1', { montantCents: 4000 }), { confirmer: true });
      assert.equal(x.statut, 'Confirmé');
      assert.match(x.numeroRecu, /^R\d{4}-\d{5}$/);
      assert.deepEqual((await store.parcelles.get('P1')).fiscal[0], { annee: ANNEE, du: 10000, paye: 4000, reste: 6000 });
    });

    it('verrou métier : un paiement supérieur au reste est refusé et ne laisse aucune trace', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.paiements.insert(paiement('X1', { montantCents: 6000 }), { confirmer: true });
      await assert.rejects(() => store.paiements.insert(paiement('X2', { montantCents: 5000 }), { confirmer: true }), code('MONTANT_SUPERIEUR_AU_RESTE'));
      assert.equal(await store.paiements.get('X2'), null);
      assert.equal((await store.parcelles.get('P1')).fiscal[0].paye, 6000);
      await assert.rejects(() => store.paiements.insert(paiement('X3', { annee: ANNEE + 1 }), { confirmer: true }), code('TAXATION_ABSENTE'));
    });

    it('concurrence : 20 encaissements simultanés du solde complet, un seul passe', async () => {
      await store.parcelles.insert(parcelle('P1'));
      const r = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => store.paiements.insert(paiement(`X${i}`, { montantCents: 10000 }), { confirmer: true })));
      assert.equal(r.filter(x => x.status === 'fulfilled').length, 1);
      assert.deepEqual((await store.parcelles.get('P1')).fiscal[0], { annee: ANNEE, du: 10000, paye: 10000, reste: 0 });
    });

    it('transition atomique : 20 confirmations simultanées du même paiement, effet unique', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.paiements.insert(paiement('X1', { montantCents: 4000, mode: 'orange' }));
      const r = await Promise.all(Array.from({ length: 20 }, () => store.paiements.transition('X1', { de: ['En attente'], vers: 'Confirmé', patch: { transactionId: 'T1' } })));
      assert.equal(r.filter(x => x.change).length, 1);
      assert.equal((await store.parcelles.get('P1')).fiscal[0].paye, 4000);
      const x = await store.paiements.get('X1');
      assert.equal(x.statut, 'Confirmé');
      assert.equal(x.transactionId, 'T1');
      assert.match(x.numeroRecu, /^R\d{4}-\d{5}$/);
    });

    it('transition : un paiement échoué ne touche ni la situation ni la série de reçus', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.paiements.insert(paiement('X1', { mode: 'mpesa' }));
      await store.paiements.insert(paiement('X2', { mode: 'mpesa' }));
      await store.paiements.insert(paiement('X3', { mode: 'mpesa' }));
      await store.paiements.transition('X1', { de: ['En attente'], vers: 'Confirmé' });
      await store.paiements.transition('X2', { de: ['En attente'], vers: 'Échoué', patch: { note: 'refusé' } });
      await store.paiements.transition('X3', { de: ['En attente'], vers: 'Confirmé' });
      const n = async id => Number((await store.paiements.get(id)).numeroRecu.slice(-5));
      assert.equal((await n('X3')) - (await n('X1')), 1);                       // pas de trou dans la série
      assert.equal((await store.paiements.get('X2')).numeroRecu, undefined);
      assert.equal((await store.parcelles.get('P1')).fiscal[0].paye, 8000);
      const r = await store.paiements.transition('X2', { de: ['En attente'], vers: 'Confirmé' });   // « Échoué » est définitif
      assert.equal(r.change, false);
    });

    it('annulation : le montant est restitué une seule fois', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.paiements.insert(paiement('X1', { montantCents: 4000 }), { confirmer: true });
      const a = await store.paiements.transition('X1', { de: ['En attente', 'Confirmé'], vers: 'Annulé', patch: { motifAnnulation: 'erreur de saisie' } });
      assert.equal(a.change, true);
      assert.deepEqual((await store.parcelles.get('P1')).fiscal[0], { annee: ANNEE, du: 10000, paye: 0, reste: 10000 });
      const b = await store.paiements.transition('X1', { de: ['En attente', 'Confirmé'], vers: 'Annulé' });
      assert.equal(b.change, false);
      assert.equal((await store.parcelles.get('P1')).fiscal[0].paye, 0);
    });

    it('trop-perçu par confirmation d\'opérateur : accepté, plafonné dans les statistiques', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.paiements.insert(paiement('X1', { montantCents: 8000, mode: 'orange' }));
      await store.paiements.insert(paiement('X2', { montantCents: 8000, mode: 'orange' }));
      await store.paiements.transition('X1', { de: ['En attente'], vers: 'Confirmé' });
      await store.paiements.transition('X2', { de: ['En attente'], vers: 'Confirmé' });
      assert.deepEqual((await store.parcelles.get('P1')).fiscal[0], { annee: ANNEE, du: 10000, paye: 16000, reste: -6000 });
      const s = await store.parcelles.stats(ANNEE);
      assert.equal(s.totaux.encaisseCents, 10000);
      assert.equal(s.totaux.resteCents, 0);
      assert.equal(s.totaux.aJour, 1);
    });

    it('clé d\'idempotence unique', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.paiements.insert(paiement('X1', { cleIdempotence: 'cle-0001-abc' }));
      await assert.rejects(() => store.paiements.insert(paiement('X2', { cleIdempotence: 'cle-0001-abc' })), code('DOUBLON'));
      assert.equal((await store.paiements.getByCle('cle-0001-abc'))._id, 'X1');
      assert.equal(await store.paiements.getByCle('autre-cle'), null);
    });

    it('liste des paiements : filtres et pagination', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.paiements.insert(paiement('X1', { montantCents: 1000 }), { confirmer: true });
      await store.paiements.insert(paiement('X2', { montantCents: 1000, mode: 'orange' }));
      await store.paiements.insert(paiement('X3', { montantCents: 1000, mode: 'orange' }));
      assert.equal((await store.paiements.list({ statut: 'En attente' }, 1, 10)).total, 2);
      assert.equal((await store.paiements.list({ mode: 'especes' }, 1, 10)).total, 1);
      assert.equal((await store.paiements.list({ parcelleId: 'P1' }, 1, 2)).items.length, 2);
      assert.equal((await store.paiements.list({ parcelleId: 'AUTRE' }, 1, 10)).total, 0);
    });

    it('statistiques par commune et par statut', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.parcelles.insert(parcelle('P2'));
      await store.parcelles.insert(parcelle('P3'));
      await store.parcelles.insert(parcelle('P4', { commune: 'Limete', fiscal: [{ annee: ANNEE, du: 20000, paye: 0, reste: 20000 }] }));
      await store.paiements.insert(paiement('X1', { parcelleId: 'P1', montantCents: 10000 }), { confirmer: true });
      await store.paiements.insert(paiement('X2', { parcelleId: 'P2', montantCents: 5000, mode: 'orange' }), { confirmer: true });
      const s = await store.parcelles.stats(ANNEE);
      assert.deepEqual(s.totaux, { taxees: 4, aJour: 1, partiel: 1, impaye: 2, dueCents: 50000, encaisseCents: 15000, resteCents: 35000 });
      assert.equal(s.communes[0].commune, 'Gombe');
      assert.deepEqual(s.communes.map(c => c.taxees), [3, 1]);
      assert.deepEqual((await store.paiements.parMode(ANNEE)).map(m => [m.mode, m.totalCents]), [['especes', 10000], ['orange', 5000]]);
      assert.deepEqual((await store.parcelles.stats(ANNEE + 1)).totaux.taxees, 0);
    });

    it('filtre par statut fiscal', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.parcelles.insert(parcelle('P2'));
      await store.parcelles.insert(parcelle('P3'));
      await store.parcelles.insert(parcelle('P4', { fiscal: [{ annee: ANNEE - 1, du: 100, paye: 0, reste: 100 }] }));
      await store.paiements.insert(paiement('X1', { parcelleId: 'P1', montantCents: 10000 }), { confirmer: true });
      await store.paiements.insert(paiement('X2', { parcelleId: 'P2', montantCents: 2000 }), { confirmer: true });
      const ids = async statut => (await store.parcelles.list({ annee: ANNEE, statut, commune: '', q: '' }, 1, 50)).items.map(x => x._id);
      assert.deepEqual(await ids('a_jour'), ['P1']);
      assert.deepEqual(await ids('partiel'), ['P2']);
      assert.deepEqual(await ids('impaye'), ['P3']);
      assert.deepEqual(await ids('en_retard'), ['P2', 'P3']);
      assert.deepEqual(await ids('non_taxee'), ['P4']);
      assert.equal((await store.parcelles.listerTout({ annee: ANNEE, statut: 'en_retard', commune: '', q: '' })).length, 2);
    });

    it('ouverture d\'un exercice : reprend la dernière taxe, sans toucher aux parcelles déjà taxées', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.parcelles.insert(parcelle('P2', { fiscal: [{ annee: ANNEE, du: 5000, paye: 0, reste: 5000 }, { annee: ANNEE + 1, du: 7000, paye: 0, reste: 7000 }] }));
      assert.equal(await store.parcelles.ouvrirExercice(ANNEE + 1), 1);
      assert.deepEqual((await store.parcelles.get('P1')).fiscal[1], { annee: ANNEE + 1, du: 10000, paye: 0, reste: 10000 });
      assert.equal((await store.parcelles.get('P2')).fiscal[1].du, 7000);
      assert.equal(await store.parcelles.ouvrirExercice(ANNEE + 1), 0);          // rejouable sans effet
      assert.deepEqual(await store.parcelles.annees(), [ANNEE, ANNEE + 1]);
    });

    it('suppression : refusée s\'il existe des paiements', async () => {
      await store.parcelles.insert(parcelle('P1'));
      await store.parcelles.insert(parcelle('P2'));
      await store.paiements.insert(paiement('X1', { montantCents: 1000 }), { confirmer: true });
      await assert.rejects(() => store.parcelles.remove('P1'), code('PARCELLE_AVEC_PAIEMENTS'));
      assert.equal(await store.parcelles.remove('P2'), true);
      assert.equal(await store.parcelles.remove('P2'), false);
    });

    it('parcelles proches (géolocalisation)', async () => {
      const pt = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });
      await store.parcelles.insert(parcelle('P1', { position: pt(15.3220, -4.3250) }));
      await store.parcelles.insert(parcelle('P2', { position: pt(15.3225, -4.3250) }));      // ≈ 55 m
      await store.parcelles.insert(parcelle('P3', { position: pt(15.5, -4.3) }));            // très loin
      await store.parcelles.insert(parcelle('P4'));                                           // sans position
      const r = await store.parcelles.near({ lng: 15.322, lat: -4.325, rayonM: 200, limit: 10 });
      assert.deepEqual(r.map(x => x._id), ['P1', 'P2']);
      assert.ok(Number.isInteger(r[0].distanceM) && r[0].distanceM < 5, 'distance en mètres, arrondie');
      assert.ok(r[1].distanceM > 45 && r[1].distanceM < 65);
    });

    it('utilisateurs : identifiant unique, mise à jour, comptage', async () => {
      await store.users.insert({ _id: 'u1', nom: 'A', login: 'a', hash: 'h', role: 'admin' });
      await assert.rejects(() => store.users.insert({ _id: 'u2', nom: 'B', login: 'a', hash: 'h', role: 'agent' }), code('DOUBLON'));
      assert.equal((await store.users.getByLogin('a'))._id, 'u1');
      assert.equal((await store.users.update('u1', { role: 'agent' })).role, 'agent');
      assert.equal(await store.users.compter('agent'), 1);
      assert.equal(await store.users.remove('u1'), true);
    });

    it('journal : ordre antichronologique et pagination', async () => {
      for (let i = 1; i <= 7; i++) await store.journal.add({ t: `2026-01-0${i}T00:00:00.000Z`, u: 'x', a: `action ${i}` });
      const p = await store.journal.list(1, 3);
      assert.deepEqual(p.items.map(e => e.a), ['action 7', 'action 6', 'action 5']);
      assert.equal(p.total, 7);
    });

    it('compteurs : strictement croissants, même en parallèle', async () => {
      const n = await Promise.all(Array.from({ length: 30 }, () => store.suivant('test')));
      assert.deepEqual([...n].sort((a, b) => a - b), Array.from({ length: 30 }, (_, i) => i + 1));
    });
  });
}

/* --- Moteur de simulation : toujours --- */
suite('simulation (mémoire)', async () => { const s = creerStoreMemoire(); await s.init(); return s; });

describe('Moteur de simulation : réconciliation', () => {
  it('détecte et corrige une situation fiscale qui ne correspond plus aux paiements', async () => {
    const store = creerStoreMemoire(); await store.init();
    await store.parcelles.insert(parcelle('P1'));
    await store.paiements.insert(paiement('X1', { montantCents: 4000 }), { confirmer: true });
    store._donnees.parcelles.get('P1').fiscal[0].paye = 9999;            // corruption volontaire
    store._donnees.parcelles.get('P1').fiscal[0].reste = 1;
    assert.deepEqual(await store.reconcilier(), { parcellesCorrigees: 1 });
    assert.deepEqual((await store.parcelles.get('P1')).fiscal[0], { annee: ANNEE, du: 10000, paye: 4000, reste: 6000 });
    assert.deepEqual(await store.reconcilier(), { parcellesCorrigees: 0 });
  });

  it('instantané JSON : les données survivent à un redémarrage', async () => {
    const fichier = require('node:path').join(require('node:os').tmpdir(), `kin-test-${Date.now()}.json`);
    const a = creerStoreMemoire({ memoireFichier: fichier }); await a.init();
    await a.parcelles.insert(parcelle('P1'));
    await a.paiements.insert(paiement('X1', { montantCents: 4000 }), { confirmer: true });
    await a.fermer();
    const b = creerStoreMemoire({ memoireFichier: fichier }); await b.init();
    assert.equal((await b.parcelles.get('P1')).fiscal[0].paye, 4000);
    assert.match((await b.paiements.get('X1')).numeroRecu, /^R\d{4}-00001$/);
    assert.equal(await b.suivant('recu' + new Date().getFullYear()), 2);   // le compteur continue, sans réutiliser un numéro
    require('node:fs').rmSync(fichier, { force: true });
  });
});

/* --- Moteur MongoDB : seulement si une base de test est fournie --- */
const URI = process.env.TEST_MONGODB_URI;
suite('MongoDB', async () => {
  const { creerStoreMongo } = require('../server/store/mongo');
  const s = creerStoreMongo({ uri: URI, nom: 'kin_test_' + Math.random().toString(36).slice(2, 10) });
  await s.init();
  s.nettoyer = () => s.db.dropDatabase();
  return s;
}, { skip: URI ? false : 'TEST_MONGODB_URI non défini : moteur MongoDB non testé' });
