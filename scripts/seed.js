'use strict';
/* Remplit la base configurée avec des données FICTIVES de démonstration.
     node scripts/seed.js [nombre-de-parcelles]      (300 par défaut)
   Pratique avec MongoDB (DB_DRIVER=mongo) ou avec MEMORY_FILE (instantané JSON). Sans l'un des deux, les données disparaissent à la fin du script.
   Refuse de s'exécuter en production. Peut être relancé : il AJOUTE des parcelles (les numéros continuent). */
const { charger } = require('../server/config');
const { creerStore } = require('../server/store');
const { genererDemo } = require('../server/services/demo');

(async () => {
  let cfg;
  try { cfg = charger(); } catch (e) { console.error(e.message); process.exit(1); }
  if (cfg.prod) { console.error('Refusé : les données de démonstration ne doivent jamais être créées en production.'); process.exit(1); }
  const nb = Number(process.argv[2] || 300);
  if (!Number.isInteger(nb) || nb < 1 || nb > 5000) { console.error('Nombre de parcelles invalide (1 à 5000).'); process.exit(1); }

  const store = await creerStore(cfg);
  try {
    if (store.nom === 'memory' && !cfg.db.memoireFichier) console.warn('Attention : base en mémoire sans MEMORY_FILE, ces données seront perdues à la fin du script.');
    const r = await genererDemo(store, { nb });
    console.log(`${r.parcelles} parcelles et ${r.paiements} paiements fictifs ajoutés (${store.nom}).`);
  } finally { await store.fermer(); }
})().catch(e => { console.error('Échec :', e.message); process.exit(1); });
