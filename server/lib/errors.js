'use strict';
/* Erreurs applicatives : un statut HTTP, un code stable (pour l'écran et les tests), un message en français. */

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const E = {
  invalide: (m, champ) => new AppError(400, 'REQUETE_INVALIDE', m, champ ? { champ } : undefined),
  nonAuthentifie: (m = 'Authentification requise.', code = 'NON_AUTHENTIFIE') => new AppError(401, code, m),
  interdit: (m = 'Action non autorisée pour votre rôle.', code = 'INTERDIT') => new AppError(403, code, m),
  introuvable: (m = 'Ressource introuvable.') => new AppError(404, 'INTROUVABLE', m),
  conflit: (m, code = 'CONFLIT') => new AppError(409, code, m),
  tropGros: () => new AppError(413, 'CORPS_TROP_GROS', 'Requête trop volumineuse.'),
  metier: (m, code = 'REGLE_METIER') => new AppError(422, code, m),
  tropDeTentatives: m => new AppError(429, 'TROP_DE_TENTATIVES', m),
  passerelle: m => new AppError(502, 'PASSERELLE_INDISPONIBLE', m),
};

module.exports = { AppError, E };
