'use strict';
/* Routeur minimal : chemin avec paramètres (:id), méthode, options (authentification, rôles). */

class Routeur {
  constructor() { this.routes = []; }

  ajouter(methode, chemin, options, handler) {
    const noms = [];
    const re = new RegExp('^' + chemin.replace(/:([a-zA-Z]+)/g, (_, n) => { noms.push(n); return '([^/]+)'; }) + '/?$');
    this.routes.push({ methode, re, noms, options: options || {}, handler });
  }

  /* Renvoie { route, params } ; ou { ok: false, status } si le chemin n'existe pas (404) ou si la méthode est refusée (405). */
  trouver(methode, chemin) {
    let cheminConnu = false;
    for (const r of this.routes) {
      const m = r.re.exec(chemin);
      if (!m) continue;
      cheminConnu = true;
      if (r.methode !== methode) continue;
      const params = {};
      try { r.noms.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); }); }
      catch { return { ok: false, status: 400 }; }
      return { ok: true, route: r, params };
    }
    return { ok: false, status: cheminConnu ? 405 : 404 };
  }
}

/* Réponse personnalisée (statut, en-têtes, corps déjà sérialisé) : export CSV, par exemple. */
const reponse = (status, corps, entetes = {}) => ({ __reponse: true, status, corps, entetes });

module.exports = { Routeur, reponse };
