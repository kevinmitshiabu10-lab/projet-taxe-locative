/* État partagé de la session. Rien n'est persistant : tout est rechargé depuis le serveur au démarrage. */
export const etat = {
  user: null,                 // { id, nom, login, role, doitChanger }
  sante: null,                // { simulation, simulateurPaiement, devise, version }
  ref: null,                  // listes de référence servies par /api/referentiel
  annees: [],
  anneeCourante: Number(new Date().toLocaleDateString('sv-SE', { timeZone: 'Africa/Kinshasa' }).slice(0, 4)),
};
export const peutEcrire = () => !!etat.user && (etat.user.role === 'admin' || etat.user.role === 'agent');
export const estAdmin = () => !!etat.user && etat.user.role === 'admin';
