'use strict';
/* Tests de bout en bout : vrai serveur HTTP, vraie validation, vraies règles de rôles, base de simulation. */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { demarrerApp, MDP, ANNEE } = require('./_aide');

describe('API : socle et sécurité', () => {
  let t, admin, agent, lecteur;
  before(async () => { t = await demarrerApp(); admin = await t.utilisateur('admin'); agent = await t.utilisateur('agent'); lecteur = await t.utilisateur('lecteur'); });
  after(() => t.arreter());

  it('santé publique, sans information sensible', async () => {
    const r = await t.appel('GET', '/api/sante');
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json).sort(), ['devise', 'ok', 'simulateurPaiement', 'simulation', 'version']);
  });

  it('refuse sans jeton, avec un jeton falsifié et avec un jeton d\'un autre secret', async () => {
    assert.equal((await t.appel('GET', '/api/parcelles')).status, 401);
    assert.equal((await t.appel('GET', '/api/parcelles', { token: admin.token + 'x' })).status, 401);
    assert.equal((await t.appel('GET', '/api/parcelles', { token: 'abc.def' })).json.erreur.code, 'SESSION_INVALIDE');
  });

  it('en-têtes de sécurité sur l\'API et sur les pages', async () => {
    for (const chemin of ['/api/sante', '/']) {
      const r = await t.appel('GET', chemin);
      assert.equal(r.h.get('x-content-type-options'), 'nosniff');
      assert.equal(r.h.get('x-frame-options'), 'DENY');
      assert.match(r.h.get('content-security-policy'), /default-src 'self'/);
      assert.ok(!/unsafe-inline/.test(r.h.get('content-security-policy')));
      assert.ok(r.h.get('x-request-id'));
    }
  });

  it('erreurs : route inconnue, méthode interdite, JSON invalide, corps trop gros', async () => {
    assert.equal((await t.appel('GET', '/api/inconnue', { token: admin.token })).status, 404);
    assert.equal((await t.appel('PATCH', '/api/parcelles', { token: admin.token })).status, 405);
    assert.equal((await t.appel('POST', '/api/parcelles', { token: admin.token, brut: '{pas du json' })).json.erreur.code, 'REQUETE_INVALIDE');
    const gros = await t.appel('POST', '/api/parcelles', { token: admin.token, brut: JSON.stringify({ x: 'a'.repeat(1_100_000) }) });
    assert.equal(gros.status, 413);
  });

  it('les erreurs internes ne révèlent aucun détail', async () => {
    const r = await t.appel('GET', '/api/parcelles/%E0%A4%A', { token: admin.token });
    assert.ok([400, 404].includes(r.status));
    assert.ok(!/at |node_modules|\/mnt\//.test(r.texte));
  });

  it('fichiers statiques : pas de sortie du dossier public', async () => {
    for (const c of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/package.json', '/..%5cpackage.json', '/js/../../package.json'])
      assert.equal((await t.appel('GET', c)).status, 404, c);
  });

  it('référentiel : listes de référence servies par le serveur (source unique pour le front)', async () => {
    assert.equal((await t.appel('GET', '/api/referentiel')).status, 401);
    const r = (await t.appel('GET', '/api/referentiel', { token: lecteur.token })).json;
    assert.equal(r.communes.length, 24);
    assert.deepEqual(r.modes, ['especes', 'orange', 'mpesa', 'airtel']);
    assert.ok(r.filtresStatut.includes('en_retard') && r.statutsPaiement.includes('En attente'));
  });

  it('matrice des rôles', async () => {
    const corps = t.corpsParcelle();
    assert.equal((await t.appel('GET', '/api/parcelles', { token: lecteur.token })).status, 200);
    assert.equal((await t.appel('POST', '/api/parcelles', { token: lecteur.token, corps })).status, 403);
    const p = await t.creerParcelle(agent.token);
    assert.equal((await t.appel('PUT', `/api/parcelles/${p.id}`, { token: lecteur.token, corps })).status, 403);
    assert.equal((await t.appel('PUT', `/api/parcelles/${p.id}`, { token: agent.token, corps })).status, 200);
    assert.equal((await t.appel('DELETE', `/api/parcelles/${p.id}`, { token: agent.token })).status, 403);
    assert.equal((await t.appel('PUT', `/api/parcelles/${p.id}/taxations/${ANNEE}`, { token: agent.token, corps: { montantCents: 1 } })).status, 403);
    assert.equal((await t.appel('POST', '/api/paiements', { token: lecteur.token, corps: {} })).status, 403);
    for (const c of ['/api/journal', '/api/utilisateurs']) {
      assert.equal((await t.appel('GET', c, { token: agent.token })).status, 403, c);
      assert.equal((await t.appel('GET', c, { token: admin.token })).status, 200, c);
    }
    assert.equal((await t.appel('POST', '/api/maintenance/reconcilier', { token: agent.token })).status, 403);
  });
});

describe('API : connexion', () => {
  let t;
  before(async () => { t = await demarrerApp(); await t.utilisateur('agent'); });
  after(() => t.arreter());

  it('même réponse pour un mauvais mot de passe et un identifiant inconnu', async () => {
    const a = await t.appel('POST', '/api/auth/connexion', { corps: { login: 'agent1', mdp: 'faux-mot-de-passe' } });
    const b = await t.appel('POST', '/api/auth/connexion', { corps: { login: 'personne', mdp: 'faux-mot-de-passe' } });
    assert.equal(a.status, 401); assert.equal(b.status, 401);
    assert.equal(a.json.erreur.message, b.json.erreur.message);
    assert.ok(!('hash' in (await t.appel('POST', '/api/auth/connexion', { corps: { login: 'agent1', mdp: MDP } })).json.utilisateur));
  });

  it('bloque après 8 échecs, puis refuse même le bon mot de passe pendant le blocage', async () => {
    for (let i = 0; i < 8; i++) assert.equal((await t.appel('POST', '/api/auth/connexion', { corps: { login: 'cible', mdp: 'x' + i } })).status, 401);
    assert.equal((await t.appel('POST', '/api/auth/connexion', { corps: { login: 'cible', mdp: 'x' } })).status, 429);
    assert.equal((await t.appel('POST', '/api/auth/connexion', { corps: { login: 'agent1', mdp: MDP } })).status, 200);   // un autre compte n'est pas touché
  });

  it('changement de mot de passe obligatoire pour un compte créé par l\'administrateur', async () => {
    const admin = await t.utilisateur('admin');
    const cr = await t.appel('POST', '/api/utilisateurs', { token: admin.token, corps: { nom: 'Nouvel Agent', login: 'nouveau.agent', mdp: 'Provisoire-98765', role: 'agent' } });
    assert.equal(cr.status, 201);
    const c = await t.appel('POST', '/api/auth/connexion', { corps: { login: 'nouveau.agent', mdp: 'Provisoire-98765' } });
    assert.equal(c.json.utilisateur.doitChanger, true);
    const vieux = c.json.token;
    assert.equal((await t.appel('GET', '/api/parcelles', { token: vieux })).json.erreur.code, 'MDP_A_CHANGER');
    assert.equal((await t.appel('GET', '/api/auth/moi', { token: vieux })).status, 200);
    assert.equal((await t.appel('POST', '/api/auth/mot-de-passe', { token: vieux, corps: { actuel: 'mauvais', nouveau: 'Definitif-12345' } })).status, 400);
    assert.equal((await t.appel('POST', '/api/auth/mot-de-passe', { token: vieux, corps: { actuel: 'Provisoire-98765', nouveau: 'court' } })).status, 400);
    const ch = await t.appel('POST', '/api/auth/mot-de-passe', { token: vieux, corps: { actuel: 'Provisoire-98765', nouveau: 'Definitif-12345' } });
    assert.equal(ch.status, 200);
    assert.equal((await t.appel('GET', '/api/parcelles', { token: ch.json.token })).status, 200);
    assert.equal((await t.appel('GET', '/api/parcelles', { token: vieux })).status, 401);                // l'ancienne session est révoquée
  });

  it('administrateurs : on ne peut ni se supprimer ni retirer le dernier', async () => {
    const s = await demarrerApp(); const a = await s.utilisateur('admin');
    const moi = (await s.appel('GET', '/api/utilisateurs', { token: a.token })).json.items[0];
    assert.equal((await s.appel('DELETE', `/api/utilisateurs/${moi.id}`, { token: a.token })).json.erreur.code, 'AUTO_SUPPRESSION');
    assert.equal((await s.appel('PUT', `/api/utilisateurs/${moi.id}/role`, { token: a.token, corps: { role: 'agent' } })).json.erreur.code, 'DERNIER_ADMIN');
    await s.arreter();
  });

  it('mot de passe de l\'administrateur refusé s\'il contient l\'identifiant ou est trop court', async () => {
    const admin = await t.utilisateur('admin');
    for (const mdp of ['court', 'lecteur-contient-login-1'])
      assert.equal((await t.appel('POST', '/api/utilisateurs', { token: admin.token, corps: { nom: 'X', login: 'lecteur', mdp, role: 'lecteur' } })).status, 400);
  });
});

describe('API : parcelles', () => {
  let t, admin, agent;
  before(async () => { t = await demarrerApp(); admin = await t.utilisateur('admin'); agent = await t.utilisateur('agent'); });
  after(() => t.arreter());

  it('refuse les données invalides en nommant le champ', async () => {
    const essais = [
      [{ commune: 'Atlantide' }, 'commune'], [{ adresse: '' }, 'adresse'], [{ responsable: { nom: 'X', telephone: '12' } }, 'responsable.telephone'],
      [{ latitude: -4.3 }, 'latitude'], [{ latitude: 95, longitude: 15 }, 'latitude'], [{ taxation: { annee: ANNEE, montantCents: 12.5 } }, 'taxation.montantCents'],
      [{ taxation: { annee: ANNEE, montantCents: -5 } }, 'taxation.montantCents'],
    ];
    for (const [o, champ] of essais) {
      const r = await t.appel('POST', '/api/parcelles', { token: agent.token, corps: t.corpsParcelle(o) });
      assert.equal(r.status, 400, JSON.stringify(o));
      assert.equal(r.json.erreur.details.champ, champ);
    }
  });

  it('crée, lit, modifie : numéro unique, taxe de l\'année, coordonnées', async () => {
    const p = await t.creerParcelle(agent.token, { latitude: -4.325, longitude: 15.322 });
    assert.match(p.id, /^KIN-GOM-\d{7}$/);
    assert.equal(p.responsable.telephone, '+243840000011');
    assert.equal(p.situation.statut, 'Impayé');
    assert.equal(p.situation.duCents, 10000);
    const g = (await t.appel('GET', `/api/parcelles/${p.id}`, { token: agent.token })).json;
    assert.equal(g.latitude, -4.325);
    assert.deepEqual(g.fiscal.map(f => f.annee), [ANNEE]);
    const m = await t.appel('PUT', `/api/parcelles/${p.id}`, { token: agent.token, corps: t.corpsParcelle({ adresse: '99 rue Neuve', commune: 'Limete' }) });
    assert.equal(m.json.adresse, '99 rue Neuve');
    assert.equal(m.json.latitude, null);                                 // coordonnées retirées car non fournies
    assert.equal((await t.appel('GET', '/api/parcelles/INCONNUE', { token: agent.token })).status, 404);
    const a = await t.creerParcelle(agent.token);
    assert.notEqual(a.id, p.id);
  });

  it('liste : recherche sans accents, filtres, pagination côté serveur', async () => {
    const s = await demarrerApp(); const a = await s.utilisateur('agent');
    for (let i = 0; i < 12; i++) await s.creerParcelle(a.token, { commune: i < 8 ? 'Gombe' : 'Matete', responsable: { nom: i === 5 ? 'Hélène Banza' : `Client ${i}`, telephone: '' } });
    const l1 = (await s.appel('GET', '/api/parcelles?limit=5', { token: a.token })).json;
    assert.equal(l1.total, 12); assert.equal(l1.items.length, 5); assert.equal(l1.page, 1);
    assert.equal((await s.appel('GET', '/api/parcelles?limit=5&page=3', { token: a.token })).json.items.length, 2);
    assert.equal((await s.appel('GET', '/api/parcelles?commune=Matete', { token: a.token })).json.total, 4);
    assert.equal((await s.appel('GET', '/api/parcelles?q=helene', { token: a.token })).json.total, 1);
    assert.equal((await s.appel('GET', '/api/parcelles?statut=impaye', { token: a.token })).json.total, 12);
    assert.equal((await s.appel('GET', '/api/parcelles?statut=a_jour', { token: a.token })).json.total, 0);
    assert.equal((await s.appel('GET', `/api/parcelles?statut=non_taxee&annee=${ANNEE - 3}`, { token: a.token })).json.total, 12);
    assert.equal((await s.appel('GET', '/api/parcelles?statut=bidon', { token: a.token })).status, 400);
    assert.equal((await s.appel('GET', '/api/parcelles?limit=100000', { token: a.token })).json.limit, 100);
    await s.arreter();
  });

  it('suppression : refusée avec des paiements, acceptée sinon', async () => {
    const p1 = await t.creerParcelle(admin.token), p2 = await t.creerParcelle(admin.token);
    await t.appel('POST', '/api/paiements', { token: admin.token, corps: { parcelleId: p1.id, annee: ANNEE, montantCents: 1000, mode: 'especes' } });
    assert.equal((await t.appel('DELETE', `/api/parcelles/${p1.id}`, { token: admin.token })).json.erreur.code, 'PARCELLE_AVEC_PAIEMENTS');
    assert.equal((await t.appel('DELETE', `/api/parcelles/${p2.id}`, { token: admin.token })).status, 200);
    assert.equal((await t.appel('GET', `/api/parcelles/${p2.id}`, { token: admin.token })).status, 404);
  });

  it('taxe par année et ouverture d\'un exercice', async () => {
    const p = await t.creerParcelle(admin.token);
    const r = await t.appel('PUT', `/api/parcelles/${p.id}/taxations/${ANNEE + 1}`, { token: admin.token, corps: { montantCents: 15000 } });
    assert.deepEqual(r.json.fiscal.map(f => [f.annee, f.duCents]), [[ANNEE, 10000], [ANNEE + 1, 15000]]);
    const o = await t.appel('POST', `/api/exercices/${ANNEE + 1}/ouvrir`, { token: admin.token });
    assert.equal(o.status, 200);
    assert.ok(o.json.parcellesTaxees >= 1);
    assert.equal((await t.appel('POST', `/api/exercices/${ANNEE + 1}/ouvrir`, { token: admin.token })).json.parcellesTaxees, 0);
    assert.equal((await t.appel('POST', '/api/exercices/1999/ouvrir', { token: admin.token })).status, 400);
    assert.ok((await t.appel('GET', '/api/annees', { token: agent.token })).json.annees.includes(ANNEE + 1));
  });
});

describe('API : paiements en espèces', () => {
  let t, admin, agent, lecteur, p;
  before(async () => { t = await demarrerApp(); admin = await t.utilisateur('admin'); agent = await t.utilisateur('agent'); lecteur = await t.utilisateur('lecteur'); p = await t.creerParcelle(agent.token); });
  after(() => t.arreter());
  const payer = (o, token = agent.token, entetes = {}) => t.appel('POST', '/api/paiements', { token, entetes, corps: { parcelleId: p.id, annee: ANNEE, montantCents: 4000, mode: 'especes', ...o } });

  it('encaisse, numérote le reçu, met à jour la situation', async () => {
    const r = await payer({});
    assert.equal(r.status, 201);
    assert.equal(r.json.paiement.statut, 'Confirmé');
    assert.match(r.json.paiement.numeroRecu, /^R\d{4}-\d{5}$/);
    assert.equal(r.json.paiement.agent, agent.login);
    const g = (await t.appel('GET', `/api/parcelles/${p.id}`, { token: lecteur.token })).json;
    assert.deepEqual([g.situation.payeCents, g.situation.resteCents, g.situation.statut], [4000, 6000, 'Partiel']);
    assert.equal(g.paiements.length, 1);
    assert.equal(g.paiements[0].id, r.json.paiement.id);                 // présentés comme partout ailleurs
    assert.ok(!('_id' in g.paiements[0]) && !('cleIdempotence' in g.paiements[0]));
    const recu = await t.appel('GET', `/api/paiements/${r.json.paiement.id}/recu`, { token: lecteur.token });
    assert.equal(recu.json.parcelle.id, p.id);
  });

  it('refuse un montant supérieur au reste, une année sans taxe, un montant décimal ou nul', async () => {
    assert.equal((await payer({ montantCents: 6001 })).json.erreur.code, 'MONTANT_SUPERIEUR_AU_RESTE');
    assert.equal((await payer({ annee: ANNEE - 5 })).json.erreur.code, 'TAXATION_ABSENTE');
    assert.equal((await payer({ montantCents: 10.5 })).status, 400);
    assert.equal((await payer({ montantCents: 0 })).status, 400);
    assert.equal((await payer({ mode: 'cheque' })).status, 400);
    assert.equal((await payer({ parcelleId: 'INCONNUE' })).status, 404);
    assert.equal((await t.appel('GET', `/api/parcelles/${p.id}`, { token: agent.token })).json.situation.payeCents, 4000);   // rien n'a bougé
  });

  it('clé d\'idempotence : un double clic ne crée pas deux paiements', async () => {
    const q = await t.creerParcelle(agent.token);
    const cle = { 'idempotency-key': 'double-clic-0001' };
    const a = await t.appel('POST', '/api/paiements', { token: agent.token, entetes: cle, corps: { parcelleId: q.id, annee: ANNEE, montantCents: 3000, mode: 'especes' } });
    const b = await t.appel('POST', '/api/paiements', { token: agent.token, entetes: cle, corps: { parcelleId: q.id, annee: ANNEE, montantCents: 3000, mode: 'especes' } });
    assert.equal(a.status, 201); assert.equal(b.status, 200);
    assert.equal(a.json.paiement.id, b.json.paiement.id);
    assert.equal(b.json.rejoue, true);
    assert.equal((await t.appel('GET', `/api/parcelles/${q.id}`, { token: agent.token })).json.situation.payeCents, 3000);
  });

  it('concurrence : 25 encaissements simultanés du solde, un seul est accepté', async () => {
    const q = await t.creerParcelle(agent.token);
    const reps = await Promise.all(Array.from({ length: 25 }, () => t.appel('POST', '/api/paiements', { token: agent.token, corps: { parcelleId: q.id, annee: ANNEE, montantCents: 10000, mode: 'especes' } })));
    assert.equal(reps.filter(r => r.status === 201).length, 1);
    assert.ok(reps.filter(r => r.status !== 201).every(r => r.status === 422 && r.json.erreur.code === 'MONTANT_SUPERIEUR_AU_RESTE'));
    const g = (await t.appel('GET', `/api/parcelles/${q.id}`, { token: agent.token })).json;
    assert.deepEqual([g.situation.payeCents, g.situation.statut, g.paiements.length], [10000, 'À jour', 1]);
  });

  it('numéros de reçu : uniques et consécutifs sous charge', async () => {
    const q = await t.creerParcelle(agent.token, { taxation: { annee: ANNEE, montantCents: 100000 } });
    const reps = await Promise.all(Array.from({ length: 30 }, () => t.appel('POST', '/api/paiements', { token: agent.token, corps: { parcelleId: q.id, annee: ANNEE, montantCents: 1000, mode: 'especes' } })));
    const nums = reps.map(r => Number(r.json.paiement.numeroRecu.slice(-5))).sort((a, b) => a - b);
    assert.equal(new Set(nums).size, 30);
    assert.equal(nums[29] - nums[0], 29);
  });

  it('annulation : réservée à l\'administrateur, motif obligatoire, restitue le montant une seule fois', async () => {
    const q = await t.creerParcelle(agent.token);
    const id = (await t.appel('POST', '/api/paiements', { token: agent.token, corps: { parcelleId: q.id, annee: ANNEE, montantCents: 5000, mode: 'especes' } })).json.paiement.id;
    assert.equal((await t.appel('POST', `/api/paiements/${id}/annuler`, { token: agent.token, corps: { motif: 'erreur de saisie' } })).status, 403);
    assert.equal((await t.appel('POST', `/api/paiements/${id}/annuler`, { token: admin.token, corps: {} })).status, 400);
    const a = await t.appel('POST', `/api/paiements/${id}/annuler`, { token: admin.token, corps: { motif: 'erreur de saisie' } });
    assert.equal(a.json.statut, 'Annulé');
    assert.equal(a.json.motifAnnulation, 'erreur de saisie');
    assert.equal((await t.appel('POST', `/api/paiements/${id}/annuler`, { token: admin.token, corps: { motif: 'encore une fois' } })).json.erreur.code, 'ETAT_INVALIDE');
    assert.equal((await t.appel('GET', `/api/parcelles/${q.id}`, { token: agent.token })).json.situation.payeCents, 0);
    assert.equal((await t.appel('GET', `/api/paiements/${id}/recu`, { token: agent.token })).status, 422);          // plus de reçu pour un paiement annulé
    assert.equal((await t.appel('GET', `/api/paiements/${id}`, { token: agent.token })).status, 200);              // mais il reste consultable
  });

  it('liste des paiements : filtres et pagination', async () => {
    const l = await t.appel('GET', '/api/paiements?statut=Confirmé&mode=especes&limit=3', { token: lecteur.token });
    assert.equal(l.status, 200);
    assert.equal(l.json.items.length, 3);
    assert.ok(l.json.total > 3);
    assert.equal((await t.appel('GET', '/api/paiements?statut=Inconnu', { token: lecteur.token })).status, 400);
  });
});

describe('API : tableau de bord, impayés, export, journal, simulation', () => {
  let t, admin, agent;
  before(async () => { t = await demarrerApp(); admin = await t.utilisateur('admin'); agent = await t.utilisateur('agent'); });
  after(() => t.arreter());

  it('statistiques cohérentes avec les paiements saisis', async () => {
    const a = await t.creerParcelle(agent.token), b = await t.creerParcelle(agent.token, { commune: 'Limete', taxation: { annee: ANNEE, montantCents: 30000 } });
    await t.creerParcelle(agent.token);
    await t.appel('POST', '/api/paiements', { token: agent.token, corps: { parcelleId: a.id, annee: ANNEE, montantCents: 10000, mode: 'especes' } });
    await t.appel('POST', '/api/paiements', { token: agent.token, corps: { parcelleId: b.id, annee: ANNEE, montantCents: 6000, mode: 'especes' } });
    const s = (await t.appel('GET', '/api/stats', { token: agent.token })).json;
    assert.equal(s.parcellesTotal, 3); assert.equal(s.taxees, 3);
    assert.deepEqual([s.dueCents, s.encaisseCents, s.resteCents], [50000, 16000, 34000]);
    assert.deepEqual([s.aJour, s.partiel, s.impaye], [1, 1, 1]);
    assert.equal(s.tauxRecouvrement, 16000 / 50000);
    assert.equal(s.communes[0].commune, 'Limete');
    assert.deepEqual(s.parMode, [{ mode: 'especes', totalCents: 16000, nombre: 2 }]);
  });

  it('export CSV des impayés : séparateur Excel, BOM, protection contre l\'injection de formule', async () => {
    await t.creerParcelle(agent.token, { responsable: { nom: '=HYPERLINK("http://pirate.example","clic")', telephone: '' } });
    const r = await t.appel('GET', '/api/impayes/export.csv', { token: agent.token });
    assert.equal(r.status, 200);
    assert.match(r.h.get('content-type'), /text\/csv/);
    assert.match(r.h.get('content-disposition'), new RegExp(`impayes-${ANNEE}\\.csv`));
    assert.ok(r.texte.startsWith('﻿"N° parcelle";"Commune"'));
    assert.ok(r.texte.includes('"\'=HYPERLINK('), 'la cellule dangereuse doit être neutralisée');
    assert.ok(!/;"=HYPERLINK/.test(r.texte));
    assert.ok(r.texte.includes('"100,00"'));                                    // décimale à la française
    assert.equal((await t.appel('GET', '/api/impayes/export.csv')).status, 401);
  });

  it('journal d\'audit : actions tracées, mots de passe jamais journalisés', async () => {
    const j = (await t.appel('GET', '/api/journal?limit=200', { token: admin.token })).json;
    assert.ok(j.items.some(e => e.a.startsWith('Parcelle créée')));
    assert.ok(j.items.some(e => e.a.startsWith('Paiement espèces')));
    assert.ok(j.items.every(e => !/mdp|Motdepasse|hash/i.test(JSON.stringify(e))));
  });

  it('données de démonstration : disponibles seulement si SIMULATION est active', async () => {
    const r = await t.appel('POST', '/api/simulation/donnees', { token: admin.token, corps: { nb: 48 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.parcelles, 48);
    const aujourdhuiKin = new Date().toLocaleDateString('sv-SE', { timeZone: 'Africa/Kinshasa' });
    const pays = (await t.appel('GET', '/api/paiements?limit=100', { token: admin.token })).json.items;
    assert.ok(pays.length > 20);
    assert.ok(pays.every(x => x.date <= aujourdhuiKin && x.date >= `${ANNEE}-01-01`), 'aucun paiement fictif ne doit être daté dans le futur');
    const l = (await t.appel('GET', '/api/parcelles?commune=Kalamu&limit=100', { token: admin.token })).json;
    assert.equal(l.total, 2);
    const proches = await t.appel('GET', '/api/parcelles/proches?lat=-4.325&lng=15.322&rayon=20000', { token: admin.token });
    assert.ok(proches.json.items.length > 5);
    assert.ok(proches.json.items.every(x => x.distanceM !== undefined));
    assert.equal((await t.appel('GET', '/api/parcelles/proches?lat=-4.3', { token: admin.token })).status, 400);
    assert.equal((await t.appel('POST', '/api/simulation/donnees', { token: agent.token, corps: {} })).status, 403);
    const sans = await demarrerApp({ simulation: false }); const a = await sans.utilisateur('admin');
    assert.equal((await sans.appel('POST', '/api/simulation/donnees', { token: a.token, corps: {} })).status, 404);
    await sans.arreter();
  });

  it('réconciliation : rien à corriger sur des données saines, puis correction d\'une dérive', async () => {
    assert.equal((await t.appel('POST', '/api/maintenance/reconcilier', { token: admin.token })).json.parcellesCorrigees, 0);
    const p = await t.creerParcelle(agent.token);
    await t.appel('POST', '/api/paiements', { token: agent.token, corps: { parcelleId: p.id, annee: ANNEE, montantCents: 2500, mode: 'especes' } });
    // Dérive injectée directement dans la base, sans passer par l'application (moteur mémoire ou MongoDB).
    if (t.store.db) await t.store.db.collection('parcelles').updateOne({ _id: p.id }, { $set: { 'fiscal.0.paye': 99 } });
    else t.store._donnees.parcelles.get(p.id).fiscal[0].paye = 99;
    assert.equal((await t.appel('POST', '/api/maintenance/reconcilier', { token: admin.token })).json.parcellesCorrigees, 1);
    assert.equal((await t.appel('GET', `/api/parcelles/${p.id}`, { token: admin.token })).json.situation.payeCents, 2500);
  });
});
