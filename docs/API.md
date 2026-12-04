# API

Base : `/api`. Format JSON (UTF-8). Montants en **centimes entiers** (dollars US). Authentification : `Authorization: Bearer <jeton>` obtenu à la connexion. Un compte dont le mot de passe doit être changé ne peut appeler que `/auth/moi` et `/auth/mot-de-passe` (sinon `403 MDP_A_CHANGER`).

## Erreurs

```json
{ "erreur": { "code": "MONTANT_SUPERIEUR_AU_RESTE", "message": "Le montant dépasse le reste à payer.", "details": { "champ": "montantCents" }, "requete": "9f3a1c20" } }
```

| Statut | Signification | Codes courants |
|---|---|---|
| 400 | Donnée invalide ; `details.champ` nomme le champ fautif | `REQUETE_INVALIDE` |
| 401 | Non authentifié | `SESSION_INVALIDE`, `IDENTIFIANTS_INVALIDES`, `SIGNATURE_INVALIDE` |
| 403 | Rôle insuffisant ou mot de passe à changer | `MDP_A_CHANGER` |
| 404 / 405 | Introuvable / méthode non autorisée | |
| 409 | Conflit (doublon) | |
| 413 | Corps > 1 Mo | |
| 422 | Règle métier | `MONTANT_SUPERIEUR_AU_RESTE`, `TAXATION_ABSENTE`, `ETAT_INVALIDE`, `PARCELLE_AVEC_PAIEMENTS`, `DERNIER_ADMIN`, `AUTO_SUPPRESSION` |
| 429 | Trop de tentatives de connexion | |
| 502 | Opérateur de paiement injoignable | |

Listes : `{ items, total, page, limit }` (`limit` : 25 par défaut, 100 au maximum).

## Public

| Méthode | Route | Description |
|---|---|---|
| GET | `/sante` | `{ ok, version, simulation, simulateurPaiement, devise }` |
| POST | `/auth/connexion` | `{ login, mdp }` → `{ token, utilisateur }` |
| POST | `/webhooks/:operateur` | Notification de l'opérateur (voir plus bas) |

## Compte (tous rôles)

| Méthode | Route | Description |
|---|---|---|
| GET | `/auth/moi` | Utilisateur courant |
| POST | `/auth/mot-de-passe` | `{ actuel, nouveau }` → `{ token }` (les autres sessions sont fermées) |

## Lecture (lecteur, agent, admin)

| Méthode | Route | Paramètres / description |
|---|---|---|
| GET | `/referentiel` | Communes, modes, statuts, rôles, filtres |
| GET | `/annees` | Exercices existants |
| GET | `/stats` | `annee` — totaux, répartition par statut, par commune, par mode, taux de recouvrement |
| GET | `/parcelles` | `q` (texte, sans accents), `commune`, `statut` (`tous`, `a_jour`, `partiel`, `impaye`, `en_retard`, `non_taxee`), `annee`, `page`, `limit` |
| GET | `/parcelles/proches` | `lat`, `lng`, `rayon` (mètres, ≤ 20 000) → `items[].distanceM` |
| GET | `/parcelles/:id` | Fiche : `fiscal[]` par exercice et `paiements[]` |
| GET | `/paiements` | `parcelleId`, `statut`, `mode`, `annee`, `page`, `limit` |
| GET | `/paiements/:id` | Un paiement |
| GET | `/paiements/:id/recu` | Données du reçu (paiement confirmé uniquement) |
| GET | `/impayes/export.csv` | `annee`, `commune`, `q` — CSV Excel (UTF-8 avec BOM, `;`, virgule décimale) |

## Saisie et encaissement (agent, admin)

| Méthode | Route | Corps / description |
|---|---|---|
| POST | `/parcelles` | `{ adresse, commune, quartier, responsable: { nom, telephone? }, latitude?, longitude?, taxation: { annee, montantCents } }` → 201 |
| PUT | `/parcelles/:id` | Mêmes champs sans `taxation` ; coordonnées absentes ⇒ retirées |
| POST | `/paiements` | `{ parcelleId, annee, montantCents, mode, telephone? }` ; en-tête optionnel `Idempotency-Key` (8 à 100 caractères). `mode` : `especes` \| `orange` \| `mpesa` \| `airtel` (téléphone obligatoire hors espèces). → `{ paiement, rejoue, message }` ; 201 (200 si rejoué) |
| POST | `/paiements/:id/verifier` | Interroge l'opérateur pour un paiement « En attente » |

## Administration (admin)

| Méthode | Route | Description |
|---|---|---|
| DELETE | `/parcelles/:id` | Refusé s'il existe des paiements (`PARCELLE_AVEC_PAIEMENTS`) |
| PUT | `/parcelles/:id/taxations/:annee` | `{ montantCents }` — fixe ou remplace la taxe d'un exercice |
| POST | `/exercices/:annee/ouvrir` | Reprend la dernière taxe pour les parcelles non taxées ; rejouable ; → `{ annee, parcellesTaxees }` |
| POST | `/paiements/:id/annuler` | `{ motif }` (5 caractères minimum) |
| GET / POST | `/utilisateurs` | Liste / création `{ nom, login, role, mdp }` (changement de mot de passe obligatoire à la première connexion) |
| PUT | `/utilisateurs/:id/role` | `{ role }` |
| PUT | `/utilisateurs/:id/mot-de-passe` | `{ mdp }` — réinitialisation, ferme ses sessions |
| DELETE | `/utilisateurs/:id` | Impossible pour soi-même ou le dernier administrateur |
| GET | `/journal` | `page`, `limit` (50 par défaut, 200 max) — `{ t, u, a }` |
| POST | `/maintenance/reconcilier` | Recalcule les cumuls fiscaux depuis les paiements confirmés → `{ parcellesCorrigees }` |
| POST | `/simulation/donnees` | `{ nb }` — **n'existe que si `SIMULATION` est actif** |

## Webhook de l'opérateur

```
POST /api/webhooks/orange
x-signature: sha256=<HMAC-SHA256 hexadécimal du corps brut avec WEBHOOK_SECRET>
Content-Type: application/json

{ "reference": "PAY-…", "statut": "Confirmé" | "Échoué", "transactionId": "…", "montantCents": 4000 }
```

- `reference` : l'identifiant du paiement transmis à l'opérateur à l'initiation.
- Réponse `200 { statut, deja }` ; `deja: true` si la notification était déjà prise en compte (rejeu).
- Montant différent de celui attendu : `200 { ignore: true, raison: "montant" }` et anomalie au journal ; notification contradictoire : état inchangé et anomalie au journal.
- Signature absente ou fausse : `401 SIGNATURE_INVALIDE`. Référence inconnue : `404`.

## Exemple

```bash
TOKEN=$(curl -s localhost:3000/api/auth/connexion -H 'content-type: application/json' \
  -d '{"login":"admin","mdp":"…"}' | jq -r .token)

curl -s localhost:3000/api/paiements -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -H 'idempotency-key: essai-0001' \
  -d '{"parcelleId":"KIN-GOM-0000001","annee":2026,"montantCents":4000,"mode":"especes"}'
```
