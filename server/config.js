'use strict';
/* Configuration : tout vient de l'environnement (voir .env.example). En production, les réglages dangereux sont refusés au démarrage. */
const path = require('node:path');
const crypto = require('node:crypto');

const bool = (v, defaut = false) => (v === undefined || v === '' ? defaut : ['1', 'true', 'oui', 'yes'].includes(String(v).toLowerCase()));

function charger(env = process.env) {
  const prod = env.NODE_ENV === 'production';
  const cfg = {
    prod,
    port: env.PORT === undefined || env.PORT === '' ? 3000 : Number(env.PORT),
    db: {
      driver: env.DB_DRIVER || 'memory',                                            // memory | mongo
      uri: env.MONGODB_URI || 'mongodb://127.0.0.1:27017/?replicaSet=rs0',
      nom: env.MONGODB_DB || 'kin_taxes',
      memoireFichier: env.MEMORY_FILE || '',                                        // instantané JSON (simulation uniquement)
    },
    paiement: {
      driver: env.PAIEMENT_DRIVER || (prod ? 'passerelle' : 'simulateur'),          // simulateur | passerelle
      url: env.PASSERELLE_URL || '',
      cle: env.PASSERELLE_CLE || '',
      delaiSimMs: env.SIM_DELAI_MS === undefined ? 2500 : Number(env.SIM_DELAI_MS),
    },
    webhookSecret: env.WEBHOOK_SECRET || '',
    secret: env.SECRET || '',
    adminPassword: env.ADMIN_PASSWORD || '',
    simulation: bool(env.SIMULATION, !prod),                                        // routes de données de démonstration
    trustProxy: bool(env.TRUST_PROXY),
    devise: 'USD',
    publicDir: path.join(__dirname, '..', 'public'),
    version: '1.0.0',
  };

  if (prod) {
    const erreurs = [];
    if (cfg.secret.length < 32) erreurs.push('SECRET doit contenir au moins 32 caractères.');
    if (cfg.db.driver !== 'mongo') erreurs.push('DB_DRIVER doit valoir « mongo » en production.');
    if (cfg.paiement.driver === 'simulateur') erreurs.push('Le simulateur de paiement est interdit en production.');
    if (cfg.simulation) erreurs.push('SIMULATION doit être désactivée en production.');
    if (cfg.webhookSecret.length < 16) erreurs.push('WEBHOOK_SECRET doit contenir au moins 16 caractères.');
    if (erreurs.length) throw new Error('Configuration de production invalide :\n - ' + erreurs.join('\n - '));
  } else {
    cfg.secret ||= crypto.randomBytes(32).toString('hex');                          // les sessions ne survivent pas à un redémarrage
    cfg.webhookSecret ||= 'secret-webhook-de-developpement';
  }
  return cfg;
}

module.exports = { charger };
