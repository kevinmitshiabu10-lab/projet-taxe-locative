'use strict';
/* Table des routes de l'API. Rôles : lecteur (consultation), agent (saisie et encaissement), admin (tout). */
const { reponse } = require('./lib/router');
const { versCsv } = require('./lib/csv');
const { COMMUNES, MODES, STATUTS_PAIEMENT, ROLES, FILTRES_STATUT } = require('./lib/domaine');

const LECTURE = ['admin', 'agent', 'lecteur'];
const ECRITURE = ['admin', 'agent'];
const ADMIN = ['admin'];
const usd = c => (c / 100).toFixed(2).replace('.', ',');

function enregistrerRoutes(r, S, { cfg, store }) {
  const ouvert = (m, p, h) => r.ajouter(m, p, { auth: false }, h);
  const avec = (roles, m, p, h, extra = {}) => r.ajouter(m, p, { auth: true, roles, ...extra }, h);

  /* --- Public --- */
  ouvert('GET', '/api/sante', async () => { await store.ping(); return { ok: true, version: cfg.version, simulation: cfg.simulation, simulateurPaiement: cfg.paiement.driver === 'simulateur', devise: cfg.devise }; });
  ouvert('POST', '/api/auth/connexion', ({ body, ip }) => S.users.connecter(body, ip));
  ouvert('POST', '/api/webhooks/:operateur', ({ brut, body, req }) => S.paiements.webhook(brut, req.headers['x-signature'], body));

  /* --- Compte (accessible même si le mot de passe doit être changé) --- */
  avec(LECTURE, 'GET', '/api/auth/moi', ({ user }) => ({ utilisateur: S.users.presenter(user) }), { mdpOk: true });
  avec(LECTURE, 'POST', '/api/auth/mot-de-passe', ({ user, body }) => S.users.changerMonMdp(user, body), { mdpOk: true });

  /* --- Lecture --- */
  /* Listes de référence : le front les lit ici au lieu de les recopier, pour qu'il n'y ait qu'une seule source. */
  avec(LECTURE, 'GET', '/api/referentiel', () => ({ communes: COMMUNES, modes: MODES, statutsPaiement: STATUTS_PAIEMENT, roles: ROLES, filtresStatut: FILTRES_STATUT }));
  avec(LECTURE, 'GET', '/api/annees', () => S.parcelles.annees());
  avec(LECTURE, 'GET', '/api/stats', ({ query }) => S.stats(query));
  avec(LECTURE, 'GET', '/api/parcelles', ({ query }) => S.parcelles.lister(query));
  avec(LECTURE, 'GET', '/api/parcelles/proches', ({ query }) => S.parcelles.proches(query));     // avant /:id
  avec(LECTURE, 'GET', '/api/parcelles/:id', ({ params }) => S.parcelles.obtenir(params.id));
  avec(LECTURE, 'GET', '/api/paiements', ({ query }) => S.paiements.lister(query));
  avec(LECTURE, 'GET', '/api/paiements/:id', ({ params }) => S.paiements.obtenir(params.id));
  avec(LECTURE, 'GET', '/api/paiements/:id/recu', ({ params }) => S.paiements.recu(params.id));
  avec(LECTURE, 'GET', '/api/impayes/export.csv', async ({ query }) => {
    const { annee, docs } = await S.parcelles.enRetard(query);
    const lignes = docs.map(d => {
      const f = d.fiscal.find(x => x.annee === annee);
      return [d._id, d.commune, d.quartier, d.adresse, d.responsable.nom, d.responsable.telephone || '', usd(f.du), usd(f.paye), usd(Math.max(f.reste, 0))];
    });
    const csv = versCsv(['N° parcelle', 'Commune', 'Quartier', 'Adresse', 'Responsable fiscal', 'Téléphone', 'Taxe (USD)', 'Payé (USD)', 'Reste à payer (USD)'], lignes);
    return reponse(200, csv, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="impayes-${annee}.csv"` });
  });

  /* --- Saisie et encaissement --- */
  avec(ECRITURE, 'POST', '/api/parcelles', ({ body, user }) => S.parcelles.creer(body, user).then(x => reponse(201, JSON.stringify(x))));
  avec(ECRITURE, 'PUT', '/api/parcelles/:id', ({ params, body, user }) => S.parcelles.modifier(params.id, body, user));
  avec(ECRITURE, 'POST', '/api/paiements', async ({ body, user, req }) => {
    const r2 = await S.paiements.creer(body, user, req.headers['idempotency-key']);
    return reponse(r2.rejoue ? 200 : 201, JSON.stringify(r2));
  });
  avec(ECRITURE, 'POST', '/api/paiements/:id/verifier', ({ params, user }) => S.paiements.verifier(params.id, user));

  /* --- Administration --- */
  avec(ADMIN, 'DELETE', '/api/parcelles/:id', ({ params, user }) => S.parcelles.supprimer(params.id, user));
  avec(ADMIN, 'PUT', '/api/parcelles/:id/taxations/:annee', ({ params, body, user }) => S.parcelles.definirTaxation(params.id, params.annee, body, user));
  avec(ADMIN, 'POST', '/api/exercices/:annee/ouvrir', ({ params, user }) => S.parcelles.ouvrirExercice(params.annee, user));
  avec(ADMIN, 'POST', '/api/paiements/:id/annuler', ({ params, body, user }) => S.paiements.annuler(params.id, body, user));
  avec(ADMIN, 'GET', '/api/utilisateurs', () => S.users.lister());
  avec(ADMIN, 'POST', '/api/utilisateurs', ({ body, user }) => S.users.creer(body, user).then(x => reponse(201, JSON.stringify(x))));
  avec(ADMIN, 'PUT', '/api/utilisateurs/:id/role', ({ params, body, user }) => S.users.changerRole(params.id, body, user));
  avec(ADMIN, 'PUT', '/api/utilisateurs/:id/mot-de-passe', ({ params, body, user }) => S.users.reinitialiserMdp(params.id, body, user));
  avec(ADMIN, 'DELETE', '/api/utilisateurs/:id', ({ params, user }) => S.users.supprimer(params.id, user));
  avec(ADMIN, 'GET', '/api/journal', ({ query }) => S.journal(query));
  avec(ADMIN, 'POST', '/api/maintenance/reconcilier', ({ user }) => S.maintenance.reconcilier(user));

  /* --- Simulation : n'existe pas du tout quand SIMULATION est désactivée --- */
  if (cfg.simulation) avec(ADMIN, 'POST', '/api/simulation/donnees', ({ body, user }) => S.maintenance.demo(body, user));
}

module.exports = { enregistrerRoutes };
