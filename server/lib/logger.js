'use strict';
/* Journal technique : une ligne JSON par événement, facile à filtrer. Niveau réglable avec LOG_LEVEL (debug, info, warn, error, silent). */
const NIVEAUX = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

function creerLogger(niveau = process.env.LOG_LEVEL || 'info', sortie = process.stdout) {
  const seuil = NIVEAUX[niveau] ?? NIVEAUX.info;
  const ecrire = (n, msg, extra) => {
    if (NIVEAUX[n] < seuil) return;
    sortie.write(JSON.stringify({ t: new Date().toISOString(), niveau: n, msg, ...extra }) + '\n');
  };
  return { debug: (m, e) => ecrire('debug', m, e), info: (m, e) => ecrire('info', m, e), warn: (m, e) => ecrire('warn', m, e), error: (m, e) => ecrire('error', m, e) };
}

module.exports = { creerLogger };
