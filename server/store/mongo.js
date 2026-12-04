'use strict';
/* Moteur RÉEL : MongoDB (pilote officiel « mongodb » v6, MongoDB 6.0 ou plus récent).
   Même interface que store/memory.js ; les tests de contrat (test/store.contrat.test.js) servent aux deux.

   ⚠ Ce fichier n'a PAS été exécuté lors de sa rédaction (pas de serveur MongoDB disponible dans l'environnement de travail).
   Avant toute mise en service : lancer les tests de contrat contre une vraie base (voir README, « Tester sur MongoDB »). */
const { normaliser } = require('../lib/domaine');
const { E } = require('../lib/errors');

const maintenant = () => new Date().toISOString();
const pad5 = n => String(n).padStart(5, '0');
const echapper = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const estDoublon = e => e && e.code === 11000;
const valeur = r => (r && Object.prototype.hasOwnProperty.call(r, 'value') && Object.prototype.hasOwnProperty.call(r, 'ok') ? r.value : r);   // v5 renvoie { value }, v6 le document

const VALIDATEUR_PARCELLES = {
  $jsonSchema: {
    bsonType: 'object',
    required: ['_id', 'adresse', 'commune', 'quartier', 'responsable', 'fiscal', 'recherche', 'creeLe'],
    properties: {
      _id: { bsonType: 'string' }, adresse: { bsonType: 'string' }, commune: { bsonType: 'string' }, quartier: { bsonType: 'string' },
      recherche: { bsonType: 'string' },
      responsable: { bsonType: 'object', required: ['nom'], properties: { nom: { bsonType: 'string' }, telephone: { bsonType: 'string' } } },
      position: { bsonType: 'object', required: ['type', 'coordinates'], properties: { type: { enum: ['Point'] }, coordinates: { bsonType: 'array', minItems: 2, maxItems: 2, items: { bsonType: 'number' } } } },
      fiscal: { bsonType: 'array', items: { bsonType: 'object', required: ['annee', 'du', 'paye', 'reste'],
        properties: { annee: { bsonType: 'number' }, du: { bsonType: 'number', minimum: 0 }, paye: { bsonType: 'number', minimum: 0 }, reste: { bsonType: 'number' } } } },
    },
  },
};
const VALIDATEUR_PAIEMENTS = {
  $jsonSchema: {
    bsonType: 'object',
    required: ['_id', 'parcelleId', 'annee', 'montantCents', 'date', 'mode', 'statut', 'creeLe'],
    properties: {
      _id: { bsonType: 'string' }, parcelleId: { bsonType: 'string' }, annee: { bsonType: 'number' },
      montantCents: { bsonType: 'number', minimum: 1 }, date: { bsonType: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      mode: { enum: ['especes', 'orange', 'mpesa', 'airtel'] }, statut: { enum: ['En attente', 'Confirmé', 'Échoué', 'Annulé'] },
    },
  },
};

class StoreMongo {
  constructor({ uri, nom }) {
    this.uri = uri; this.nomBase = nom; this.nom = 'mongo';
    this.parcelles = this._parcelles(); this.paiements = this._paiements(); this.users = this._users(); this.journal = this._journal();
  }

  async init() {
    let MongoClient;
    try { ({ MongoClient } = require('mongodb')); }
    catch { throw new Error('Le module « mongodb » est absent. Exécutez « npm install » (accès réseau nécessaire).'); }
    this.client = new MongoClient(this.uri, { maxPoolSize: 20, serverSelectionTimeoutMS: 5000, appName: 'kin-taxes' });
    await this.client.connect();
    this.db = this.client.db(this.nomBase);
    const hello = await this.db.command({ hello: 1 });
    this.transactions = !!(hello.setName || hello.msg === 'isdbgrid');          // jeu de réplicas ou cluster partitionné
    await this._preparer();
  }

  async fermer() { if (this.client) await this.client.close(); }
  async ping() { await this.db.command({ ping: 1 }); return true; }

  /* ---------- Collections, validation de schéma, index ---------- */
  async _preparer() {
    const existantes = new Set((await this.db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name));
    const definir = async (nom, validator) => {
      if (!existantes.has(nom)) await this.db.createCollection(nom, validator ? { validator, validationLevel: 'strict' } : {});
      else if (validator) await this.db.command({ collMod: nom, validator, validationLevel: 'strict' });
    };
    await definir('parcelles', VALIDATEUR_PARCELLES);
    await definir('paiements', VALIDATEUR_PAIEMENTS);
    await definir('users'); await definir('journal'); await definir('compteurs');
    this.c = { parcelles: this.db.collection('parcelles'), paiements: this.db.collection('paiements'), users: this.db.collection('users'), journal: this.db.collection('journal'), compteurs: this.db.collection('compteurs') };

    await this.c.parcelles.createIndexes([
      { key: { commune: 1, quartier: 1 }, name: 'commune_quartier' },
      { key: { 'fiscal.annee': 1, 'fiscal.reste': 1 }, name: 'fiscal_annee_reste' },
      { key: { position: '2dsphere' }, name: 'position_2dsphere' },                 // « parcelles proches » ; les parcelles sans position sont ignorées
    ]);
    await this.c.paiements.createIndexes([
      { key: { cleIdempotence: 1 }, name: 'cle_idempotence', unique: true, partialFilterExpression: { cleIdempotence: { $type: 'string' } } },
      { key: { numeroRecu: 1 }, name: 'numero_recu', unique: true, partialFilterExpression: { numeroRecu: { $type: 'string' } } },
      { key: { parcelleId: 1, annee: 1 }, name: 'parcelle_annee' },
      { key: { statut: 1, creeLe: -1 }, name: 'statut_date' },
      { key: { creeLe: -1 }, name: 'date' },
    ]);
    await this.c.users.createIndexes([{ key: { login: 1 }, name: 'login', unique: true }]);
    await this.c.journal.createIndexes([{ key: { t: -1 }, name: 'temps' }]);
  }

  /* ---------- Transactions (jeu de réplicas) ; sans réplicas (poste de développement), exécution simple ---------- */
  async _tx(fn) {
    if (!this.transactions) return fn(undefined);
    const session = this.client.startSession();
    try {
      let r;
      await session.withTransaction(async () => { r = await fn(session); });     // peut rejouer fn en cas d'erreur transitoire : fn ne doit pas avoir d'effet hors base
      return r;
    } finally { await session.endSession(); }
  }

  async suivant(nom, session) {
    const essai = () => this.c.compteurs.findOneAndUpdate({ _id: nom }, { $inc: { val: 1 } }, { upsert: true, returnDocument: 'after', session });
    let r;
    try { r = await essai(); } catch (e) { if (!estDoublon(e)) throw e; r = await essai(); }   // deux premiers appels simultanés : le second réussit
    return valeur(r).val;
  }

  /* Applique +delta / -delta à la situation fiscale. `strict` : refuse un dépassement du reste (verrou métier atomique). */
  async _appliquer(parcelleId, annee, delta, strict, session) {
    const filtre = strict && delta > 0
      ? { _id: parcelleId, fiscal: { $elemMatch: { annee, reste: { $gte: delta } } } }
      : { _id: parcelleId, 'fiscal.annee': annee };
    const r = await this.c.parcelles.updateOne(filtre, { $inc: { 'fiscal.$.paye': delta, 'fiscal.$.reste': -delta } }, { session });
    if (r.matchedCount) return;
    const p = await this.c.parcelles.findOne({ _id: parcelleId }, { session, projection: { fiscal: 1 } });
    if (p && p.fiscal.some(f => f.annee === annee)) throw E.metier('Le montant dépasse le reste à payer.', 'MONTANT_SUPERIEUR_AU_RESTE');
    throw E.metier('Aucune taxation pour cette parcelle et cette année.', 'TAXATION_ABSENTE');
  }

  async _numeroRecu(session) {
    const annee = Number(maintenant().slice(0, 4));
    return `R${annee}-${pad5(await this.suivant('recu' + annee, session))}`;   // dans la transaction : annulée avec elle, donc pas de trou
  }

  _filtreParcelles({ q, commune, statut, annee }) {
    const f = {};
    if (q) f.recherche = { $regex: echapper(normaliser(q)) };   // sous-chaîne : parcours complet. Au-delà de ~300 000 parcelles, prévoir Atlas Search ou un index n-gramme.
    if (commune) f.commune = commune;
    if (statut && statut !== 'tous') {
      if (statut === 'en_retard') f.fiscal = { $elemMatch: { annee, reste: { $gt: 0 } } };
      else if (statut === 'a_jour') f.fiscal = { $elemMatch: { annee, reste: { $lte: 0 } } };
      else if (statut === 'partiel') f.fiscal = { $elemMatch: { annee, paye: { $gt: 0 }, reste: { $gt: 0 } } };
      else if (statut === 'impaye') f.fiscal = { $elemMatch: { annee, paye: { $lte: 0 }, reste: { $gt: 0 } } };
      else if (statut === 'non_taxee') f.fiscal = { $not: { $elemMatch: { annee } } };
    }
    return f;
  }

  /* ---------- Parcelles ---------- */
  _parcelles() {
    const s = this;
    return {
      async insert(doc) {
        try { await s.c.parcelles.insertOne({ ...doc }); }
        catch (e) { if (estDoublon(e)) throw E.conflit('Cette parcelle existe déjà.', 'DOUBLON'); throw e; }
      },
      async get(id) { return s.c.parcelles.findOne({ _id: id }); },
      async updateInfo(id, patch) {
        const $set = { majLe: maintenant() }, $unset = {};
        for (const [k, v] of Object.entries(patch)) { if (v === null) $unset[k] = ''; else $set[k] = v; }
        const maj = Object.keys($unset).length ? { $set, $unset } : { $set };
        return valeur(await s.c.parcelles.findOneAndUpdate({ _id: id }, maj, { returnDocument: 'after' }));
      },
      async remove(id) {
        return s._tx(async session => {
          if (await s.c.paiements.countDocuments({ parcelleId: id }, { session, limit: 1 })) throw E.conflit('Cette parcelle a des paiements : elle ne peut pas être supprimée.', 'PARCELLE_AVEC_PAIEMENTS');
          return (await s.c.parcelles.deleteOne({ _id: id }, { session })).deletedCount === 1;
        });
      },
      async list(filtre, pg, limit) {
        const f = s._filtreParcelles(filtre);
        const [items, total] = await Promise.all([
          s.c.parcelles.find(f).sort({ _id: 1 }).skip((pg - 1) * limit).limit(limit).toArray(),   // skip/limit : correct jusqu'à quelques dizaines de milliers de pages ; sinon pagination par curseur (_id > dernier)
          s.c.parcelles.countDocuments(f),
        ]);
        return { items, total };
      },
      async listerTout(filtre) { return s.c.parcelles.find(s._filtreParcelles(filtre)).sort({ _id: 1 }).toArray(); },
      async near({ lng, lat, rayonM, limit }) {
        // $geoNear (et non $nearSphere) : seul moyen d'obtenir la distance calculée par la base, attendue par l'interface (distanceM).
        const docs = await s.c.parcelles.aggregate([
          { $geoNear: { near: { type: 'Point', coordinates: [lng, lat] }, key: 'position', distanceField: 'distanceM', maxDistance: rayonM, spherical: true } },
          { $limit: limit },
        ]).toArray();
        return docs.map(d => ({ ...d, distanceM: Math.round(d.distanceM) }));
      },
      async setTaxation(id, annee, du) {
        // 1) année absente : ajout trié ; 2) année présente : mise à jour atomique de du et reste (calculé côté serveur de base à partir de paye)
        const ajout = await s.c.parcelles.updateOne({ _id: id, 'fiscal.annee': { $ne: annee } },
          { $push: { fiscal: { $each: [{ annee, du, paye: 0, reste: du }], $sort: { annee: 1 } } }, $set: { majLe: maintenant() } });
        if (!ajout.matchedCount) {
          await s.c.parcelles.updateOne({ _id: id, 'fiscal.annee': annee }, [{ $set: {
            majLe: maintenant(),
            fiscal: { $map: { input: '$fiscal', as: 'f', in: { $cond: [{ $eq: ['$$f.annee', annee] },
              { annee: '$$f.annee', du, paye: '$$f.paye', reste: { $subtract: [du, '$$f.paye'] } }, '$$f'] } } },
          } }]);
        }
        return s.c.parcelles.findOne({ _id: id });
      },
      async ouvrirExercice(annee) {
        const r = await s.c.parcelles.updateMany(
          { 'fiscal.0': { $exists: true }, fiscal: { $not: { $elemMatch: { annee: { $gte: annee } } } } },
          [{ $set: { majLe: maintenant(), fiscal: { $concatArrays: ['$fiscal', [{ annee, du: { $last: '$fiscal.du' }, paye: 0, reste: { $last: '$fiscal.du' } }]] } } }]);
        return r.modifiedCount;
      },
      async annees() { return (await s.c.parcelles.distinct('fiscal.annee')).sort((a, b) => a - b); },
      async compter() { return s.c.parcelles.estimatedDocumentCount(); },
      async stats(annee) {
        const lignes = await s.c.parcelles.aggregate([
          { $unwind: '$fiscal' }, { $match: { 'fiscal.annee': annee } },
          { $group: { _id: '$commune', taxees: { $sum: 1 }, dueCents: { $sum: '$fiscal.du' },
            encaisseCents: { $sum: { $min: ['$fiscal.paye', '$fiscal.du'] } },
            resteCents: { $sum: { $max: [{ $subtract: ['$fiscal.du', '$fiscal.paye'] }, 0] } },
            aJour: { $sum: { $cond: [{ $lte: ['$fiscal.reste', 0] }, 1, 0] } },
            partiel: { $sum: { $cond: [{ $and: [{ $gt: ['$fiscal.reste', 0] }, { $gt: ['$fiscal.paye', 0] }] }, 1, 0] } },
            impaye: { $sum: { $cond: [{ $and: [{ $gt: ['$fiscal.reste', 0] }, { $lte: ['$fiscal.paye', 0] }] }, 1, 0] } } } },
        ]).toArray();
        const t = { taxees: 0, aJour: 0, partiel: 0, impaye: 0, dueCents: 0, encaisseCents: 0, resteCents: 0 };
        const communes = lignes.map(l => {
          for (const k of Object.keys(t)) t[k] += l[k];
          return { commune: l._id, taxees: l.taxees, dueCents: l.dueCents, encaisseCents: l.encaisseCents, resteCents: l.resteCents };
        }).sort((a, b) => b.dueCents - a.dueCents);
        return { totaux: t, communes };
      },
    };
  }

  /* ---------- Paiements ---------- */
  _paiements() {
    const s = this;
    return {
      async insert(doc, { confirmer = false } = {}) {
        return s._tx(async session => {
          const x = { ...doc, statut: 'En attente', creeLe: doc.creeLe || maintenant(), majLe: maintenant() };
          if (confirmer) {
            await s._appliquer(x.parcelleId, x.annee, x.montantCents, true, session);
            x.numeroRecu = await s._numeroRecu(session);
            x.statut = 'Confirmé'; x.confirmeLe = x.majLe;
          }
          try { await s.c.paiements.insertOne(x, { session }); }
          catch (e) { if (estDoublon(e)) throw E.conflit('Ce paiement existe déjà.', 'DOUBLON'); throw e; }
          return x;
        });
      },
      async get(id) { return s.c.paiements.findOne({ _id: id }); },
      async getByCle(cle) { return s.c.paiements.findOne({ cleIdempotence: cle }); },
      async list({ parcelleId, statut, annee, mode }, pg, limit) {
        const f = {};
        if (parcelleId) f.parcelleId = parcelleId; if (statut) f.statut = statut; if (annee) f.annee = annee; if (mode) f.mode = mode;
        const [items, total] = await Promise.all([
          s.c.paiements.find(f).sort({ creeLe: -1, _id: -1 }).skip((pg - 1) * limit).limit(limit).toArray(),
          s.c.paiements.countDocuments(f),
        ]);
        return { items, total };
      },
      async listerTout({ annee }) { return s.c.paiements.find(annee ? { annee } : {}).toArray(); },
      async maj(id, patch) {
        return valeur(await s.c.paiements.findOneAndUpdate({ _id: id }, { $set: { ...patch, majLe: maintenant() } }, { returnDocument: 'after' }));
      },
      /* Compare-and-set : le filtre { statut: { $in: de } } rend l'opération atomique et rejouable sans effet (webhooks répétés). */
      async transition(id, { de, vers, patch = {} }) {
        return s._tx(async session => {
          const t = maintenant();
          const avant = valeur(await s.c.paiements.findOneAndUpdate({ _id: id, statut: { $in: de } }, { $set: { ...patch, statut: vers, majLe: t } }, { returnDocument: 'before', session }));
          if (!avant) return { change: false, paiement: await s.c.paiements.findOne({ _id: id }, { session }) };
          const extra = {};
          if (vers === 'Confirmé' && avant.statut !== 'Confirmé') {
            await s._appliquer(avant.parcelleId, avant.annee, avant.montantCents, false, session);
            extra.numeroRecu = await s._numeroRecu(session); extra.confirmeLe = t;
          } else if (avant.statut === 'Confirmé' && vers !== 'Confirmé') {
            await s._appliquer(avant.parcelleId, avant.annee, -avant.montantCents, false, session);
          }
          if (Object.keys(extra).length) await s.c.paiements.updateOne({ _id: id }, { $set: extra }, { session });
          return { change: true, avant: avant.statut, paiement: await s.c.paiements.findOne({ _id: id }, { session }) };
        });
      },
      async parMode(annee) {
        const l = await s.c.paiements.aggregate([
          { $match: { statut: 'Confirmé', annee } },
          { $group: { _id: '$mode', totalCents: { $sum: '$montantCents' }, nombre: { $sum: 1 } } }, { $sort: { totalCents: -1 } },
        ]).toArray();
        return l.map(x => ({ mode: x._id, totalCents: x.totalCents, nombre: x.nombre }));
      },
    };
  }

  /* ---------- Utilisateurs et journal ---------- */
  _users() {
    const s = this;
    return {
      async insert(u) {
        try { await s.c.users.insertOne({ ...u }); }
        catch (e) { if (estDoublon(e)) throw E.conflit('Cet identifiant existe déjà.', 'DOUBLON'); throw e; }
      },
      async get(id) { return s.c.users.findOne({ _id: id }); },
      async getByLogin(login) { return s.c.users.findOne({ login }); },
      async list() { return s.c.users.find({}).sort({ nom: 1 }).toArray(); },
      async update(id, patch) { return valeur(await s.c.users.findOneAndUpdate({ _id: id }, { $set: patch }, { returnDocument: 'after' })); },
      async remove(id) { return (await s.c.users.deleteOne({ _id: id })).deletedCount === 1; },
      async compter(role) { return s.c.users.countDocuments(role ? { role } : {}); },
    };
  }

  _journal() {
    const s = this;
    return {
      async add(e) { await s.c.journal.insertOne({ ...e }); },
      async list(pg, limit) {
        const [items, total] = await Promise.all([
          s.c.journal.find({}, { projection: { _id: 0 } }).sort({ t: -1 }).skip((pg - 1) * limit).limit(limit).toArray(),
          s.c.journal.estimatedDocumentCount(),
        ]);
        return { items, total };
      },
    };
  }

  /* ---------- Maintenance ---------- */
  async reconcilier() {
    const sommes = new Map();
    const agg = this.c.paiements.aggregate([{ $match: { statut: 'Confirmé' } }, { $group: { _id: { p: '$parcelleId', a: '$annee' }, total: { $sum: '$montantCents' } } }]);
    for await (const l of agg) sommes.set(`${l._id.p}|${l._id.a}`, l.total);
    const operations = [];
    let corrigees = 0;
    for await (const p of this.c.parcelles.find({}, { projection: { fiscal: 1 } })) {
      let modifie = false;
      const fiscal = p.fiscal.map(f => {
        const paye = sommes.get(`${p._id}|${f.annee}`) || 0;
        if (f.paye !== paye || f.reste !== f.du - paye) { modifie = true; return { ...f, paye, reste: f.du - paye }; }
        return f;
      });
      if (modifie) { corrigees++; operations.push({ updateOne: { filter: { _id: p._id }, update: { $set: { fiscal } } } }); }
      if (operations.length >= 500) await this.c.parcelles.bulkWrite(operations.splice(0));
    }
    if (operations.length) await this.c.parcelles.bulkWrite(operations);
    return { parcellesCorrigees: corrigees };
  }
}

module.exports = { creerStoreMongo: opts => new StoreMongo(opts) };
