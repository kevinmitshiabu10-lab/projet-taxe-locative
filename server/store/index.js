'use strict';
/* Choix du moteur de données selon DB_DRIVER. Les deux moteurs exposent la même interface. */

async function creerStore(cfg) {
  let store;
  if (cfg.db.driver === 'mongo') store = require('./mongo').creerStoreMongo({ uri: cfg.db.uri, nom: cfg.db.nom });
  else if (cfg.db.driver === 'memory') store = require('./memory').creerStoreMemoire({ memoireFichier: cfg.db.memoireFichier });
  else throw new Error(`DB_DRIVER inconnu : « ${cfg.db.driver} » (valeurs possibles : memory, mongo).`);
  await store.init();
  return store;
}

module.exports = { creerStore };
