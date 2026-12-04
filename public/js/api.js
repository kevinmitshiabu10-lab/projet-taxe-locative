/* Client HTTP. Le jeton vit dans sessionStorage : il disparaît à la fermeture de l'onglet. Aucune donnée n'est mise en cache. */

export class ErreurApi extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details || null; }
}

const CLE = 'kt.jeton';
export const jeton = {
  lire() { try { return sessionStorage.getItem(CLE) || ''; } catch { return ''; } },
  ecrire(v) { try { v ? sessionStorage.setItem(CLE, v) : sessionStorage.removeItem(CLE); } catch { /* stockage indisponible : la session ne survivra pas au rechargement */ } },
};

/* Identifiant aléatoire pour l'en-tête Idempotency-Key. getRandomValues fonctionne aussi hors contexte sécurisé (HTTP sur le réseau local). */
export function cleIdempotence() {
  const o = new Uint8Array(16); crypto.getRandomValues(o);
  return Array.from(o, b => b.toString(16).padStart(2, '0')).join('');
}

async function lireReponse(r) {
  const texte = await r.text();
  if (!texte) return null;
  try { return JSON.parse(texte); } catch { return null; }
}

export async function api(methode, chemin, { corps, entetes = {} } = {}) {
  let r;
  try {
    r = await fetch(chemin, {
      method: methode,
      headers: { Accept: 'application/json', ...(corps !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(jeton.lire() ? { Authorization: 'Bearer ' + jeton.lire() } : {}), ...entetes },
      body: corps !== undefined ? JSON.stringify(corps) : undefined,
    });
  } catch {
    throw new ErreurApi(0, 'RESEAU', 'Serveur injoignable. Vérifiez la connexion puis réessayez.');
  }
  const json = await lireReponse(r);
  if (r.ok) return json;
  const e = (json && json.erreur) || {};
  const err = new ErreurApi(r.status, e.code || 'ERREUR', e.message || `Erreur ${r.status}`, e.details);
  if (r.status === 401 && e.code === 'SESSION_INVALIDE') window.dispatchEvent(new CustomEvent('session-expiree'));
  if (r.status === 403 && e.code === 'MDP_A_CHANGER') window.dispatchEvent(new CustomEvent('mdp-a-changer'));
  throw err;
}

/* Télécharge un fichier protégé par le jeton (un simple lien ne pourrait pas envoyer l'en-tête Authorization). */
export async function telecharger(chemin, nomParDefaut) {
  let r;
  try { r = await fetch(chemin, { headers: { Authorization: 'Bearer ' + jeton.lire() } }); }
  catch { throw new ErreurApi(0, 'RESEAU', 'Serveur injoignable.'); }
  if (!r.ok) { const j = await lireReponse(r); throw new ErreurApi(r.status, (j && j.erreur && j.erreur.code) || 'ERREUR', (j && j.erreur && j.erreur.message) || `Erreur ${r.status}`); }
  const nom = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || nomParDefaut;
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a');
  a.href = url; a.download = nom; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const qs = obj => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== '' && v !== null && v !== undefined) p.set(k, v);
  const s = p.toString();
  return s ? '?' + s : '';
};
