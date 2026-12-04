'use strict';
/* Service Utilisateurs et authentification. Les mots de passe ne sortent jamais du serveur. */
const crypto = require('node:crypto');
const V = require('../lib/validate');
const { E } = require('../lib/errors');
const { ROLES } = require('../lib/domaine');
const auth = require('../lib/auth');

const MDP_MIN = 10;
const presenter = u => ({ id: u._id, nom: u.nom, login: u.login, role: u.role, doitChanger: !!u.doitChanger });

function verifierMdp(mdp, login) {
  if (typeof mdp !== 'string' || mdp.length < MDP_MIN) throw E.invalide(`Le mot de passe doit contenir au moins ${MDP_MIN} caractères.`, 'mdp');
  if (mdp.length > 200) throw E.invalide('Mot de passe trop long.', 'mdp');
  if (login && mdp.toLowerCase().includes(login.toLowerCase())) throw E.invalide("Le mot de passe ne doit pas contenir l'identifiant.", 'mdp');
}

function creerServiceUsers({ store, audit, jetons, limiteur }) {
  const adminsRestants = async (sauf) => (await store.users.list()).filter(u => u.role === 'admin' && u._id !== sauf).length;

  return {
    presenter,

    async connecter(b, ip) {
      const login = V.texte((b || {}).login, 'login', { max: 60 }).toLowerCase();
      const mdp = typeof b.mdp === 'string' ? b.mdp : '';
      const cle = `${ip}|${login}`;
      limiteur.verifier(cle);
      const u = await store.users.getByLogin(login);
      const ok = u ? await auth.verifier(mdp, u.hash) : await auth.verifierFictif(mdp);
      if (!u || !ok) { limiteur.echec(cle); await audit({ login }, 'Échec de connexion'); throw E.nonAuthentifie('Identifiant ou mot de passe incorrect.', 'IDENTIFIANTS_INVALIDES'); }
      limiteur.reussite(cle);
      await audit(u, 'Connexion');
      return { token: jetons.signer({ uid: u._id, ver: u.tokenVersion || 0 }), utilisateur: presenter(u) };
    },

    async changerMonMdp(user, b) {
      b = b || {};
      if (!(await auth.verifier(String(b.actuel || ''), user.hash))) throw E.invalide('Mot de passe actuel incorrect.', 'actuel');
      verifierMdp(b.nouveau, user.login);
      if (b.nouveau === b.actuel) throw E.invalide("Le nouveau mot de passe doit être différent de l'ancien.", 'nouveau');
      const ver = (user.tokenVersion || 0) + 1;
      await store.users.update(user._id, { hash: await auth.hasher(b.nouveau), doitChanger: false, tokenVersion: ver });
      await audit(user, 'Mot de passe changé');
      return { token: jetons.signer({ uid: user._id, ver }) };      // les autres sessions de cet utilisateur sont invalidées
    },

    async lister() { return { items: (await store.users.list()).map(presenter) }; },

    async creer(b, admin) {
      b = b || {};
      const login = V.texte(b.login, 'login', { min: 3, max: 30 }).toLowerCase();
      if (!/^[a-z0-9._-]+$/.test(login)) throw E.invalide("L'identifiant ne peut contenir que des lettres, chiffres, point, tiret et souligné.", 'login');
      verifierMdp(b.mdp, login);
      const u = { _id: 'u_' + crypto.randomBytes(6).toString('hex'), nom: V.texte(b.nom, 'nom', { max: 100 }), login,
        hash: await auth.hasher(b.mdp), role: V.choix(b.role, 'role', ROLES), doitChanger: true, tokenVersion: 0, creeLe: new Date().toISOString() };
      await store.users.insert(u);
      await audit(admin, `Utilisateur créé : ${login} (${u.role})`);
      return presenter(u);
    },

    async changerRole(id, b, admin) {
      const role = V.choix((b || {}).role, 'role', ROLES);
      const u = await store.users.get(id);
      if (!u) throw E.introuvable('Utilisateur introuvable.');
      if (u.role === 'admin' && role !== 'admin' && (await adminsRestants(id)) === 0) throw E.metier('Il doit rester au moins un administrateur.', 'DERNIER_ADMIN');
      const m = await store.users.update(id, { role, tokenVersion: (u.tokenVersion || 0) + 1 });
      await audit(admin, `Rôle de ${u.login} : ${role}`);
      return presenter(m);
    },

    async reinitialiserMdp(id, b, admin) {
      const u = await store.users.get(id);
      if (!u) throw E.introuvable('Utilisateur introuvable.');
      verifierMdp((b || {}).mdp, u.login);
      await store.users.update(id, { hash: await auth.hasher(b.mdp), doitChanger: true, tokenVersion: (u.tokenVersion || 0) + 1 });
      await audit(admin, `Mot de passe réinitialisé : ${u.login}`);
      return { ok: true };
    },

    async supprimer(id, admin) {
      if (id === admin._id) throw E.metier('Vous ne pouvez pas supprimer votre propre compte.', 'AUTO_SUPPRESSION');
      const u = await store.users.get(id);
      if (!u) throw E.introuvable('Utilisateur introuvable.');
      if (u.role === 'admin' && (await adminsRestants(id)) === 0) throw E.metier('Il doit rester au moins un administrateur.', 'DERNIER_ADMIN');
      await store.users.remove(id);
      await audit(admin, `Utilisateur supprimé : ${u.login}`);
      return { ok: true };
    },

    /* Premier démarrage : crée l'administrateur. Renvoie le mot de passe provisoire s'il a été généré. */
    async amorcer(motDePasse) {
      if ((await store.users.compter()) > 0) return null;
      const mdp = motDePasse || crypto.randomBytes(12).toString('base64url');
      await store.users.insert({ _id: 'u_admin', nom: 'Administrateur', login: 'admin', hash: await auth.hasher(mdp), role: 'admin', doitChanger: true, tokenVersion: 0, creeLe: new Date().toISOString() });
      return { login: 'admin', mdp, genere: !motDePasse };
    },
  };
}

module.exports = { creerServiceUsers };
