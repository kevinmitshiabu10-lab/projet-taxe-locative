'use strict';
/* Paiement mobile de bout en bout avec le simulateur : demande, confirmation asynchrone par webhook signé, échecs, doublons, vérification manuelle.
   Numéros de test : les deux derniers chiffres décident du résultat (voir server/paiement/simulateur.js). */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { demarrerApp, attendre, ANNEE } = require('./_aide');

describe('Paiement mobile (Orange Money, M-Pesa, Airtel Money) avec simulateur', () => {
  let t, agent, admin;
  before(async () => { t = await demarrerApp({ delaiSimMs: 40 }); agent = await t.utilisateur('agent'); admin = await t.utilisateur('admin'); });
  after(() => t.arreter());

  const situation = async id => (await t.appel('GET', `/api/parcelles/${id}`, { token: agent.token })).json.situation;
  const payerMobile = async (parcelle, telephone, o = {}) =>
    t.appel('POST', '/api/paiements', { token: agent.token, corps: { parcelleId: parcelle.id, annee: ANNEE, montantCents: 4000, mode: 'orange', telephone, ...o } });
  const lire = async id => (await t.appel('GET', `/api/paiements/${id}`, { token: agent.token })).json;

  it('succès : « En attente » d\'abord, puis « Confirmé » par webhook ; reçu et situation mis à jour', async () => {
    const p = await t.creerParcelle(agent.token);
    const r = await payerMobile(p, '0840000012');
    assert.equal(r.status, 201);
    assert.equal(r.json.paiement.statut, 'En attente');
    assert.equal(r.json.paiement.numeroRecu, null);                       // pas de reçu avant confirmation
    assert.equal(r.json.paiement.telephone, '+243840000012');
    assert.equal((await situation(p.id)).payeCents, 0);                   // en attente : ne compte pas
    const final = await attendre(async () => { const x = await lire(r.json.paiement.id); return x.statut === 'Confirmé' && x; });
    assert.match(final.numeroRecu, /^R\d{4}-\d{5}$/);
    assert.match(final.transactionId, /^SIM-/);
    assert.deepEqual([(await situation(p.id)).payeCents, (await situation(p.id)).statut], [4000, 'Partiel']);
  });

  it('refus immédiat (…00) : échec tout de suite, message clair, rien n\'est compté, pas de numéro de reçu consommé', async () => {
    const p = await t.creerParcelle(agent.token);
    const r = await payerMobile(p, '0840000000');
    assert.equal(r.json.paiement.statut, 'Échoué');
    assert.match(r.json.message, /Solde insuffisant/);
    assert.equal(r.json.paiement.numeroRecu, null);
    assert.equal((await situation(p.id)).payeCents, 0);
  });

  it('client qui ne répond pas (…01) : reste en attente ; « Vérifier » ne change rien, puis confirme quand l\'opérateur confirme', async () => {
    const p = await t.creerParcelle(agent.token);
    const r = await payerMobile(p, '0840000001');
    const id = r.json.paiement.id;
    await new Promise(ok => setTimeout(ok, 120));
    assert.equal((await lire(id)).statut, 'En attente');
    assert.equal((await t.appel('POST', `/api/paiements/${id}/verifier`, { token: agent.token })).json.statut, 'En attente');
    t.paiement.etats.set(id, { statut: 'Confirmé', transactionId: 'SIM-TARDIF' });                  // l'opérateur finit par confirmer
    const v = await t.appel('POST', `/api/paiements/${id}/verifier`, { token: agent.token });
    assert.equal(v.json.statut, 'Confirmé');
    assert.equal((await situation(p.id)).payeCents, 4000);
    assert.equal((await t.appel('POST', `/api/paiements/${id}/verifier`, { token: agent.token })).json.statut, 'Confirmé');   // rejouable
  });

  it('refus par le client (…02) : devient « Échoué » après le délai', async () => {
    const p = await t.creerParcelle(agent.token);
    const r = await payerMobile(p, '0840000002');
    assert.equal(r.json.paiement.statut, 'En attente');
    await attendre(async () => (await lire(r.json.paiement.id)).statut === 'Échoué');
    assert.equal((await situation(p.id)).payeCents, 0);
  });

  it('confirmation reçue deux fois (…03) : comptée une seule fois', async () => {
    const p = await t.creerParcelle(agent.token);
    const r = await payerMobile(p, '0840000003');
    await attendre(async () => (await lire(r.json.paiement.id)).statut === 'Confirmé');
    await new Promise(ok => setTimeout(ok, 120));                                                    // laisse arriver la seconde notification
    assert.equal((await situation(p.id)).payeCents, 4000);
    const nb = (await t.appel('GET', `/api/parcelles/${p.id}`, { token: agent.token })).json.paiements.length;
    assert.equal(nb, 1);
  });

  it('panne de l\'opérateur (…04) : paiement échoué avec une trace, réponse exploitable', async () => {
    const p = await t.creerParcelle(agent.token);
    const r = await payerMobile(p, '0840000004');
    assert.equal(r.status, 201);
    assert.equal(r.json.paiement.statut, 'Échoué');
    assert.match(r.json.message, /indisponible/);
    assert.match(r.json.paiement.note, /indisponible/);
  });

  it('webhook : signature obligatoire, référence connue, rejouable, contradictoire ignoré, montant vérifié', async () => {
    const p = await t.creerParcelle(agent.token);
    const r = await payerMobile(p, '0840000001');                                                    // reste en attente
    const id = r.json.paiement.id;
    const bon = { reference: id, statut: 'Confirmé', transactionId: 'OP-1', montantCents: 4000 };

    assert.equal((await t.webhook(bon, { secret: 'mauvais-secret-0000000' })).json.erreur.code, 'SIGNATURE_INVALIDE');
    assert.equal((await t.appel('POST', '/api/webhooks/orange', { brut: JSON.stringify(bon) })).status, 401);          // sans signature
    assert.equal((await t.webhook({ reference: 'PAY-INCONNU', statut: 'Confirmé' })).status, 404);
    assert.equal((await t.webhook({ reference: id, statut: 'Remboursé' })).status, 400);

    const faux = await t.webhook({ ...bon, montantCents: 1 });                                       // montant différent : ignoré et tracé
    assert.equal(faux.json.ignore, true);
    assert.equal((await lire(id)).statut, 'En attente');

    const a = await t.webhook(bon);
    assert.deepEqual([a.status, a.json.statut, a.json.deja], [200, 'Confirmé', false]);
    const b = await t.webhook(bon);
    assert.deepEqual([b.status, b.json.statut, b.json.deja], [200, 'Confirmé', true]);
    assert.equal((await situation(p.id)).payeCents, 4000);

    const contradictoire = await t.webhook({ reference: id, statut: 'Échoué' });                     // « Échoué » après « Confirmé » : refusé, tracé
    assert.equal(contradictoire.json.statut, 'Confirmé');
    assert.equal((await situation(p.id)).payeCents, 4000);
    const j = (await t.appel('GET', '/api/journal?limit=200', { token: admin.token })).json.items;
    assert.ok(j.some(e => e.a.includes('ANOMALIE') && e.a.includes(id)));
    assert.equal((await lire(id)).transactionId, 'OP-1');
  });

  it('annuler un paiement mobile confirmé restitue le montant', async () => {
    const p = await t.creerParcelle(agent.token);
    const r = await payerMobile(p, '0840000012');
    await attendre(async () => (await lire(r.json.paiement.id)).statut === 'Confirmé');
    const a = await t.appel('POST', `/api/paiements/${r.json.paiement.id}/annuler`, { token: admin.token, corps: { motif: 'client remboursé par l\'opérateur' } });
    assert.equal(a.json.statut, 'Annulé');
    assert.equal((await situation(p.id)).payeCents, 0);
  });

  it('refuse un numéro invalide, un montant au-dessus du reste, et accepte les trois opérateurs', async () => {
    const p = await t.creerParcelle(agent.token);
    assert.equal((await payerMobile(p, '123')).status, 400);
    assert.equal((await payerMobile(p, '')).status, 400);
    assert.equal((await payerMobile(p, '0840000012', { montantCents: 10001 })).json.erreur.code, 'MONTANT_SUPERIEUR_AU_RESTE');
    for (const mode of ['orange', 'mpesa', 'airtel']) {
      const q = await t.creerParcelle(agent.token);
      const r = await payerMobile(q, '0840000012', { mode, montantCents: 1000 });
      assert.equal(r.status, 201, mode);
      assert.equal(r.json.paiement.mode, mode);
    }
  });

  it('plusieurs paiements mobiles simultanés sur des parcelles différentes : tous confirmés, reçus distincts', async () => {
    const parcelles = await Promise.all(Array.from({ length: 12 }, () => t.creerParcelle(agent.token)));
    const reps = await Promise.all(parcelles.map(p => payerMobile(p, '0840000012')));
    const ids = reps.map(r => r.json.paiement.id);
    await attendre(async () => (await Promise.all(ids.map(lire))).every(x => x.statut === 'Confirmé'), { delai: 6000 });
    const recus = (await Promise.all(ids.map(lire))).map(x => x.numeroRecu);
    assert.equal(new Set(recus).size, 12);
  });
});
