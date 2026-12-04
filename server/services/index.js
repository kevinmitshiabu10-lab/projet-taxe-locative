'use strict';
/* Assemblage des services. `audit` écrit dans le journal sans jamais faire échouer l'opération principale. */
const V = require('../lib/validate');
const { anneeCourante } = require('../lib/domaine');
const { creerServiceParcelles } = require('./parcelles');
const { creerServicePaiements } = require('./paiements');
const { creerServiceUsers } = require('./users');
const { genererDemo } = require('./demo');

function creerServices({ store, paiement, cfg, log, jetons, limiteur }) {
  const audit = async (acteur, action) => {
    try { await store.journal.add({ t: new Date().toISOString(), u: acteur ? acteur.login : 'système', a: action }); }
    catch (e) { log.error('Écriture du journal impossible', { erreur: e.message }); }
  };

  const parcelles = creerServiceParcelles({ store, audit });
  const paiements = creerServicePaiements({ store, paiement, audit, log, secretWebhook: cfg.webhookSecret });
  const users = creerServiceUsers({ store, audit, jetons, limiteur });

  const stats = async q => {
    const annee = q.annee ? V.entier(q.annee, 'annee', { min: 2000, max: 2100 }) : anneeCourante();
    const [s, parMode, enAttente, total] = await Promise.all([
      store.parcelles.stats(annee), store.paiements.parMode(annee), store.paiements.list({ statut: 'En attente' }, 1, 1), store.parcelles.compter(),
    ]);
    const t = s.totaux;
    return { annee, devise: cfg.devise, parcellesTotal: total, ...t, tauxRecouvrement: t.dueCents ? t.encaisseCents / t.dueCents : 0,
      communes: s.communes.map(c => ({ ...c, tauxRecouvrement: c.dueCents ? c.encaisseCents / c.dueCents : 0 })), parMode, paiementsEnAttente: enAttente.total };
  };

  const journal = async q => { const { page, limit } = V.pagination(q, { limiteParDefaut: 50, limiteMax: 200 }); return { ...(await store.journal.list(page, limit)), page, limit }; };

  const maintenance = {
    async reconcilier(user) {
      const r = await store.reconcilier();
      await audit(user, `Réconciliation : ${r.parcellesCorrigees} parcelle(s) corrigée(s)`);
      return r;
    },
    async demo(b, user) {
      const nb = V.entier((b || {}).nb ?? 300, 'nb', { min: 1, max: 5000 });
      const r = await genererDemo(store, { nb });
      await audit(user, `Données de démonstration : ${r.parcelles} parcelles, ${r.paiements} paiements`);
      return r;
    },
  };

  return { parcelles, paiements, users, stats, journal, maintenance, audit };
}

module.exports = { creerServices };
