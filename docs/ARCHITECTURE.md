# Architecture

## Vue d'ensemble

```
Navigateur (modules ES, CSP stricte)
      │  HTTPS, JSON, jeton Bearer
      ▼
server/app.js ── authentification, rôles, limites, erreurs, fichiers statiques
      │
server/routes.js ── table des routes et rôles autorisés
      │
server/services/* ── règles métier + validation (aucune requête de base ici)
      │                         │
      ▼                         ▼
server/store/*                server/paiement/*
  mongo.js  (réel)              simulateur.js (tests)  ──webhook signé──▶ /api/webhooks/simulateur
  memory.js (simulation)        passerelle.js (opérateur réel, à adapter)
```

Principe directeur : **un seul contrat de moteur de données**, deux implémentations, une seule suite de tests (`test/store.contrat.test.js`). Les services ne connaissent ni MongoDB ni la simulation ; ils appellent `store.parcelles`, `store.paiements`, etc. Même chose pour le paiement : les services appellent `paiement.initier()` / `paiement.statut()`, sans savoir si l'opérateur est simulé.

## Pourquoi MongoDB

Le besoin décrit dans le document de cadrage correspond bien à un modèle **documentaire** :

1. **Une parcelle est un agrégat.** On la lit presque toujours en entier : adresse, responsable, situation fiscale de chaque année. Imbriquer le responsable et le tableau `fiscal` dans le document de la parcelle évite des jointures sur les deux écrans les plus utilisés (liste et fiche).
2. **Le schéma va évoluer** : le projet prévoit quatre phases (cartographie, suivi, tableaux de bord, déploiement). Ajouter des champs à certaines parcelles ne demande pas de migration lourde.
3. **Cartographie native** : index géographique `2dsphere` et requêtes `$nearSphere` pour « parcelles proches », sans extension.
4. **Agrégation** intégrée pour les statistiques par commune et par statut.
5. **Transactions multi-documents** (replica set) pour les opérations d'argent qui touchent le paiement *et* la parcelle.

Contreparties assumées : MongoDB n'impose pas les relations (clé étrangère `parcelleId`) ni les cumuls. Ces garanties sont donc portées explicitement par le code et les tests (voir « Intégrité financière »). Si l'essentiel du besoin devenait du reporting relationnel ad hoc, PostgreSQL redeviendrait un choix sérieux.

## Modèle de données

**`parcelles`** (identifiant lisible `KIN-GOM-0000001`) :

```json
{
  "_id": "KIN-GOM-0000001",
  "adresse": "12 avenue de la Paix", "commune": "Gombe", "quartier": "Quartier 1",
  "responsable": { "nom": "Jean Mbuyi", "telephone": "+243840000011" },
  "position": { "type": "Point", "coordinates": [15.322, -4.325] },
  "fiscal": [ { "annee": 2026, "du": 10000, "paye": 4000, "reste": 6000 } ],
  "recherche": "kin-gom-0000001 12 avenue de la paix quartier 1 gombe jean mbuyi",
  "creeLe": "2026-11-26T09:00:00.000Z", "majLe": "…"
}
```

- Montants en **centimes entiers** (jamais de décimales flottantes pour l'argent).
- `fiscal` est un **motif de valeur calculée** : `paye` et `reste` sont des cumuls maintenus de façon atomique (`$inc` sur l'élément de tableau ciblé par `$elemMatch` / opérateur positionnel `$`). Lire la situation d'une parcelle ne demande aucune agrégation. La **réconciliation** (Administration → Maintenance) recalcule ces cumuls à partir des seuls paiements confirmés et corrige tout écart.
- `recherche` : texte normalisé (minuscules, sans accents) pour une recherche insensible à la casse et aux accents.
- Dates : chaînes ISO ; `date` d'un paiement au format `AAAA-MM-JJ` (fuseau Africa/Kinshasa).

**`paiements`** : un document par tentative de paiement, jamais supprimé.

```json
{ "_id": "PAY-…", "parcelleId": "KIN-GOM-0000001", "annee": 2026, "montantCents": 4000,
  "date": "2026-11-26", "mode": "orange", "statut": "Confirmé", "telephone": "+243840000012",
  "numeroRecu": "R2026-00219", "transactionId": "SIM-…", "agent": "admin",
  "cleIdempotence": "…", "creeLe": "…", "confirmeLe": "…" }
```

**`users`**, **`journal`** (audit : date, acteur, action), **`compteurs`** (séquences : parcelles, reçus).

**Index** : parcelles par `(commune, quartier)` et par `(fiscal.annee, fiscal.reste)`, `position` en `2dsphere` ; paiements par `(parcelleId, annee)`, `(statut, creeLe)` et `creeLe`, avec **unicité partielle** sur `cleIdempotence` et sur `numeroRecu` (uniquement quand ils existent) ; `users.login` unique ; `journal.t`. **Validateurs `$jsonSchema`** (niveau strict) sur `parcelles` et `paiements`. La recherche textuelle libre porte sur `recherche` par expression régulière non ancrée, qui n'utilise pas d'index (voir limites du README).

## Flux de paiement

États d'un paiement : `En attente → Confirmé | Échoué` ; `En attente | Confirmé → Annulé`. `Échoué` et `Annulé` sont définitifs. **Seuls les paiements « Confirmé » comptent** dans la situation fiscale.

**Espèces** : vérification du reste, insertion et confirmation en **une seule opération atomique**.

**Mobile** :
1. Le serveur enregistre le paiement « En attente » puis appelle l'opérateur (`initier`).
2. Le client valide sur son téléphone.
3. L'opérateur notifie `POST /api/webhooks/:operateur`, corps signé en HMAC-SHA256 (`x-signature: sha256=…`).
4. Le serveur vérifie la signature (comparaison à temps constant), le montant, puis applique une **transition atomique** (comparaison-et-échange) `En attente → Confirmé`. Le montant est ajouté à la parcelle et le numéro de reçu attribué dans la même opération.
5. En parallèle, l'interface interroge le paiement toutes les 2 s ; l'agent peut aussi forcer une vérification (`/verifier`).

## Intégrité financière

- **Pas de double comptage** : la transition d'état est atomique ; un webhook rejoué, ou reçu en même temps qu'une vérification manuelle, ne change rien la deuxième fois.
- **Pas de surpaiement en espèces** : le contrôle « montant ≤ reste » est fait *dans* l'opération d'écriture (condition sur `$elemMatch`), pas avant. 25 encaissements simultanés du solde → un seul réussit.
- **Reçus sans trou** : le numéro (`R2026-00219`) est attribué uniquement à la confirmation, via un compteur atomique ; un paiement échoué ne consomme aucun numéro.
- **Idempotence** : l'en-tête `Idempotency-Key` (généré par l'interface à l'ouverture de la fenêtre d'encaissement) rend un double clic inoffensif ; l'unicité est garantie par un index partiel.
- **Surplus de l'opérateur** : si un opérateur confirme plus que le reste (cas rare), le surplus est accepté mais plafonné dans les statistiques de recouvrement.
- **Webhook contradictoire** (ex. « Échoué » après « Confirmé ») : refusé, la situation ne change pas, une ligne `ANOMALIE` est écrite dans le journal.
- **Traçabilité** : un paiement n'est jamais supprimé ; l'annulation (administrateur) exige un motif et restitue le montant une seule fois.

## Sécurité

| Sujet | Mesure |
|---|---|
| Mots de passe | scrypt avec sel (asynchrone), minimum 10 caractères, ne doivent pas contenir l'identifiant ; changement obligatoire pour tout compte créé ou réinitialisé par un administrateur |
| Sessions | jeton signé HMAC avec `tokenVersion` : changement de mot de passe ou de rôle ⇒ anciennes sessions invalides ; stocké dans `sessionStorage` (disparaît à la fermeture de l'onglet) |
| Force brute | limitation par couple IP + identifiant (8 échecs) ; hachage factice pour un identifiant inconnu (même temps de réponse, même message) |
| Autorisations | rôles vérifiés côté serveur sur chaque route ; l'interface masque en plus les actions interdites |
| XSS | tout le DOM est construit par `h()` (jamais `innerHTML` avec des données) ; CSP `default-src 'self'; script-src 'self'; style-src 'self'` sans `unsafe-inline` ; aucun script ni style en ligne |
| Injection | aucune requête construite par concaténation ; entrées validées ; échappement des expressions régulières de recherche |
| CSV | neutralisation des cellules commençant par `= + - @` (injection de formule dans Excel) |
| Entrées | corps limité à 1 Mo (413) ; JSON invalide (400) ; chemins statiques normalisés (pas de `../`) |
| Webhook | signature HMAC obligatoire, rejoué sans effet |
| Erreurs | enveloppe `{ erreur: { code, message, details?, requete } }` ; jamais de trace d'appel au client ; identifiant de requête dans les journaux |
| Configuration | garde-fous de production (voir README) ; les routes de simulation **n'existent pas** quand `SIMULATION` est désactivé |
| En-têtes | `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, HSTS en production |

## Interface

Application monopage sans dépendance : routeur par `#hash`, une vue = une fonction qui renvoie un nœud DOM. Filtres des listes conservés dans l'adresse (liens partageables, bouton « précédent » fonctionnel). Pagination côté serveur. Les réponses tardives d'une page quittée sont ignorées. Accessibilité de base : libellés associés, `aria-live` pour les résultats, dialogues natifs `<dialog>`, focus visible, lien d'évitement, `prefers-reduced-motion`. Impression du reçu par feuille de style dédiée. Style volontairement sobre : une couleur d'accent, les teintes de statut ne servent qu'à signaler un état.

## Stratégie de test

| Niveau | Fichier | Contenu |
|---|---|---|
| Unitaire | `test/domaine.test.js` | règles de statut, téléphones, validation, CSV, jetons, webhook, limiteur, configuration de production |
| Contrat du moteur | `test/store.contrat.test.js` | 21 comportements identiques pour la simulation et MongoDB (concurrence, unicité, transitions, géo, compteurs) |
| API de bout en bout | `test/api.test.js` | vrai serveur HTTP : rôles, connexion, validation, parcelles, espèces, concurrence, statistiques, CSV, journal |
| Paiement mobile | `test/paiement-mobile.test.js` | les 5 comportements du simulateur, webhooks hostiles, charge |
