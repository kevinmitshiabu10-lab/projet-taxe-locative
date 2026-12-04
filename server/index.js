'use strict';
/* Point d'entrée : configuration, moteur de données, passerelle de paiement, serveur HTTP, arrêt propre. */
const http = require('node:http');
const { charger } = require('./config');
const { creerStore } = require('./store');
const { creerApp } = require('./app');
const { creerLogger } = require('./lib/logger');
const { Simulateur, creerNotifierHttp } = require('./paiement/simulateur');
const { Passerelle } = require('./paiement/passerelle');

async function demarrer() {
  const cfg = charger();
  const log = creerLogger();
  const store = await creerStore(cfg);
  let serveur;

  let paiement;
  if (cfg.paiement.driver === 'simulateur') {
    paiement = new Simulateur({ delaiMs: cfg.paiement.delaiSimMs, notifier: creerNotifierHttp(() => serveur.address().port, cfg.webhookSecret) });
  } else if (cfg.paiement.driver === 'passerelle') {
    if (!cfg.paiement.url) throw new Error('PASSERELLE_URL est obligatoire avec PAIEMENT_DRIVER=passerelle.');
    paiement = new Passerelle({ url: cfg.paiement.url, cle: cfg.paiement.cle, devise: cfg.devise });
  } else throw new Error(`PAIEMENT_DRIVER inconnu : « ${cfg.paiement.driver} » (simulateur ou passerelle).`);

  const app = creerApp({ cfg, store, paiement, log });
  const premier = await app.services.users.amorcer(cfg.adminPassword);
  if (premier) {
    console.log('\n=== Premier démarrage ===');
    console.log(`  Identifiant   : ${premier.login}`);
    // Mot de passe fourni par ADMIN_PASSWORD : déjà connu de l'exploitant, on ne le recopie pas dans les journaux.
    console.log(premier.genere ? `  Mot de passe  : ${premier.mdp}   (généré, affiché une seule fois)` : '  Mot de passe  : celui de ADMIN_PASSWORD');
    console.log('  Il sera demandé de le changer à la première connexion.\n');
  }

  serveur = http.createServer(app.handler);
  serveur.requestTimeout = 30000;
  await new Promise(ok => serveur.listen(cfg.port, ok));
  log.info('Serveur démarré', { port: serveur.address().port, base: store.nom, paiement: paiement.nom, simulation: cfg.simulation, production: cfg.prod });
  if (store.nom === 'memory') log.warn('Base de SIMULATION en mémoire : les données ne sont pas durables (sauf MEMORY_FILE). Ne pas utiliser en production.');

  let arret = false;
  const arreter = async signal => {
    if (arret) return; arret = true;
    log.info('Arrêt demandé', { signal });
    setTimeout(() => process.exit(1), 10000).unref();
    await new Promise(ok => serveur.close(ok));
    if (paiement.fermer) paiement.fermer();
    await store.fermer();
    process.exit(0);
  };
  process.on('SIGTERM', () => arreter('SIGTERM'));
  process.on('SIGINT', () => arreter('SIGINT'));
}

demarrer().catch(e => { console.error('Démarrage impossible : ' + e.message); process.exit(1); });
